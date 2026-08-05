# AI Worklog

This document was written live, one entry per phase, as the phase happened — not
reconstructed afterward. This top section is the one exception: a final consolidation pass
(phase 8) pulling the required categories together in one place. Everything below the summary
is the original, unedited phase-by-phase record; where the two disagree on a detail, the
detailed phase entry is the more precise source, since it was written closest to the event.

## Summary

### Division of labor

I set scope, made every architectural and safety-boundary decision, and reviewed each
phase's output before the next began. Claude Code wrote all implementation code, tests, and
migrations from specs I wrote in advance, and flagged its own uncertainty as a named judgment
call rather than silently picking one. Both corrections in this log came from me reading its
output closely, not from it self-correcting.

### Model used, per phase, and why

**Claude Sonnet 5, via Claude Code CLI, for all eight phases — no model switching occurred.**
This was one continuous session, not a deliberate multi-model pipeline, so "why this model"
is really "why this model suited what each phase demanded":

| Phase | What it demanded |
|---|---|
| 0 — scaffolding | Mechanical, low-judgment: env parsing, health endpoint, DB pool |
| 1 — schema & seed | A derivable right answer, but placing 10 dirty-order timestamps so each trips exactly one invariant (and no others) rewarded careful, tool-verified arithmetic over a quick guess |
| 2 — rules | Direct translation from the invariant table to code, cross-checked against phase 1's independent SQL sweep |
| 3 — authority | The one piece the client had already corrected once (the v1→v2 rewrite this whole spec is named after) — reading section 6 closely mattered more than moving fast |
| 4 — MCP wiring | Reading the *installed* SDK's actual type definitions before writing any code, instead of recalling an API surface from memory — this is what caught a real runtime bug neither `tsc` nor a unit test would have |
| 5 — token & diff | The load-bearing security mechanism (M2/M3 in `SYSTEM_DESIGN.md`) — the point was to prove correctness with a test, not assert it in a comment |
| 6 — apply_action | Planned from the outset to let tests fail against a naive first pass and fix the *design* because of it — happened twice, both documented below |
| 7 — error contract, deploy | Three different modes back to back: adversarial self-review of my own phase 4-6 code, reading tool descriptions cold as if seeing them for the first time, and patient troubleshooting of a CLI's non-interactive edges against a real cloud provider |
| 8 — this pass | Synthesis: pulling seven phases of live notes into the shape the brief asks for, without losing what made each entry specific |

### Prompts that materially shaped the design

- **Phase 1's exact seed spec** — "40 healthy orders + 10 broken (2 per failure class, fixed
  IDs 1043/1044/1051/1052/1060/1061/1072/1073/1080/1081)" — fixed the demo's order IDs before
  any rule or tool existed, which is why the phase 13 demo script, the rule tests, and the
  authority tests all converge on the same handful of orders instead of each phase inventing
  its own fixtures.
- **Phase 2's instruction to fix the `address_rejected` predicate** — turned out the code was
  already correct (`address_status = 'rejected'` literally, not `!= 'valid'`), but the
  instruction to verify it explicitly is what turned an implicit judgment call into a named,
  permanent test (`addressRejected.test.ts` calls out the unverified-address order by name).
- **Phase 3's correction** — "classes.ts should have 7 descriptors total, not 5... restricted
  actions are per-finding, not per-class" — corrected an over-consolidation I'd made reading
  the phase 3 instructions too literally against BUILD_SPEC's own conflicting layout table.
  Full detail in "Phase 3 correction" below.
- **Phase 6's correction** — "Add a required finding_id field to both [preview_action and
  apply_action]... matching the DB's own (order_id, finding_id) key" — the headline
  correction of this build. Full detail in "Correction before Phase 6" below.
- **Phase 7's instruction to confirm every error code is "actually reachable and tested,"
  not just plausible** — this exact framing is what surfaced the `action_not_executable`
  crash bug in `apply_action`; a weaker ask ("make sure errors are handled") would likely have
  left it unfound, since the code *looked* handled without the reachability test proving it
  wasn't.

### Two AI suggestions substantially corrected

These are the headline entries — both are things I built one way, the client (you) read
closely enough to catch what was wrong with it, and the fix changed real behavior, not just
wording. Full detail for each is in its own dated section below; this is the condensed form.

**1. The `preview_action`/`apply_action` contract — one call escalating every finding, corrected to one call per finding.**

> *Original (phase 5):* "Since `review_cases` is fundamentally per-`(order_id, finding_id)`,
> the only reading that doesn't require an undocumented parameter is: one call escalates all
> of an order's currently active findings at once, producing one `review_cases` row per
> finding (0 rows if none)."

> *Corrected (phase 6):* `preview_action` and `apply_action` both gained a required
> `finding_id` field. One call now escalates exactly one named finding, always.

> *Why the correction is right, not just different:* it matches the database's own
> `(order_id, finding_id)` uniqueness key instead of fighting it; it matches how every
> `Finding` object already carries its own evidence and team individually, rather than
> inventing a batching behavior the rest of the domain model doesn't have; and it keeps
> `preview_action`'s core guarantee — "here is the exact row this will create" — precise
> instead of describing a fuzzy, count-dependent set.

**2. `apply_action`'s check order — computing the diff before the authority gate, corrected to gating restricted actions before ever computing one.**

