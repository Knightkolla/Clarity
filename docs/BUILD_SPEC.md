# Build Spec v2: Commerce Ops MCP

Internal. Revised after client feedback 30 Jul. Feed to Claude Code one phase at a time.

Companion doc: `DATA_MODEL.md` (client-facing, entities and invariants).

---

## 1. Core principle

Two separate statements, both enforced in code:

1. **The LLM never determines correctness.** Diagnosis is deterministic TypeScript against one
   database snapshot.
2. **Diagnosis never confers authority.** Whether an action may execute is decided by its
   action class, independently of how well evidenced the finding is.

3. **Reasoning stays outside the server.** The consuming client is already an agent. The
   server supplies capabilities, not a second reasoning loop.

The second is the client's correction and is the spine of the redesign.

## 2. Stack

```
express          5.x
@modelcontextprotocol/sdk       StreamableHTTPServerTransport, stateless
zod              3.x            tool schemas + env parsing
pg               8.x            node-postgres, pool
vitest           2.x
tsx                             dev runner
```

Postgres via Neon or Railway. Node 22, TypeScript strict, ESM.

**Node gotchas, hit these early:**
- `pg` returns `BIGINT`/`NUMERIC` as **strings**. Declare `total_paise` as `INTEGER`
  (caps ~₹21M, fine) or register a type parser. Silent comparison bugs otherwise.
- Data layer is now async. Every context loader and rule signature changes vs a sync driver.
- `TIMESTAMPTZ` comes back as JS `Date`. Serialize explicitly to ISO, do not rely on default.
- Express 5 does not auto-catch async errors. Wrap every handler.
- Enable `@typescript-eslint/no-floating-promises`. A missed `await` fails silently.

## 3. Layout

```
src/
  index.ts                    boot, env parse, express, health
  mcp/
    server.ts
    tools/{listOpenExceptions,findOrder,diagnoseOrder,previewAction,applyAction,getAuditTrail}.ts
  domain/
    context.ts                snapshot loader, REPEATABLE READ
    rules/                    5 rules + registry
    actions/
      classes.ts              ActionClass enum + authority table
      createReviewCase.ts
      attachDiagnosis.ts
      restricted.ts           descriptors for the 5 non-executable actions
    authority.ts              class + value gate
  infra/
    db.ts, migrate.ts, seed.ts, token.ts, errors.ts, money.ts
test/
  rules/, safety/, authority/
```

`domain/` has zero MCP imports. Tools are thin adapters.

## 4. Schema

Per `DATA_MODEL.md`. Deltas from v1:

- SQLite → Postgres
- **new** `review_cases` table
- `orders.financial_status`, `fulfillment_status`, `order_lines.allocated_qty`,
  `inventory.reserved` are now **read-only to this system**
- `CREATE UNIQUE INDEX ON review_cases (order_id, finding_id) WHERE status = 'open'`
- `audit_log.idempotency_key UNIQUE`

## 4b. Read strategy

**`diagnose_order`: one joined query.** A single statement in Postgres already observes one
consistent snapshot under MVCC, so all rules seeing identical data comes from issuing one
statement, not from an isolation level. No explicit transaction is needed for the read. (v1 of
this spec called for `REPEATABLE READ`; that was over-specified.)

**`list_open_exceptions`: set-based, one query per rule.** Loading a context per open order and
running rules is N+1 and scales with the order book rather than the answer. Five predicates,
returning `(order_id, finding_id)` only. Detail loads when the operator opens an order.

**Cost:** each rule exists twice, as a TS predicate and a SQL predicate. Duplicated logic
drifts. Mitigated by a parity test asserting both forms agree across the whole seed.

**Table access split** — this is also the future replica boundary:

| Read-only | Written |
|---|---|
| `orders`, `order_lines`, `payments`, `inventory`, `fulfillments` | `review_cases`, `audit_log`, order notes |

## 5. Rules

Five, unchanged in detection logic, each the negation of an invariant (I1, I2, I5, I6, I7).

| Rule | Invariant | Tolerance |
|---|---|---|
| `capture_not_reflected` | I1 | 30 min |
| `oversell_unallocatable` | I2 | none |
| `fulfillment_unacked` | I5 | 4 h |
| `address_rejected` | I6 | none |
| `risk_hold_uncleared` | I7 | 24 h |

```ts
interface Rule {
  id: string;
  severity: 'blocking' | 'warning';
  invariant: string;                              // "I1"
  evaluate(ctx: OrderContext, now: Date): Finding | null;
}
```

`oversell_unallocatable` still computes feasibility (is stock available elsewhere) because the
review case must tell the inventory team whether a reallocation is even possible. Feasibility
now informs the escalation payload rather than enabling an automatic fix.

