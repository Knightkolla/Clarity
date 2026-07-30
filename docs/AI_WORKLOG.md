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