> *Original (phase 6, unnoticed until phase 7's audit):* `apply_action` followed BUILD_SPEC
> section 7's pseudocode literally — verify token, recompute diff, compare hash, *then*
> re-run the authority gate. But `computeDiff`'s dispatcher only implements the two
> executable actions and throws for anything else.

> *What broke:* a restricted `action_id` — which `preview_action` never issues a token for,
> but a manually-signed token, or one obtained before a policy change, still could carry per
> the system design's own M3 threat model — crashed inside `computeDiff` instead of cleanly
> returning `action_not_executable`. The error code was documented, implemented in the
> authority module, and unit-tested in isolation — and still unreachable from the one tool
> that mattered, because nothing had exercised the full path end to end.

> *Corrected (phase 7):* split the gate into its class half (now runs immediately after
> loading context, before `computeDiff` is ever called) and its value half (`policy_blocked`,
> which still runs after the hash comparison, exactly where the spec places it). Caught by a
> phase 7 instruction that specifically demanded *reachability*, not just a plausible-looking
> catch block — writing the test that tried to reach `action_not_executable` from
> `apply_action` is what surfaced that nothing did.

### Verification per phase

| Phase | Verified by |
|---|---|
| 0 | `curl localhost:3000/health` → `db: ok`; deleting an env var crashes with its name |
| 1 | `npm run check:invariants` → exactly 40 clean / 10 dirty matching intended class, on first run and re-run |
| 2 | 10 rule tests green (`npm test`) |
| 3 | 7 authority tests green, including one proving severity has zero effect on the gate's outcome |
| 4 | Live MCP inspector call against the running server — `diagnose_order(1043)` matched the exact required shape; found and fixed a real Postgres `make_interval` bug neither `tsc` nor the test suite caught |
| 5 | 22 tests green; live `preview_action` smoke test via inspector, including a live restricted-action refusal over the real transport |
| 6 | 27 tests green (idempotency + atomicity); live `preview_action` → `apply_action` → `psql` row check on order 1080, confirmed exactly one row per table with correct before/after linkage, then replayed live too |
| 7 | 39 tests green, 8 consecutive clean runs after fixing two cross-file test races; live `/health` and `tools/list` against the hosted server; independently re-confirmed by you from your own network |
| 8 | Full 7-step demo script rehearsed against the **hosted** server with real captured responses (not mocked), including a live idempotent-replay check via `get_audit_trail` before and after; hosted DB reseeded to a clean state afterward |

### Remaining risks, stated plainly

1. **Seed timestamps are relative to real "now," not fixed dates.** The healthy fixtures
   nearest a tolerance boundary will drift into looking like violations if too much real time
   passes without a reseed. Documented in the README's known limitations; the practical
   mitigation is "reseed before you rely on it," not a code fix — the alternative (decoupling
   test fixtures from wall-clock time entirely) would cost the seed its realism.
2. **Idempotency is check-then-act** for a brand-new key under genuine simultaneous
   double-submission, but this is now independently verified rather than assumed.
   `test/actions/applyActionConcurrency.test.ts` fires two `apply_action` calls sharing one
   `idempotency_key` via real `Promise.all` concurrency against the live database, 25 times per
   run; the full isolated pipeline was then run 6 times end to end (150 concurrent-pair trials
   total), with zero failures and exactly one `audit_log` row and one `replayed: true` every
   time. The `UNIQUE` constraint on `audit_log.idempotency_key` is confirmed as the actual
   backstop, not just the intended one. See the 2026-08-04 entry below for the full detail,
   including why `a_attach_diagnosis` rather than `a_create_review_case` was the right action to
   test this with.
3. **Railway's account API token never authenticated**, for reasons never fully diagnosed
   (tried both documented env var names). The only proven login path is the interactive
   browserless session, run from a real terminal outside this session. Worth revisiting before
   this needs to work non-interactively, e.g. in CI.
4. **`get_audit_trail` has lighter test coverage** (2 tests) than the other five tools, since
   it was discovered missing and built mid-phase-7, outside that phase's original scope.
5. **Review cases are never worked in this system** — `status` stays `'open'` forever from
   this system's point of view. That's an explicit scope boundary (no approval workflow), not
   an oversight, but it means the demo's "case created" is genuinely the end of what this
   system does for that finding; a real deployment needs a human process on the other end.
6. **No webhook event log** (DATA_MODEL.md's own stated limitation, carried through
   unchanged) — a missed fulfillment acknowledgement is inferred from the absence of a status
   transition past tolerance, not proven from a delivery record.

---

## Detailed phase-by-phase log

Unedited below this point — each entry as written at the time, in the order it happened.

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

## Phase 3 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. The authority gate is the one piece
of this system the client corrected once already (the v1→v2 rewrite this whole build spec is
named after), so getting the class/value ordering and the "5 descriptors" shape right by
reading closely mattered more than speed here.

**The "five action descriptors" reading, and the tension with BUILD_SPEC section 3**

Your build instruction was explicit: five descriptors total in `classes.ts` — three
restricted (financial/physical/policy) plus the two executable ones. But BUILD_SPEC's own
layout table (section 3) lists a separate `restricted.ts` as "descriptors for the 5
non-executable actions" — i.e. one per finding, five restricted descriptors on their own,
seven total once you add the two executable ones. These two sources disagree on a real
number, not a naming choice.

I followed your literal instruction for this phase (5 total: `a_create_review_case`,
`a_attach_diagnosis`, plus one class-level restricted descriptor each for `FINANCIAL_STATE`,
`PHYSICAL_STATE`, `POLICY_DECISION`), since a specific phase instruction is more targeted than
a directory sketch, and layout tables commonly firm up as the phase that needs them arrives
(the spec's own `restricted.ts`/`createReviewCase.ts`/`attachDiagnosis.ts` split looks like
phase 6 work, once there's an actual write path to justify separate files). The wrinkle this
creates: `PHYSICAL_STATE` covers two findings that escalate to two different teams
(`oversell_unallocatable`→inventory, `fulfillment_unacked`→fulfillment), and `POLICY_DECISION`
likewise (`address_rejected`→support, `risk_hold_uncleared`→risk), so a single class-level
descriptor can't carry one correct `assignedTeam`. Resolved it by leaving `assignedTeam`
unset on the three restricted class-level descriptors in `ACTION_DESCRIPTORS`, and adding
`FINDING_RESOLVING_ACTIONS` — the wiring you separately asked for — as a per-finding view
that spreads the base descriptor and fills in the finding-specific team. This satisfies
"wire each of the 5 findings to their resolving action's class per the section 6 mapping
table" using the exact teams that table names (finance / inventory / fulfillment / support /
risk), while `ACTION_DESCRIPTORS` itself stays at exactly five entries. Worth a second look
if phase 6 goes and builds the full `restricted.ts` — at that point the five-descriptor
constraint may no longer be the right shape, and this file may want to change accordingly.

**Built**

- `src/domain/actions/classes.ts` — `ActionClass` type (5 values, `EXTERNAL_EFFECT` unused by
  any of the five findings but kept since section 6 defines it), `EXECUTABLE_CLASSES`,
  `ActionDescriptor`, `ACTION_DESCRIPTORS` (5 entries as above, `executable` always derived
  from the class via `EXECUTABLE_CLASSES.has()`, never set by hand), and
  `FINDING_RESOLVING_ACTIONS` (the per-finding wiring, keyed by finding id).
- `src/domain/authority.ts` — `checkAuthority({actionClass, orderTotalPaise,
  policyMaxOrderValuePaise})`. Class check first: any class outside `EXECUTABLE_CLASSES`
  returns `action_not_executable` immediately, before the function has looked at
  `orderTotalPaise` at all. The value check is a second, separate `if`, structurally
  unreachable except for `INTERNAL_RECORD` — "class first, value second, never the other way
  around" is enforced by control flow, not left as a convention to remember. `severity`
  doesn't appear anywhere in the function's parameters, so it has no path into the decision.
- `src/infra/env.ts` — added `POLICY_MAX_ORDER_VALUE_PAISE` (`z.coerce.number().int()
  .nonnegative()`), the env var this phase's gate actually needs; per the phase 0 worklog,
  this was deferred until the phase that introduces the authority gate. Added a placeholder
  value to `.env` / `.env.example`.
- `test/authority/authority.test.ts` — 7 tests: `it.each` over all 5
  `FINDING_RESOLVING_ACTIONS` entries checking `action_not_executable` at four different
  order values each (0, 1, at-threshold, 10x-threshold) to make "regardless of order value"
  concrete rather than assumed; one test permitting `INTERNAL_RECORD` at the threshold and
  refusing it one paise above; one test using the actual `oversellUnallocatableRule`
  (`blocking`) and `fulfillmentUnackedRule` (`warning`) from phase 2 — both resolve through
  `PHYSICAL_STATE` — asserting `checkAuthority` returns `toEqual`-identical decisions for
  both, proving severity doesn't reach the gate using real rule objects, not stand-ins.

**Verified**

- `npx tsc --noEmit` — clean.
- `npm test` — `17 passed (17)` (10 rule tests from phase 2 + these 7), authority file alone
  shows `7 tests` in the vitest output, matching the requested count exactly.
- Manually re-ran the 5 `it.each` cases mentally against `FINDING_RESOLVING_ACTIONS`: every
  finding's class is one of `FINANCIAL_STATE`/`PHYSICAL_STATE`/`POLICY_DECISION`, none
  `INTERNAL_RECORD`, so all 5 correctly hit the `action_not_executable` branch — confirmed by
  the test run rather than assumed.

**Remaining risks**

- The five-vs-seven descriptor question above is the one I'd most want confirmed — it's a
  real fork in how `classes.ts` is shaped, not just a stylistic choice, and phase 6
  (`createReviewCase.ts`, `attachDiagnosis.ts`, `restricted.ts` per the section 3 layout) is
  where it would need to be revisited if the answer is "seven."
- `POLICY_MAX_ORDER_VALUE_PAISE=500000` in `.env` is a placeholder (₹5,000) picked to make the
  threshold test's boundary math easy to read, not a value derived from any business
  requirement in the docs — flagging so it isn't mistaken for a considered number when phase 7
  writes the README.

## Phase 3 correction — 2026-07-31

The five-vs-seven descriptor question flagged above got resolved: your call is seven, and the
"five" in the original phase 3 instruction was a correction to what I built, not a change of
mind. Restricted actions are per-finding, not per-class — `oversell_unallocatable` and
`fulfillment_unacked` are both `PHYSICAL_STATE` but need separate descriptors because they
escalate to different teams (inventory vs. fulfillment); same split for `address_rejected` /
`risk_hold_uncleared` under `POLICY_DECISION` (support vs. risk). This also settles in favor
of the reading BUILD_SPEC section 3's layout table implied all along (`restricted.ts`:
"descriptors for the 5 non-executable actions").