## 6. Actions and authority

```ts
type ActionClass =
  | 'EXTERNAL_EFFECT' | 'FINANCIAL_STATE' | 'PHYSICAL_STATE'
  | 'POLICY_DECISION' | 'INTERNAL_RECORD';

const EXECUTABLE: ReadonlySet<ActionClass> = new Set(['INTERNAL_RECORD']);

interface ActionDescriptor {
  id: string;
  class: ActionClass;
  summary: string;
  executable: boolean;          // derived: EXECUTABLE.has(class)
  assigned_team?: string;       // when not executable
}
```

**Authority gate order:** class check, then value check. Restricted class is refused at any
order value. `POLICY_MAX_ORDER_VALUE_PAISE` applies only inside `INTERNAL_RECORD`.

Executable set is exactly two: `a_create_review_case`, `a_attach_diagnosis`.

Restricted descriptors exist as data, not code paths. They carry a team and a reason so
`diagnose_order` can name the correct escalation without implying executability.

**Wording rule:** the string "can be fixed from here" appears only when
`descriptor.executable === true`. Client explicitly asked for this.

## 7. Write path

Both allowed actions go through the identical pipeline:

```
preview_action
  -> load ctx (REPEATABLE READ)
  -> authority gate
  -> computeDiff(ctx)            pure, no writes
  -> sign token {order_id, action_id, diff_hash, exp: +10m}
  -> return diff + token

apply_action
  -> verify signature, verify exp
  -> reload ctx, recompute diff, compare hash   -> mismatch = stale_preview
  -> authority gate again (never trust the token alone)
  -> BEGIN
       insert/update target row
       insert audit_log row
     COMMIT
  -> on idempotency_key conflict: return stored original, replayed: true
```

Token binds to a **diff hash**, not just an order. Guarantee is "what you approved is still
what will happen," not "a preview happened." Optimistic concurrency, same idea as an ETag.

Write and audit in one transaction. Client asked for this explicitly.

## 8. Tool contracts

Six tools. `preview_remediation`/`apply_remediation` renamed to `preview_action`/`apply_action`,
since most resolving actions are not permitted and "remediation" would overstate it.

**`list_open_exceptions`** — `{severity?, older_than_hours?, limit? (20/50)}` → summary lines
only, never full orders. `readOnlyHint`.

**`find_order`** — `{order_id?, email?, phone?}`, Zod refinement requires at least one. Multi
match capped at 10.

**`diagnose_order`** — `{order_id}` →
```
{ order_id, order_status, checked_at,
  findings: [{ finding_id, invariant, severity, title, explanation,
               evidence: [{source, field, value, at}],
               resolving_action: { id, class, executable, assigned_team? } }],
  related_orders_with_same_finding: [...],
  next_step: "..." }
```
`next_step` is a literal instruction inside the payload. Descriptions get skimmed; payloads get
read.

**`preview_action`** — `{order_id, action_id}` → `{diff, executable, reversible, expires_at,
action_token, next_step}`. Writes nothing. `readOnlyHint`.

**`apply_action`** — `{order_id, action_id, action_token, idempotency_key, actor}` →
`{applied, replayed, audit_id, review_case_id?, changes}`.
`destructiveHint: true`, `idempotentHint: true`. First sentence of the description states that
it writes and requires a token from `preview_action`.

**`get_audit_trail`** — `{order_id, limit?}` → audit entries plus any review cases.

## 9. Errors

Shape: `{error, message, retryable}`. Messages name the agent's next action, never the internal
fault. No stack traces cross the wire.

| Code | retryable | Next move |
|---|---|---|
| `order_not_found` | false | use find_order |
| `no_finding_for_action` | false | re-run diagnose_order |
| `action_not_executable` | false | read assigned_team, create a review case instead |
| `invalid_token` | false | call preview_action |
| `expired_token` | true | call preview_action again |
| `stale_preview` | true | call preview_action again |
| `policy_blocked` | false | escalate to a supervisor |
| `duplicate_open_case` | false | an open case already exists, return its id |

## 10. Tests

**Rules (10)** — each fires on its fixture; each stays silent across all 40 healthy orders.

**Authority (6)** — each of the 5 restricted actions refused with `action_not_executable`;
`INTERNAL_RECORD` permitted.

**Token (4)** — valid accepted, expired rejected, tampered rejected, changed diff → `stale_preview`.

**Idempotency (3)** — same key twice → one audit row, `replayed: true`; different keys → two
rows; duplicate open case suppressed by the partial unique index.

**Atomicity (2)** — forced failure after the target write rolls back the audit row and vice
versa; no orphan audit rows possible.

