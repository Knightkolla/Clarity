# AI Worklog

## Phase 0 — 2026-07-30

**Model:** Claude Sonnet 5, driven from Claude Code CLI. Mechanical scaffolding phase, no design
judgment needed beyond a couple of small gaps in the spec — a fast model with tool access was
the right fit.

**Built**

- `package.json` / `tsconfig.json` — ESM (`"type": "module"`), Node 22, TS strict,
  `NodeNext` module resolution.
- `src/infra/env.ts` — Zod object schema over `process.env`, `safeParse`, throws with the
  missing/invalid key names on failure.
- `src/infra/db.ts` — single `pg.Pool` built from `env.DATABASE_URL`.
- `src/index.ts` — Express 5 app. `GET /health` runs a real `SELECT 1` through the pool and
  reports `{status, db, version}` (version read from `package.json` at boot). A bearer-token
  middleware checks `Authorization: Bearer <MCP_ACCESS_TOKEN>` on every other route; a 404
  catch-all follows. Every handler is wrapped in a `Promise.resolve().catch(next)` helper per
  the house rule on Express 5 async errors, and error responses follow the
  `{error, message, retryable}` contract with no stack traces.

**Decisions not fully spelled out in the spec**

1. **`/health` is exempt from the bearer-token check.** The gate is a plain `curl` with no
   Authorization header, and health checks are conventionally reachable by load balancers
   without credentials. Auth middleware is mounted after the health route so it only guards
   routes that don't exist yet (the MCP endpoint, added in phase 4).
2. **`env.ts` only requires `PORT`, `DATABASE_URL`, `MCP_ACCESS_TOKEN` for now.** Section 11
   of the build spec lists `MCP_TOKEN_SECRET` and `POLICY_MAX_ORDER_VALUE_PAISE` as
   eventually-required, but nothing in phase 0 reads them yet, and "config is Zod-parsed at
   boot, crash on missing" read together with "one phase at a time" argued against requiring
   env vars before any code consumes them. I'll add them to the schema in the phases that
   introduce the token module and the authority gate (5 and 3 respectively).
3. **No `dotenv` dependency.** Node 22 supports `--env-file`, wired into the `dev`/`start`
   npm scripts, so `.env` loads without adding a package the stack list (spec section 2)
   doesn't mention.
4. **Local Postgres for the gate check**, not Neon/Railway — homebrew `postgresql@14` was
   already running locally; created a scratch `clarity_dev` database. Deploy-time provider
   choice is a phase 7 decision.

**Verified**

- `npx tsc --noEmit` — clean.
- `npm run dev`, then `curl localhost:3000/health` → `{"status":"ok","db":"ok","version":"0.1.0"}`.
- Unauthenticated request to a non-health route → `401` with the `{error, message, retryable}`
  shape; correct token → falls through to the `404` catch-all (no other routes exist yet).
- Deleting `MCP_ACCESS_TOKEN` from the env and re-running crashes immediately with
  `Missing or invalid environment variable(s): MCP_ACCESS_TOKEN` — confirms the "crash loudly,
  no silent default" rule holds in practice, not just in the schema.

**Remaining risks / open questions**

- Deferring `MCP_TOKEN_SECRET`/`POLICY_MAX_ORDER_VALUE_PAISE` out of `env.ts` for now means
  two more required env vars land in later phases — worth remembering when writing the
  deploy README so the full list (section 11) is documented in one place at the end, not just
  scattered across phase diffs.
- Haven't picked Neon vs. Railway yet for the hosted database (phase 7 concern, not blocking).

## Phase 1 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. Schema-and-data work has a right
answer derivable from the two design docs, but placing every dirty order's timestamps so
each trips exactly one invariant and no others is exactly the kind of one-off-error-prone
arithmetic worth a careful, tool-using pass rather than a quick guess.

**Built**