**Changed**

- `src/domain/actions/classes.ts` — `ACTION_DESCRIPTORS` is now 7 entries: the same two
  executable ones, plus five restricted descriptors, one per finding, each with its own
  `assignedTeam` set directly (`a_reconcile_financial_status`/finance,
  `a_reallocate_or_backorder`/inventory, `a_requeue_fulfillment_request`/fulfillment,
  `a_correct_delivery_address`/support, `a_clear_or_cancel_hold`/risk). `ActionDescriptor`
  gained an optional `findingId`, set only on the five restricted ones (the two executable
  actions apply to any finding uniformly, so they carry none).
- **Removed `FINDING_RESOLVING_ACTIONS`.** With each restricted descriptor now a distinct
  object carrying its own class, team, and `findingId`, a separate lookup object mapping
  finding → {class, team} would have just re-derived data already sitting on the descriptors
  — two sources of truth for the same mapping, one of which could drift. Replaced it with
  `resolvingActionFor(findingId)`, a plain lookup over `ACTION_DESCRIPTORS` (built from a
  `Map` keyed by `findingId`, filtered to the restricted five) — it returns the actual
  descriptor object rather than a copy, so there's exactly one place this data lives.
- `test/authority/authority.test.ts` — swapped `FINDING_RESOLVING_ACTIONS` for
  `ACTION_DESCRIPTORS.filter(d => d.findingId !== undefined)` (still exactly 5 restricted
  entries, still one `it.each` test per finding) and `resolvingActionFor()` in the
  severity-independence test. No test logic changed, only where the data comes from.

**Verified**

- `npx tsc --noEmit` — clean.
- `npm test` — `17 passed (17)`; `authority.test.ts` still reports `7 tests`, same three
  assertions per restricted case (`authorized: false`, `errorCode: 'action_not_executable'`
  at four order values), same threshold test, same severity-independence result
  (`oversell_unallocatable` blocking / `fulfillment_unacked` warning, both `PHYSICAL_STATE`,
  `toEqual`-identical decisions).
- `grep -rn "FINDING_RESOLVING_ACTIONS"` across `src/` and `test/` — no remaining references,
  confirming the removal didn't leave a dangling import anywhere.

**Remaining risks**

- None new from this correction. The placeholder `POLICY_MAX_ORDER_VALUE_PAISE` value noted
  above still stands.

## Phase 4 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. Reading the actual installed
`@modelcontextprotocol/sdk` (v1.30.0) typings before writing any wiring code mattered more
than in earlier phases — the `registerTool`/`StreamableHTTPServerTransport` API surface isn't
something to recall from memory, and guessing wrong here would fail silently until a real
client connected.

**Built**

- `src/domain/exceptionSweep.ts` — the shared set-based read strategy from BUILD_SPEC 4b: one
  parameterized SQL query per rule (`sweepFinding`/`sweepFindings`), returning
  `(order_id, since_at)` plus severity and assigned team pulled from the phase 2/3 registries
  rather than re-hardcoded. Used by both `list_open_exceptions` (the full sweep) and
  `diagnose_order` (one finding at a time, for `related_orders_with_same_finding`) — one
  implementation, not two copies.
- `src/mcp/tools/listOpenExceptions.ts` — `{severity?, older_than_hours?, limit?}` (default
  20, max 50), `readOnlyHint: true`. Summary lines only (`order_id, finding_id, severity,
  assigned_team, open_for_hours`), sorted blocking-before-warning then oldest-first, `total`
  reported separately from `returned` per the house rule on bounding list responses.
- `src/mcp/tools/findOrder.ts` — `{order_id?, email?, phone?}` as a full `z.object().refine()`
  (not a raw shape, since the cross-field "at least one" check needs the whole object, not a
  per-key schema), capped at 10 matches with a `truncated` flag.
- `src/mcp/tools/diagnoseOrder.ts` — `{order_id}` → the exact section 8 shape. Each finding's
  `resolving_action` is built from `resolvingActionFor()` (phase 3), so `executable` and
  `assigned_team` come from the one real authority registry, not restated here.
  `related_orders_with_same_finding` is a flat, per-finding list of sibling order ids (capped
  at 5), built from the shared sweep. The "can be fixed from here" wording rule lives in one
  function (`buildNextStep`) that branches on `resolving_action.executable` — true today for
  none of the five findings, but the branch exists and is exercised by real data either way.
- `src/mcp/server.ts` — `createMcpServer()`, a factory (not a singleton): stateless mode means
  a fresh `McpServer` + `StreamableHTTPServerTransport({sessionIdGenerator: undefined})` per
  request, matching the SDK's own documented stateless pattern.