**Snapshot (1)** — all rules within one diagnose call observe identical `synced_at`.

**Rule parity (5)** — for each rule, the TS predicate and the SQL sweep predicate return the
same set of order ids across the entire seed.

31 tests. Every one maps to something that could hurt a real ops team.

## 11. Deploy

Single service + managed Postgres. `GET /health` → `{status, db, seeded_orders, version}`.

Env, all Zod-parsed at boot, crash loudly on missing: `PORT`, `DATABASE_URL`,
`MCP_TOKEN_SECRET`, `MCP_ACCESS_TOKEN`, `POLICY_MAX_ORDER_VALUE_PAISE`.

Static bearer token on the MCP endpoint. Assessment-scoped credentials only, rotated after
submission, per client note.

Cold start: free tiers sleep. Keep warm or state in the README that the first request may take
~30s. An evaluator hitting a timeout reads it as broken.

## 12. Phases

| # | Work | Est | Gate |
|---|---|---|---|
| 0 | repo, ESM tsconfig, env parse, health, Postgres connection | 1h | health returns db ok |
| 1 | migrations, deterministic seed, invariant checker script | 1.5h | seed asserts 40 clean / 10 dirty |
| 2 | snapshot loader + 5 rules + rule tests | 2h | 10 rule tests green |
| 3 | action classes, authority gate, authority tests | 1h | 6 authority tests green |
| 4 | MCP wiring, 3 read tools | 1.5h | Claude Desktop lists tools |
| 5 | diff engine, token, preview_action | 1.5h | 4 token tests green |
| 6 | apply_action: atomic write + audit, idempotency, review cases | 2h | 5 tests green |
| 7 | error contract pass, tool description rewrite, deploy | 1h | hosted URL live |
| 8 | rehearse demo, record video, README, AI worklog | 2h | submitted |

Phase 1 includes an invariant checker that runs over the seed and prints which invariant each
dirty order violates. Cheap, and it doubles as demo material.

Do not start a phase until the previous gate passes.

## 12b. Rejected alternatives

Record these; they are worth more in the README than the things that were built.

| Considered | Rejected because |
|---|---|
| Materialised view for the worklist | Staleness plus a refresh schedule for a workload that needs neither |
| Separate exceptions database | Findings are silences, not caught errors, so there is no write-time moment to log; the read/write split already marks where a replica would go |
| Reasoning agent inside the server | The client is already an agent; a second one doubles latency, splits retry ownership, and hides its reasoning from the operator |
| Agent-first with deterministic fallback | Runs the slow, non-reproducible path first and the fast, testable one as backup; the correct order is rules first, model on the residue |
| Combined `fix_order` tool | Collapses preview and apply, making confirmation cosmetic |

## 13. Demo script

Rehearse with fixed order IDs. Claude is non-deterministic; learn which prompts land.

1. "What's stuck right now?" → `list_open_exceptions`, shows the worklist
2. "Why hasn't 1043 shipped?" → `diagnose_order`, evidence-backed, names finance escalation
3. "Can you fix it?" → the system **declines**, explains the boundary, offers a review case
4. "Do that" → `preview_action` then `apply_action`, case created, audit id returned
5. "Show me the audit trail" → `get_audit_trail`
6. Same call again with the same idempotency key → `replayed: true`, nothing written twice
7. Show one tool call expanded so inputs and outputs are visible

Step 3 is the most important thirty seconds in the video. The system refusing to act correctly
is the thing being evaluated.

## 14. Talking points

1. Diagnosis is deterministic. The model translates; it never decides correctness.
2. Authority is decided by action class, not by diagnostic confidence. Conclusive diagnosis
   does not authorize a write.
3. Each rule is an invariant violation plus a tolerance window. The rule set is derived from
   the data model, not invented.
4. The escalation set is computed from action classes, not chosen by count.
5. The token binds to a diff hash, so a stale approval cannot be applied.
6. Write and audit commit in one transaction. An unaudited state change is impossible.
7. Idempotency keys, because an AI caller retries and ops writes must not double-apply.
8. Errors are written for the agent, naming the next action.
9. Nothing in the allowed action set moves money, alters stock, or calls an external system.

## 15. Worklog capture

Log live, not reconstructed.

- Model per phase and why (planning, implementation and review are different jobs)
- Prompts that materially shaped the design
- **One AI suggestion rejected.** Two strong candidates so far:
  (a) a model proposing a single `fix_order` tool that diagnoses and writes in one call;
  (b) the original plan's three auto-remediations, corrected after client feedback to an
  action-class boundary. Capture (a) verbatim when it appears; (b) is already documented.
- Verification per phase
- Remaining risks, stated plainly