- `migrations/0001_init.sql` — all 8 tables from `DATA_MODEL.md` section 2 / `BUILD_SPEC.md`
  section 4: `customers`, `orders`, `order_lines`, `payments`, `inventory`, `fulfillments`,
  `review_cases`, `audit_log`. Enum-shaped columns are `TEXT` + `CHECK (... IN (...))` rather
  than native Postgres `ENUM` types, to avoid `ALTER TYPE ... ADD VALUE` friction later.
  `review_cases (order_id, finding_id) WHERE status = 'open'` partial unique index and
  `audit_log.idempotency_key UNIQUE` are in place exactly as specified. Also added, as
  structural (not just app-level) guarantees: `orders` requires `risk_hold_at` whenever
  `risk_status = 'hold'`; `order_lines.allocated_qty <= qty` (I3); `inventory.reserved <=
  on_hand` (I4) — both marked "data corruption, not an ops finding" in the data model, which
  reads as "this should be structurally impossible," not "check for it in application code."
- `src/infra/migrate.ts` — applies `migrations/*.sql` in filename order, tracked in a
  `schema_migrations` table so re-running is a no-op; each file runs inside its own
  transaction.
- `src/infra/seed.ts` — truncates all 8 tables (`RESTART IDENTITY CASCADE`) and rebuilds from
  scratch every run, so it's safe to re-run and always produces the same *shape* of data. 40
  healthy orders (ids 1000-1039) cycle through 7 lifecycle templates; two of the seven sit
  deliberately just inside a tolerance window (fulfillment requested 30 min ago, capture
  succeeded 10 min ago) rather than nowhere near one, so the seed actually exercises the
  tolerance logic instead of only avoiding it by a wide margin. 10 broken orders at the fixed
  ids you gave (1043/1044 capture, 1051/1052 oversell, 1060/1061 fulfillment, 1072/1073
  address, 1080/1081 risk), each built so every field *other than* the one invariant it's
  meant to trip matches what a healthy order would have.
- `src/infra/checkInvariants.ts` — one set-based SQL predicate per invariant (I1, I2, I5, I6,
  I7), matching the `list_open_exceptions` read strategy in section 4b rather than looping a
  context per order. Prints every order's violations, then self-checks the result against a
  hardcoded map of the 10 intended ids/invariants and exits non-zero on any mismatch — so the
  gate is a script exit code, not a manual read of a table.

**Decisions not fully spelled out in the spec**

1. **Timestamps are offsets from `new Date()` captured once at the top of `seed.ts`, not
   fixed calendar dates.** The tolerance rules are relative to "now," so a fixed date would
   silently go stale — an order seeded as "51 minutes ago, past the 30 min window" becomes
   healthy-looking nonsense a week later. This isn't the `Math.random()` kind of randomness
   the spec warns against (same run always produces the same *relative* shape); it's the same
   trade every one of these tolerance-window designs makes.
2. **`address_status = 'unverified'` does not trigger `address_rejected`.** The invariant
   table's prose ("an open order has a valid address") reads as if only exactly `'valid'`
   passes, but the finding is literally named `address_rejected` and the status enum has a
   third, pre-verification value. Treated `unverified` as a normal transient state (like
   `financial_status = 'pending'`), so the predicate is `address_status = 'rejected'`
   specifically. One of the 40 healthy orders is seeded with `unverified` specifically to
   pin this down — if this reading is wrong, that order is the one to fix along with the
   predicate.
3. **No rows seeded into `review_cases` or `audit_log`.** Both tables exist per the
   migration, but nothing writes to them until phase 6, and CLAUDE.md's "written by this
   system" split means seed data — standing in for the upstream commerce system — shouldn't
   originate rows there.
4. **Dropped a `note` column I initially put on `orders`.** CLAUDE.md lists "order notes" as
   something this system writes, but `DATA_MODEL.md` section 1 is explicit that there are
   eight tables and lists `orders`'s columns without one, and section 6 describes
   `a_attach_diagnosis` as writing "to the order as an internal note" without adding a column
   either. Read the two together as: the note is realized as an `audit_log` row (action =
   attach_diagnosis), not a physical column — `orders` stays genuinely read-only, never
   written, with no exception. Worth confirming when phase 6 builds that action, since the
   alternative reading (an actual `orders.note` column) is also defensible.
5. **`review_cases.idempotency_key` has no `UNIQUE` constraint.** Section 4 calls out
   `audit_log.idempotency_key UNIQUE` specifically and doesn't say the same for
   `review_cases`, and duplicate-case suppression is already handled structurally by the
   partial unique index on `(order_id, finding_id)` — a second unique constraint on the key
   would just be redundant enforcement of the same guarantee.