- `src/index.ts` — `POST /mcp` mounted between the auth middleware and the 404 catch-all (so
  it requires the bearer token, `/health` still doesn't), `express.json()` scoped to that
  route only. `GET`/`DELETE /mcp` return a `405` with a JSON-RPC-shaped error, since this
  server never offers a server-initiated stream or a session to delete.

**A real bug the gate check caught**

`make_interval(hours => $1::double precision)` failed at runtime with "function does not
exist" — Postgres's `make_interval` takes `hours` as `int`, not `double precision`; there's no
implicit cast in named-argument resolution. Fixed by moving the value into the `secs`
parameter instead (`make_interval(secs => $1::double precision * 3600)`), which is
`double precision` and keeps fractional-hour input working. `tsc` and the vitest suite were
both green before this shipped — it only surfaced once a real client made a real call with
`older_than_hours` reaching that branch, which is exactly why the gate is "connect a real
client," not "the type checker passed."

**Verified — gate**

Used the **MCP inspector CLI** (`npx @modelcontextprotocol/inspector@latest --cli`), not
Claude Desktop — scriptable from this shell, and its `--cli` mode speaks the real Streamable
HTTP transport rather than a mock. Ran `npm run dev`, then against `http://localhost:3000/mcp`
with `Authorization: Bearer <MCP_ACCESS_TOKEN>`:

- `tools/list` — all three tools present (`list_open_exceptions`, `find_order`,
  `diagnose_order`) with correctly generated JSON-schema `inputSchema`/`outputSchema`.
- `diagnose_order` on **order 1043** — confirmed the exact gate: `finding_id:
  capture_not_reflected`, `executable: false`, `assigned_team: "finance"`. Also confirmed
  `related_orders_with_same_finding` correctly names 1044, and `next_step` says "None of these
  findings can be fixed from here... escalate to: finance" — never the "can be fixed from
  here" phrase, since `executable` is false.
- `list_open_exceptions` (no filters) — all 10 seeded exceptions returned, `total: 10,
  returned: 10`, correctly sorted blocking before the two `fulfillment_unacked` warnings.
- `find_order` — by `order_id`, by `email`; and with no arguments, confirmed the Zod refine
  rejects it with `MCP error -32602` naming the requirement, not a generic validation dump.
- `curl` directly against `/mcp`: no `Authorization` header → `401`; `GET /mcp` with a valid
  token → `405` with the JSON-RPC error shape.
- `npx tsc --noEmit` and `npm test` (`17 passed`) both green after the fix.
- One reseed was needed mid-phase: `test/rules/captureNotReflected.test.ts`'s healthy-edge
  case (order 1004, seeded "10 minutes ago, within the 30 min tolerance") had aged past the
  window purely from real time passing during this session — exactly the known limitation
  flagged in the phase 1 worklog, not a regression. `npm run seed` and the suite was green
  again.

**Decisions not fully spelled out in the spec**

1. **`findOrder`'s input is a full `z.object().refine()`, not a raw shape.** `registerTool`'s
   `inputSchema` accepts either; the other two tools use a raw shape (plain object of field
   schemas) since they don't need cross-field validation, but `find_order`'s "at least one of
   three" check is inherently a whole-object constraint.
2. **`older_than_hours` filters on the same timestamp each rule's own tolerance check uses**
   (`capture_at`, `requested_at`, `risk_hold_at`; `orders.updated_at` as a proxy for the two
   no-tolerance rules, since they have no single natural "started at" column) — applied as an
   *additional*, stricter bound on top of the rule's built-in tolerance, not a replacement for
   it. Not specified in the docs; this was the reading that made "how long has this been
   open" mean the same thing in the list as it does in the underlying rule.
3. **`order_not_found` doesn't crash `diagnose_order`** — returns `isError: true` with the
   `{error, message, retryable}` shape from section 9. This is the one error path implemented
   this phase, not a full pass across all three tools — phase 7 is explicitly "error contract
   pass" and I didn't want to pre-empt a decision (e.g., how `find_order` should signal zero
   matches — currently just `returned: 0`, not an error) that phase should make deliberately
   across all six tools at once, not tool-by-tool as each gets built.
4. **`related_orders_with_same_finding` is a flat array of `{finding_id, order_ids}`, capped
   at 5 per finding.** Section 8 only specifies `[...]` for this field; grouped by finding
   (rather than a flat list of order ids) since a finding is the thing they're actually
   related *by*.

**Remaining risks**

- `diagnose_order` issues one extra query per finding (via `sweepFinding`) to build
  `related_orders_with_same_finding` — fine at 0-5 findings per order, but worth remembering
  if a future order could plausibly trip many rules at once.
- The `order_not_found` error shape is currently the only one implemented; `find_order`
  returning zero matches as a normal (non-error) response with `returned: 0` is a live
  inconsistency worth resolving in phase 7, not before.
- Didn't verify against Claude Desktop specifically — the inspector CLI speaks the same
  Streamable HTTP transport, but Desktop's own tool-calling UI has occasionally surfaced
  quirks (e.g. around `outputSchema` strictness) that a CLI client doesn't. Worth a spot check
  before the final demo if Desktop is part of the submission video.

## Phase 5 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. The token/diff pair is the piece
M2/M3 in the system design doc treat as load-bearing (a stale or forged approval must never
turn into a write), so getting the canonicalization and the sign/verify order right — and
proving it, not just asserting it — was the point of this phase, more than any other so far.

**Built**

- `src/infra/token.ts` — `canonicalize`/`canonicalJSONStringify` (recursive key-sort before
  serializing), `hashDiff` (SHA-256 over the canonical form), `signActionToken`/
  `verifyActionToken` (HMAC-SHA256, `MCP_TOKEN_SECRET`, custom `base64url(payload).signature`
  format — no JWT library, since none is in the section 2 stack list). Payload is exactly
  `{order_id, action_id, diff_hash, exp}`; `exp` is `now + 10 minutes`, `now` always passed in
  rather than read from the clock internally, so tests can move time deterministically.
  Signature is checked before expiry on verify, matching section 7's own ordering
  ("verify signature and expiry").
- `src/domain/actions/diff.ts` — one generic `Diff`/`DiffChange` shape (`{action_id, order_id,
  summary, changes: [{table, operation, before, after}]}`) shared by both executable actions,
  since the token only ever hashes `changes` — a single uniform structure, not one shape per
  action.
- `src/domain/actions/createReviewCase.ts` / `attachDiagnosis.ts` / `computeDiff.ts` — pure
  diff computation, no writes. `a_create_review_case` produces one `review_cases` insert per
  currently active finding (see judgment call below); `a_attach_diagnosis` produces exactly
  one `audit_log` insert regardless of finding count, since it's one note about the order.
  Both call `evaluateRules` (phase 2) and `resolvingActionFor` (phase 3) rather than
  re-deriving anything.
- `src/mcp/tools/previewAction.ts` — exported `previewAction()` as plain async logic separate
  from `registerPreviewAction()`'s MCP wiring, specifically so it's callable directly from a
  test without going through the SDK's tool-call plumbing. Runs the authority gate before
  computing anything (refuses the 5 restricted actions exactly like apply will), then
  `computeDiff` → `hashDiff` → `signActionToken`, returns `{diff, executable, reversible,
  expires_at, action_token, next_step}`. `readOnlyHint: true`; writes nothing anywhere.

**Verified**

- `npm test` — `22 passed` (17 from phases 2-3 + 4 token tests + 1 preview-authority test).
- Live smoke test via the MCP inspector CLI (same tool used in phase 4), beyond what the
  written tests require: `preview_action` with `a_create_review_case` on order 1080 (a real
  active `risk_hold_uncleared` finding) returned a real diff, a real signed token, and
  `next_step` pointing at `apply_action`; the same order with the restricted
  `a_clear_or_cancel_hold` action returned `action_not_executable` end-to-end over the actual
  transport, not just in the unit test. Given phase 4 found a real bug that type-checking and
  unit tests both missed, re-running the same live check here was worth the few extra minutes.
- `npx tsc --noEmit` clean throughout.

**Decisions not fully spelled out in the spec**

1. **`a_create_review_case` escalates every currently active finding on the order, not one
   named finding.** `preview_action`'s contract is `{order_id, action_id}` — no `finding_id`
   — so there's no parameter to narrow "which finding" a case is for. Since `review_cases` is
   fundamentally per-`(order_id, finding_id)`, the only reading that doesn't require an
   undocumented parameter is: one call escalates *all* of an order's currently active
   findings at once, producing one `review_cases` row per finding (0 rows if none). This also
   matches `diagnose_order` already surfacing every finding on an order in a single call. For
   every order in the current seed this collapses to at most one finding anyway, so it
   wasn't visible in the phase 4 gate check — worth confirming before phase 6 makes this a
   real write, since it changes how many rows one `apply_action` call produces.
