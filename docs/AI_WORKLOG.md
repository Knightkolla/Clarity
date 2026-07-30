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