6. **All 50 seeded orders have `status = 'open'`.** Only open orders are diagnosed per the
   data model, and mixing in `closed`/`cancelled` orders would have made "exactly 40 clean,
   10 dirty" ambiguous (would a closed order with a stale capture count as clean, or be
   silently excluded?). Kept the seed to the population the rules actually run over.

**Verified**

- `npm run migrate` — creates all 8 tables; `\d review_cases` / `\d audit_log` in `psql`
  confirm the partial unique index and the idempotency-key unique constraint are attached
  correctly. Re-running prints "No pending migrations."
- `npm run seed` then `npm run check:invariants` — first run: `40 clean, 10 single-violation,
  0 multi-violation, 50 total`, `PASS`, every one of the 10 fixed ids matching its intended
  invariant (verified by reading the printed per-order table, not just the summary line).
- Re-ran `seed` then `check:invariants` a second time back to back — identical pass, confirming
  the seed is deterministic and idempotent under `TRUNCATE ... RESTART IDENTITY CASCADE`.

**Remaining risks**

- The `unverified`-address reading (#2 above) is the one call in this phase I'm least certain
  about — it determines the actual SQL predicate for `address_rejected`, and if it's wrong
  it's a one-line fix in both the checker (now) and the phase-2 rule (later), not a design
  problem.
- `checkInvariants.ts` intentionally duplicates SQL that phase 2's `list_open_exceptions`
  will also need. Per section 4b this duplication is expected and mitigated by a parity test
  later, not something to fix now by importing one from the other — flagging so it isn't
  mistaken for an oversight when phase 2 starts.
- Haven't load-tested the seed at any larger scale; 50 orders is exactly what the spec calls
  for, so there's no signal yet on how `seed.ts`'s one-row-at-a-time `await`s would perform if
  that number ever grew.

## Phase 2 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. Same reasoning as phase 1: the rule
logic itself is close to mechanical translation of the invariant table, but the context
query's shape (one statement, nested JSON, no N+1) and getting five independent predicates
each provably silent on 40 shared fixtures is worth deliberate, tool-verified work rather than
a fast pass.

**address_status fix, requested at the top of this phase**

Checked `checkInvariants.ts`'s `I6_address_rejected` predicate before touching anything: it
already read `address_status = 'rejected'` (literal), not `<> 'valid'`. That was the reading
recorded as judgment call 2 in the phase 1 entry, and it was already implemented correctly —
there was no code to fix. Re-ran `npm run check:invariants` to reconfirm: `1072`/`1073` still
trip `I6_address_rejected`, and the healthy order seeded with `address_status = 'unverified'`
(template 5) stays silent, same as every other healthy order. The new
`src/domain/rules/addressRejected.ts` rule encodes the same literal check, and its rule test
explicitly calls out that the unverified-address order is inside the 40 it must stay silent
on, so a future change to this reading breaks a named test rather than an anonymous one.

**Built**

- `src/domain/context.ts` — `loadOrderContext(orderId)`, one SQL statement using
  `LEFT JOIN LATERAL` + `json_agg`/`json_build_object` to nest `order_lines`, `payments`, and
  `fulfillments` under their order, with each line further carrying every warehouse's
  inventory row for its SKU (not just its own warehouse — needed for oversell feasibility
  below). One round trip, one MVCC snapshot, no explicit transaction, per section 4b. Returns
  `null` for an order id that doesn't exist; every field is mapped from Postgres's snake_case
  to a camelCase `OrderContext`, with embedded timestamp strings parsed to `Date`.
- `src/domain/rules/*.ts` — five rules, each a pure function of `(ctx, now)`, importing nothing
  outside `domain/`. `capture_not_reflected` (I1, 30 min), `oversell_unallocatable` (I2, no
  tolerance, computes per-line feasibility elsewhere), `fulfillment_unacked` (I5, 4h),
  `address_rejected` (I6, no tolerance), `risk_hold_uncleared` (I7, 24h).
- `src/domain/rules/index.ts` — `RULES` array and `evaluateRules(ctx, now)`, running all five
  and sorting `blocking` findings before `warning`.
- `test/rules/*.test.ts` — 10 tests (2 per rule: fires on both of the rule's fixed ids, silent
  across all 40 healthy orders), plus a shared `helpers.ts` for the healthy-id list and a
  context loader that asserts the order exists before handing it to a test.
- `vitest.config.ts` — calls `process.loadEnvFile('.env')` before `defineConfig`, so
  `npm test` and `npx vitest run` both pick up `DATABASE_URL` without a separate `dotenv`
  dependency, consistent with the phase 0 call to use Node's built-in env loading.

**Decisions not fully spelled out in the spec**

1. **Severity per rule.** The spec defines the `Rule` interface's `severity: 'blocking' |
   'warning'` field and says the registry sorts by it, but never assigns severities to the
   five rules. Marked `fulfillment_unacked` as the one `warning` — an unacked request can
   still resolve on its own before it's acted on — and the other four (`capture_not_reflected`,
   `oversell_unallocatable`, `address_rejected`, `risk_hold_uncleared`) as `blocking`, since
   each represents a state that provably won't self-correct and stops the order from
   progressing. Confirmed the sort works with a throwaway synthetic context (not committed)
   forcing both severities to fire on the same order. This is a judgment call, not a spec
   requirement — flagging in case the intended split differs.
2. **`Finding` uses camelCase field names internally** (`findingId`, not `finding_id`), even
   though section 8's tool contract is snake_case JSON. Domain layer stays idiomatic
   TypeScript and importing nothing from MCP; the snake_case wire shape is the phase 4 tool
   adapter's job to produce, not something to bake into `domain/`.
3. **`OrderLineContext.inventory` is an array of every warehouse stocking that SKU**, not a
   single nullable row for the line's own warehouse. Needed this to compute
   `oversell_unallocatable`'s feasibility signal (BUILD_SPEC section 5: "is stock available
   elsewhere") for real, rather than leaving it as a TODO. Confirmed against the phase 1 seed
   data, which was already built with this in mind: order 1051's SKU is short everywhere, and
   1052's is short at its own warehouse but coverable at a second one.
4. **No parity test yet** between these rules and `checkInvariants.ts`'s SQL predicates,
   even though they now encode the same five conditions in two places. Section 4b's parity
   test is explicitly `list_open_exceptions`'s SQL against the TS predicate, and
   `list_open_exceptions` doesn't exist until phase 4 — writing that test now would mean
   testing against a throwaway script instead of the real tool. `checkInvariants.ts` remains
   the phase 1 gate's verification tool, not a phase 2 dependency.

**Verified**

- `npx tsc --noEmit` — clean, both after adding `context.ts`/`rules/` and after the git merge
  below.
- `npm run check:invariants` — re-ran after confirming the address fix needed no code change:
  same `40 clean, 10 single-violation, 0 multi-violation, 50 total. PASS.`
- `npm test` (`vitest run`) — `10 passed (10)`, all five rule files green, run twice
  (`npx vitest run` directly and via the `npm test` script) to confirm env loading works both
  ways.
- Synthetic-context smoke check (not a committed test): forced both `risk_hold_uncleared` and
  `fulfillment_unacked` to fire on the same context and confirmed `evaluateRules` returns
  `blocking` before `warning`.

**Also this phase: reconciled a git history split**

Before starting the rule work, `git pull` failed with divergent, unrelated histories — a
commit on `origin/main` containing only phase 0's files, and a local commit containing phase
0 and phase 1's files, with no common ancestor between them. I did not create either commit
(no `git commit` was run on my end in phases 0 or 1, per the standing instruction to only
commit when asked). Diffed both conflicting files (`package.json`, `docs/AI_WORKLOG.md`)
before resolving, confirmed the local version was a strict superset of origin's (pure
appended/inserted lines, nothing removed or altered), then merged with
`--allow-unrelated-histories` and resolved both add/add conflicts by keeping the local side.
Did not push — that's a separate, shared-state action left for you.

**Remaining risks**

- Severity assignment (#1 above) is the one call this phase I'm least sure matches your
  intent — it's easy to change (one field per rule file) if the intended blocking/warning
  split is different.
- `context.ts`'s query issues one `LEFT JOIN LATERAL` per child collection (three) plus a
  correlated subquery for cross-warehouse inventory — fine at this data size, but worth
  an `EXPLAIN` pass if the order book ever gets large, since `list_open_exceptions` in phase 4
  needs a different, set-based shape anyway per section 4b.