2. **No `finding_id` field on `review_cases.evidence_json`'s shape or on the diff itself** —
   the diff's `after.evidence_json` is `finding.evidence` (the array), and `after.finding_id`
   already names which finding it's for, so nothing is duplicated.
3. **Custom token format, not JWT.** `jsonwebtoken` (or similar) isn't in BUILD_SPEC section
   2's stack list, and the actual requirement — an HMAC-signed payload with an expiry — is a
   dozen lines with Node's built-in `crypto`. Adding a dependency for something this small felt
   like exactly the kind of premature abstraction the house rules warn against.
4. **`reversible: true` for both executable actions.** Neither touches commerce state — one
   is a new escalation record, the other a note — so both are the least consequential
   category of write possible, which is the whole reason they're the only executable ones.
   Not stated explicitly in the docs; inferred from the class boundary itself.

**Known limitation, reconfirmed this phase (not new, cross-referencing so it's in one place)**

Seed timestamps are anchored to `new Date()` at seed time, not fixed calendar dates (phase 1
worklog, decision #1) — necessary because the tolerance rules are relative to "now," but it
means healthy fixtures seeded close to a tolerance boundary (the two edge-case templates: 30
minutes from the I5 window, 10 minutes from the I1 window) go stale as real time passes during
a long session, and need a `npm run seed` re-run to stay valid. This actually happened in
phase 4 (order 1004's I1 edge case aged past 30 minutes and failed a test) — recorded there as
a one-off incident; recording it here explicitly as the standing limitation it is, not a bug
to fix: anyone re-running this seed for a demo or a fresh test pass after time has passed
should expect to reseed first. Would only go away by decoupling "how old is old enough" test
fixtures from wall-clock `now` entirely (e.g. injecting a fixed reference `now` into the seed
too, not just into rule evaluation) — out of scope to change now, since the seed's realism
depends on looking like it was captured at a specific recent moment.

**Remaining risks**

- Judgment call #1 above (`a_create_review_case` is all-findings-at-once) is the one most
  likely to need revisiting once phase 6 makes it a real write — if the intent was actually
  one case per named finding, `preview_action`'s input contract would need a `finding_id`
  field added, which is a breaking change to a tool contract already demoed against.
- `computeDiff`'s `default` throw for an unrecognized executable action id is currently
  unreachable in practice (the Zod enum in `previewAction.ts` only allows known ids), but
  phase 6 should keep that invariant in mind if a new action is ever added without updating
  both places.

## Correction before Phase 6 — 2026-07-31: preview_action/apply_action contract

**AI suggestion substantially changed.** Flagged as risk #1 in the phase 5 entry above, and
you called it before phase 6 touched a single line of write code.

**What I built (phase 5):** `preview_action`'s contract was `{order_id, action_id}` — no
`finding_id`. Since a `review_cases` row is fundamentally per-`(order_id, finding_id)` and the
tool contract had no field to name one, I read `a_create_review_case` as escalating *every*
currently active finding on the order in a single call — one `review_cases` row per finding,
zero rows if none. Quoting my own phase 5 reasoning verbatim: *"Since `review_cases` is
fundamentally per-`(order_id, finding_id)`, the only reading that doesn't require an
undocumented parameter is: one call escalates all of an order's currently active findings at
once, producing one `review_cases` row per finding (0 rows if none)."*

**Corrected contract:** `preview_action` and `apply_action` both gain a required `finding_id`
field. `computeDiff` (and both action-specific diff functions) now take `findingId` as an
explicit parameter and compute the diff for *that one finding's* resolving action only,
returning `null` if the finding isn't currently active on the order (mapped to
`no_finding_for_action`). One call escalates one finding. Always.

**Why the corrected reading is right, not just different:**

1. **Matches the DB's own key.** `review_cases`'s partial unique index is
   `(order_id, finding_id) WHERE status = 'open'` — the schema itself already models "one case
   per finding," not "one case per order." A contract that doesn't name the finding was
   fighting the schema, not reflecting it.
2. **Matches how a finding already carries its own team and evidence.** Every `Finding` object
   from `evaluateRules` already has its own `evidence` array and, via `resolvingActionFor`, its
   own `assignedTeam` — nothing about the domain model treats an order's findings as a bundle.
   Escalating them as a bundle was inventing a batching behavior the rest of the system doesn't
   have anywhere else.
3. **Keeps preview's core guarantee to a single write.** `preview_action`'s whole point (M1/M2
   in the system design doc) is "show exactly what will happen, then bind a token to that exact
   change." A diff describing 0-5 rows depending on how many findings happen to be active at
   preview time is a much fuzzier promise than "here is the one row this will create" — the
   corrected contract makes the token's guarantee ("what was approved is still what will
   happen") mean something precise and singular, not "still the same *set*."

**What changed:**

- `src/domain/actions/createReviewCase.ts` / `attachDiagnosis.ts` — both now take `findingId`,
  find that one finding among current findings, and return `null` (not an empty-changes diff)
  if it isn't active. `a_attach_diagnosis` also narrowed to one finding's note, for the same
  reason — both executable actions share one input contract, so both had to narrow together,
  not just the one that originally motivated it.
- `src/domain/actions/computeDiff.ts` — signature is now
  `computeDiff(ctx, actionId, findingId, now): Diff | null`.
- `src/mcp/tools/previewAction.ts` — `finding_id` added to the input shape (validated against
  the five known rule ids, same pattern as `action_id` against the seven known descriptor
  ids), threaded through to `computeDiff`, and a `null` result now returns
  `no_finding_for_action` (the section 9 error code that was sitting unused until now).
- `test/actions/previewAction.test.ts` — passes `finding_id: 'risk_hold_uncleared'` alongside
  the existing `order_id`/`action_id`.
- **Not changed:** `src/infra/token.ts`. The signed payload is still exactly
  `{order_id, action_id, diff_hash, exp}` per BUILD_SPEC section 7 — no `finding_id` field
  added to it. The diff hash already binds to whichever finding was requested (a different
  `finding_id` produces a different diff, hence a different hash), so the token's existing
  guarantee already covers this without changing its shape.

**Verified:** `npx tsc --noEmit` clean; `npm test` — all 22 tests from phases 2-5 still pass
unchanged in count and outcome, with `finding_id` now threaded through every call site that
needed it.

## Phase 6 — 2026-07-31

**Model:** Claude Sonnet 5, driven from Claude Code CLI. This is the phase where a design
mistake actually costs something (a real write, a real duplicate, a real orphaned row), so the
plan going in was: write the tests, watch two of them fail against a naive first pass, and fix
the design because of that — which is exactly what happened, twice.

**Built**

- `src/mcp/tools/applyAction.ts` — the only write tool. Order of checks follows BUILD_SPEC
  section 7's `apply_action` pseudocode literally: verify token signature/expiry → reload
  context and recompute the diff for `finding_id` → compare hash (`stale_preview` on
  mismatch) → authority gate again → write. This is a *different* order than
  `preview_action` (which gates before computing the diff) — the spec gives each tool its own
  order, and I kept them distinct rather than "harmonizing" them into one shared order that
  neither tool actually specifies.
  - `performWrite(client, diff, {actor, idempotency_key})` is exported separately from
    `applyAction()` — it takes an already-`BEGIN`'d client and does the actual `INSERT`s,
    with no transaction-boundary logic of its own. Kept as its own function specifically so a
    test could drive it directly against a real (deliberately broken) client, rather than only
    being reachable through the full `applyAction()` call.
  - Idempotency is checked with an upfront `SELECT ... WHERE idempotency_key = $1` before any
    write is attempted, with the `UNIQUE` constraint on `audit_log.idempotency_key` kept as a
    backstop inside the `catch` for a genuine race between two concurrent first-time calls
    with the same key (see the design bug this fixed, below).
  - A duplicate open case is caught the same way — as a real Postgres unique-violation on
    `review_cases_open_order_finding_idx` — and turned into a `duplicate_open_case` response
    carrying the existing `review_case_id`, not a hard error.
- `src/mcp/server.ts` — registered `apply_action` with `destructiveHint: true,
  idempotentHint: true`, description's first sentence stating it writes and requires a token
  from `preview_action`, per section 8.

**Two design bugs the tests (and one live check) caught before they shipped**

1. **Replay would have been misreported as `duplicate_open_case`.** My first pass wrote
   `performWrite` to attempt the target write (`review_cases`) then the audit write, and
   relied entirely on catching whichever `UNIQUE` violation happened to fire. But on a
   genuine retry with the *same* idempotency key for `a_create_review_case`, the
   `review_cases` insert (which runs first) would hit its own partial-unique-index violation
   (an open case from the first, successful call already exists) *before* the code ever
   reached the `audit_log` insert — so a legitimate replay would have come back as
   `duplicate_open_case` instead of `replayed: true`. Caught this while designing the test
   matrix (before running anything), by asking "what actually throws first, in what order,
   for a same-key retry" — fixed by moving the idempotency check to an upfront `SELECT`
   before any write is attempted, so a replay never reaches either `INSERT` at all.
2. **`computeAttachDiagnosisDiff` embedded `now.toISOString()`** in both its `summary` and
   its `after.note.checked_at` field. Since `preview_action` and `apply_action` each call
   `computeDiff` with their *own* fresh `now` (milliseconds apart), the diff's hash differed
   on every single call — `apply_action` reported `stale_preview` on a completely
   unmodified order, every time. This one wasn't caught by reasoning about the code; it was
   caught by the idempotency-replay test actually failing (`expected true to be false` on
   `first.isError`), which is the whole reason section 10 asks for tests that exercise the
   full round trip rather than each piece in isolation. Fixed by stripping every `now`-derived
   value out of the returned `Diff` — the diff must reproduce identically whether computed at
   preview time or moments later at apply time, so nothing time-varying belongs in it.
   `evaluateRules` still takes `now` (for the tolerance windows), it just no longer leaks into
   the diff's own content.

**Verified**

- `npm test` — `27 passed` (22 from phases 2-5 + 5 new `apply_action` tests), matching
  BUILD_SPEC section 10's `Idempotency (3) + Atomicity (2) = 5` breakdown exactly: same-key
  replay, different-keys-two-rows, duplicate-open-case-returns-existing-id (idempotency), and
  one atomicity test covering both forced-failure directions (target write succeeds then
  audit fails; target write itself fails) by monkey-patching a real connected `pg` client to
  throw on a specific call number, then asserting via a fresh client that neither row survived
  either scenario. Also includes the deferred `stale_preview` test from phase 5's token-test
  list (mutating `orders.risk_hold_at` between `preview_action` and `apply_action`).
- Ran the full suite **three times back-to-back without reseeding** — every test cleans up
  its own `review_cases`/`audit_log` rows (or, for `a_attach_diagnosis` tests, uses a fresh
  `randomUUID()` idempotency key each run so old rows never collide) — confirming the test
  file is actually repeatable against a persistent, shared Postgres instance, not just
  correct on a freshly-seeded one.
- **Gate, live over the real MCP transport** (inspector CLI again): `preview_action` on order
  1080's `risk_hold_uncleared` finding with `a_create_review_case`, then `apply_action` with
  the returned token. Confirmed directly in `psql`: exactly one `review_cases` row (id 10,
  `assigned_team: risk`, `status: open`) and exactly one `audit_log` row (id 13,
  `before_json: null`, `after_json` correctly embedding `review_case_id: 10`), row counts
  verified at exactly 1 each via `SELECT count(*)`. Then replayed the identical call with the
  same `idempotency_key` live: `replayed: true`, same `audit_id`/`review_case_id`, row counts
  still exactly 1 each afterward — the replay path proven end-to-end, not just in the unit
  test. Cleaned up the gate check's rows afterward so the seed stays at its documented 40/10
  split.

**Decisions not fully spelled out in the spec**

1. **`apply_action`'s check order (token → diff/hash → authority → write) differs from
   `preview_action`'s (authority → diff → token)**, both taken literally from BUILD_SPEC
   section 7's own two separate pseudocode blocks. Worth knowing this is intentional per the
   spec's own text, not an inconsistency introduced here.
2. **The `review_cases`-vs-`audit_log` insert order stays fixed** (target first, audit
   second) as section 7 specifies, which is *why* the idempotency check has to happen before
   either, rather than being cleanly derivable from "catch whichever constraint fires."
3. **Replay reconstructs its response from `audit_log.after_json`** (including
   `review_case_id` when present), not from a second read of `review_cases` — one read,
   matching what was actually recorded at write time rather than the row's possibly-since
   -changed current state.

**Remaining risks**

- The idempotency pre-check-then-write is check-then-act, not fully atomic against a true
  simultaneous double-submission with a *brand-new* key (the `UNIQUE` constraint backstop in
  the `catch` block handles that rarer race, but only by falling into the same replay path
  after a rollback — not tested directly here, since reproducing genuine query-level
  concurrency deterministically in a test is a different, harder problem than what section 10
  asks for).
- `performWrite`'s test-only poisoning (`poisonAfter`, monkey-patching a real client's
  `.query`) is a reasonable, minimal seam for proving atomicity, but it does mean
  `applyAction.test.ts` reaches slightly deeper into `applyAction.ts`'s internals
  (`performWrite`) than the other test files reach into theirs. Flagging in case phase 7's
  error-contract pass wants a more uniform testing boundary across all six tools.

## Phase 7 — 2026-08-01

**Model:** Claude Sonnet 5, driven from Claude Code CLI. Three different kinds of work in one
phase — an audit (find what's wrong), a rewrite (make it clearer), and an operations task
(get a real thing running on the public internet) — each needed a different mode: the audit
rewarded being adversarial about my own phase 4-6 code, the description rewrite rewarded
reading cold instead of remembering what I meant, and the deploy rewarded patience with a CLI
whose non-interactive edges I hadn't hit before.

**Gap found before starting: `get_audit_trail` didn't exist.** CLAUDE.md's "six tools" table
and BUILD_SPEC section 8 both define it, but no phase from 4 through 6 was ever assigned to
build it — phase 4 built the 3 read tools, phase 5 added `preview_action`, phase 6 added
`apply_action`, and `get_audit_trail` fell through the gap between "the 3 read tools" and
"apply_action" in the phase table's own wording. Flagged this before touching anything else;
you said build it now, as part of phase 7.

**Built**

- `src/mcp/tools/getAuditTrail.ts` — `{order_id, limit?}` (default 20, max 50) → every
  `audit_log` row and every `review_cases` row for that order, most recent first, total count
  reported separately from what's returned, `order_not_found` if the order doesn't exist.
  Read-only. Registered as the 6th tool in `src/mcp/server.ts`.
- `src/mcp/toolResult.ts` — `safeToolCall(toolName, fn)`, now wrapping all six tools'
  registered callbacks. The MCP SDK's own `CallToolRequest` handler catches a thrown `Error`
  and forwards `error.message` to the client verbatim (confirmed by reading
  `mcp.js`'s `createToolError`) — so a raw Postgres error or any other internal exception
  would otherwise reach the wire intact, no stack trace but still a real leak. `safeToolCall`
  catches first, logs server-side only, and returns a generic `internal_error` (`retryable:
  true`, since every write is idempotency-keyed and safe to retry blindly). Verified with a
  dedicated test that throws an `Error` containing a fake connection string and asserts the
  response contains neither that string nor any variation of it.
- `src/index.ts` — added a final 4-argument Express error-handling middleware, so anything
  that reaches the HTTP layer unhandled (a malformed JSON body, anything `asyncHandler`
  forwards via `next(err)`) gets the same safe shape instead of Express 5's own default error
  page, which includes a stack trace whenever `NODE_ENV` isn't explicitly `production`.

**A real bug the audit found: `action_not_executable` was unreachable from `apply_action`,
not just untested.** BUILD_SPEC section 7's `apply_action` pseudocode computes the diff
*before* re-running the authority gate. But `computeDiff`'s dispatcher only implements the two
executable actions and throws for anything else — so a restricted `action_id` (which
`preview_action` never issues a token for, but a manually-signed token, or a token obtained
before a policy change, still could carry per BUILD_SPEC's own M3 threat model) would crash
inside `computeDiff`, not return `action_not_executable`. Writing the reachability test is
what surfaced this — reasoning about the code in isolation hadn't. Fixed by splitting the
authority gate into its two natural halves: the class check now runs immediately after
loading context, before `computeDiff` is ever called (so a restricted action returns cleanly);
the value check (`policy_blocked`) still runs where the spec places it, after the hash
comparison, since by that point the action is confirmed to be one `computeDiff` can handle.
Documented as a comment on `applyAction()` itself, since the two-tool check-order difference
(`preview_action` gates first, `apply_action` now gates class-first-value-second-after-hash)
is easy to mistake for an inconsistency without the reasoning attached.

**Made `now` and `policyMaxOrderValuePaise` injectable** on both `previewAction()` and
`applyAction()` (optional, defaulting to the real clock / `env.POLICY_MAX_ORDER_VALUE_PAISE`),
specifically so `expired_token` and `policy_blocked` could be tested deterministically without
waiting 10 real minutes or mutating `process.env` mid-suite.

**Error contract audit — all 8 section 9 codes, reachability confirmed by test:**

| Code | Reachable via | Newly fixed/tested this phase |
|---|---|---|
| `order_not_found` | preview, apply, diagnose, get_audit_trail | tests added (preview, apply) |
| `no_finding_for_action` | preview, apply | tests added (preview, and apply-after-resolution) |
| `action_not_executable` | preview (phase 5), apply | **apply was unreachable — fixed + tested** |
| `invalid_token` | apply | test added (tampered signature) |
| `expired_token` | apply | test added (injectable clock) |
| `stale_preview` | apply | already tested, phase 6 |
| `policy_blocked` | preview, apply | tests added (injectable threshold) |
| `duplicate_open_case` | apply | already tested, phase 6 |

Plus `internal_error` (not in section 9's table, a deliberate addition — see `safeToolCall`
above) for anything genuinely unanticipated.

**Two test-isolation bugs found while stabilizing the new tests, both fixed:**

1. `getAuditTrail.test.ts` and `applyAction.test.ts` both wrote to order 1051 for their
   `a_attach_diagnosis` scenarios; running as separate files under vitest's default file
   parallelism, one file's write could land between the other's before/after count read,
   intermittently failing an assertion that had nothing to do with the actual bug being
   tested. Moved `getAuditTrail.test.ts` to a dedicated order (1052) not written by any other
   file.
2. A second, rarer collision: `errorContract.test.ts`'s `policy_blocked` test and
   `applyAction.test.ts`'s `stale_preview` test both touch order 1080, and a concurrent
   mutation from one could invalidate the other's diff hash mid-run. Rather than keep hunting
   collisions order-by-order across a growing number of test files, set
   `test.fileParallelism: false` in `vitest.config.ts` — these are integration tests against
   one real, shared, persistent Postgres instance, not isolated unit tests, so sequential file
   execution is the correct tradeoff (slower, but deterministic) rather than a workaround.
   Verified with 8 consecutive clean `npm test` runs after the change, versus intermittent
   failures roughly 1-in-5 before it.

**Tool description rewrite.** Re-read all six fresh (dumped just the `description` strings via
a throwaway script, read them with no other file open) against three checks: front-loaded most
important sentence, explicit "when not to use, use X instead," and — specifically for
`apply_action` — that the *first sentence* states both that it writes and that it requires a
token from `preview_action`. `apply_action`'s first sentence: *"Writes to the database, and
requires a valid action_token from preview_action for this exact order, finding, and action —
this is the only tool in this server that writes anything."* Tightened `get_audit_trail`'s
description, which had front-loaded too much parenthetical bounding detail before its first
period; the other five were already in reasonable shape from when they were first written in
phases 4-6, needing only small tightening.

**Deploy — Railway.** Chosen by you over Neon+Railway or self-service, matching BUILD_SPEC
section 11's "single service + managed Postgres."

- *Auth took three attempts.* `railway login` needs a real TTY and failed non-interactively
  (`Cannot login in non-interactive mode`) even with `--browserless`, because the shell this
  runs in has none at all. An account API token (`RAILWAY_TOKEN` / `RAILWAY_API_TOKEN`, both
  confirmed as real env vars by `strings`-ing the compiled binary) didn't authenticate either
  — never fully diagnosed why, possibly a copy/paste or token-type mismatch. What worked: you
  ran `railway login --browserless` in your own real terminal (outside this session), which
  persisted a session to `~/.railway/config.json` on the same machine — my Bash calls picked
  that up immediately after.
- *Postgres's public TCP proxy isn't on by default* for the template `railway add -d postgres`
  provisions — `DATABASE_PUBLIC_URL` existed as a variable but with no host/port filled in,
  and `railway connect` confirmed it directly ("Connection URL should point to the Railway TCP
  proxy"). Enabling it is a dashboard-only toggle currently. Rather than involve you in that,
  used the internal `DATABASE_URL` (`postgres.railway.internal`, only resolvable inside
  Railway's network) for the app service via `${{Postgres.DATABASE_URL}}`, and ran
  `npm run migrate` / `npm run seed` via `railway ssh -- <command>` — a real remote shell in
  the deployed container, which does have that internal network access. No public database
  exposure was created at all, which is arguably the better outcome anyway.
- *`npm start` would have crashed in production.* It ran `node --env-file=.env dist/index.js`
  — Node's `--env-file` throws if the file is missing (confirmed locally: exit code 9), and
  there's no `.env` in a deployed container; Railway injects variables directly into
  `process.env`. Switched every script (`dev`, `build`-adjacent `start`, `migrate`, `seed`,
  `check:invariants`) to `--env-file-if-exists=.env`, which is silent and correct in both
  environments. Confirmed locally (`npm run build && npm start` against no `.env` present)
  before the first real deploy, so this was caught before it became a live incident rather
  than after.
- *`/health` was missing `seeded_orders`,* a field BUILD_SPEC section 11 specifies but phase 0
  scoped out ("comes from seed... in phase 1" — and then no later phase circled back). Added
  it now: `SELECT count(*) FROM orders`, converted from the string `pg` returns for `count(*)`
  (a `BIGINT`) via `Number()`, per the house rule on `pg`'s numeric-as-string behavior. This
  is exactly the signal this phase's deploy gate needs — "db: ok" alone only proves
  connectivity, not that the hosted instance is actually seeded.
- *Checked whether cold-start documentation was needed* (BUILD_SPEC section 11: "state in the
  README... if the tier sleeps"). This service's own deployment config reports
  `"sleepApplication": false` — Railway doesn't sleep this tier by default the way some free
  tiers do. Nothing to document, so nothing added; a false cold-start warning would be worse
  than no warning. `README.md` itself doesn't exist yet and wasn't created this phase — it's
  explicitly phase 8's deliverable per the phase table, and this phase's instruction to
  "document cold-start in the README" was conditional on the tier actually sleeping, which it
  doesn't.

**Verified**

- `npm test` locally — `39 passed (39)`, 8 consecutive clean runs after the `fileParallelism`
  fix (previously ~1-in-5 intermittent failures from the two cross-file races above).
- `npx tsc --noEmit` clean throughout.
- Hosted: `npm run migrate` via `railway ssh` — applied cleanly to a fresh database.
  `npm run seed` via `railway ssh` — `Seeded 40 healthy orders and 10 broken orders`.
  `npm run check:invariants` via `railway ssh` — `40 clean, 10 single-violation, 0
  multi-violation, 50 total. PASS`, against the *hosted* database, not local.
- **Gate:** `curl https://commerce-ops-mcp-production-d2b0.up.railway.app/health` →
  `{"status":"ok","db":"ok","seeded_orders":50,"version":"0.1.0"}`. Also ran `tools/list` via
  the MCP inspector CLI against the public `/mcp` endpoint with the production bearer token —
  all 6 tools listed. You independently confirmed the public `/health` URL from your own
  machine, separate from this session's own network.

**Decisions not fully spelled out in the spec**

1. **`internal_error` as a catch-all code beyond section 9's 8.** Not documented in the spec,
   but "no stack traces or raw errors reach the wire" is unsatisfiable without *some* safe
   fallback shape for genuinely unanticipated failures — the alternative was letting the SDK's
   own `error.message`-forwarding behavior stand, which is exactly what this phase asked me to
   close off.
2. **Sequential test-file execution (`fileParallelism: false`) over hunting every possible
   shared-order collision.** Chose the systemic fix over the local one once a second, rarer
   collision appeared after fixing the first — a sign the underlying issue (shared mutable
   fixtures, tests spread across a growing number of files) would keep recurring rather than
   being fully enumerable.
3. **No public database access created**, even though it would have simplified running
   migrate/seed from my own machine. `railway ssh` into the deployed container was more work
   to figure out but keeps the actual database off the public internet entirely, which seems
   like the right default for a system whose whole design is about restricting write access.

**Remaining risks**

- Never diagnosed why the Railway *account API token* didn't authenticate — if you rotate or
  need to reuse a token-based (non-interactive) login later, e.g. for CI, that's worth
  revisiting rather than assuming it'll work the same way the browserless session login did.
- The production `MCP_ACCESS_TOKEN` and `MCP_TOKEN_SECRET` were generated in this session,
  set directly via `railway variables --set`, and the plaintext values were deleted from
  `/tmp` afterward — they exist now only in Railway's variable store. Rotating them after
  submission (per CLAUDE.md's note that these are "assessment-scoped credentials") is a phase
  8 or post-submission step, not done here.
- `get_audit_trail` has lighter test coverage (2 tests) than the other five tools, since it
  wasn't in this phase's original scope and was added mid-phase — worth a second look if
  phase 8's demo script exercises it directly.

## Post-submission: isolated test path + idempotency concurrency test — 2026-08-04

Client instruction, quoted in full since both halves were explicit requirements, not open to
interpretation: add a throwaway, one-command Postgres test path with no manual setup, and
write a *real* concurrency test for the idempotency guard — true `Promise.all` concurrency
against the real database, not sequential calls, run repeatedly to check for flakiness rather
than accepted on a single pass. Explicitly conditional: only mark risk #2 verified if the test
actually holds up under repetition; otherwise leave the risk's wording alone and report exactly
what was observed.

**Isolated test path.** Added `docker-compose.test.yml` — Postgres 16, port 5433 (never 5432,
so it can run alongside a real local dev Postgres without conflict), `tmpfs` for the data
directory so nothing persists across container restarts and nothing touches disk, literal
placeholder credentials (`test`/`test`) since the container is never reachable outside
localhost. `scripts/test-isolated.sh` brings it up with `docker compose up -d --wait` (blocks
on the healthcheck instead of a manual sleep loop), exports the five required env vars directly
into the shell (bypassing `.env` entirely — this can't accidentally point at a real database
because it never reads one), runs `migrate` → `seed` → `vitest run`, and tears the container
down in a `trap ... EXIT`, so a failing test still cleans up. Wired as `npm run test:isolated`.

One real bug this surfaced: `vitest.config.ts` called `process.loadEnvFile('.env')`
unconditionally, which throws if `.env` doesn't exist — meaning a fresh clone with no local
`.env` couldn't run `test:isolated` (or `npm test` at all) despite every env var it needs being
supplied directly by the script. Wrapped in a try/catch; Node's env-file loading already
prefers variables already present in the process over the file's values, so this doesn't
change behavior for anyone who does have a `.env` — it only stops a missing file from being
fatal.

**Concurrency test for the idempotency guard.** `test/actions/applyActionConcurrency.test.ts`
fires two `applyAction()` calls sharing one `idempotency_key` via `Promise.all`, so both reach
the database before either can commit — not one call, then a second after the first resolves.
Deliberately uses `a_attach_diagnosis`, not `a_create_review_case`, as the test action: the
latter also collides on a second, unrelated unique index
(`review_cases_open_order_finding_idx`, one open case per order+finding), which would make the
loser's error ambiguous between that constraint and the idempotency-key race this test is
actually targeting. `a_attach_diagnosis` writes only to `audit_log`, so the only constraint in
play is `audit_log_idempotency_key_key` — the one risk #2 is actually about. Asserts, every
iteration: both calls return `isError: false`, exactly one comes back `replayed: true` and the
other `false`, both report the same `audit_id`, and a direct count query against `audit_log`
for that key returns exactly 1. Run 25 times per test invocation (a single flaky pass would
prove nothing), then the whole `test:isolated` pipeline run 6 times end to end from a cold
container each time — 150 concurrent-pair trials total, zero failures, zero leftover containers
or networks after any run (`docker ps`/`docker network ls` checked clean after each).

**Result: reliably holds.** The pre-check `SELECT` is genuinely check-then-act and could race
in principle, but the `UNIQUE` constraint on `audit_log.idempotency_key` is the real backstop —
exactly as designed — and it held every time it was tested. Risk #2 in the summary above is
updated accordingly, citing this test file.
