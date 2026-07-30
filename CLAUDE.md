# CLAUDE.md

Operating context for any coding agent working in this repo. Read this fully before writing code.

---

## What this is

A remotely hosted MCP server that lets a frontline operations person diagnose stalled
e-commerce orders and route the fix to the right team, without an engineer. Built as a paid
take-home assessment. All data is synthetic.

Full documents live in `docs/`. Read `docs/DATA_MODEL.md` and `docs/BUILD_SPEC.md` before
starting any phase.

## Two non-negotiable principles

**1. The model never determines correctness.** Diagnosis is deterministic TypeScript against a
database snapshot. The same order produces the same findings every call. Never introduce an LLM
call into the diagnosis path.

**2. Diagnosis never confers authority.** Whether an action may execute is decided by its action
class, independently of how well evidenced the finding is. A conclusive diagnosis does not
authorize a write.

If a change you are about to make weakens either of these, stop and ask.

## The authority model

| Class | Executable |
|---|---|
| `EXTERNAL_EFFECT` | Never |
| `FINANCIAL_STATE` | Never |
| `PHYSICAL_STATE` | Never |
| `POLICY_DECISION` | Never |
| `INTERNAL_RECORD` | Yes, gated by order value |

Gate order is **class first, value second**. Never the other way around.

Exactly two executable actions exist: `a_create_review_case` and `a_attach_diagnosis`. Do not
add a third without being asked. In particular, do not make any of these executable, however
well evidenced the finding: reconciling payment status, reallocating stock, requeuing
fulfillment, correcting an address, clearing a fraud hold. All five escalate by design. This was
a client instruction, not a preference.

## Table access

| Read-only, never written | Written by this system |
|---|---|
| `orders`, `order_lines`, `payments`, `inventory`, `fulfillments` | `review_cases`, `audit_log`, order notes |

Any code path that writes a commerce table is a bug. This split is also the future replica
boundary, so do not blur it for convenience.

## The six tools

Do not add a seventh without being asked.

| Tool | Writes |
|---|---|
| `list_open_exceptions` | No |
| `find_order` | No |
| `diagnose_order` | No |
| `preview_action` | No |
| `apply_action` | **Yes, the only one** |
| `get_audit_trail` | No |

## The five rules

Each is one invariant violation plus a tolerance window. Never invent a sixth rule; if the data
suggests one, raise it rather than adding it.

| Rule | Invariant | Tolerance |
|---|---|---|
| `capture_not_reflected` | A succeeded capture implies the order is paid | 30 min |
| `oversell_unallocatable` | `allocated_qty = qty` on a paid order | none |
| `fulfillment_unacked` | A fulfillment request is acknowledged | 4 h |
| `address_rejected` | An open order has a valid address | none |
| `risk_hold_uncleared` | A risk hold is resolved | 24 h |

Tolerance windows exist because short lag is normal. Removing them causes false positives on
healthy orders, which is the failure mode that gets a diagnostic tool abandoned.

## Write path, in order

```
preview_action
  load context -> authority gate -> computeDiff (pure) -> sign token -> return diff + token

apply_action
  verify signature and expiry
  reload, recompute diff, compare hash    -> mismatch = stale_preview
  authority gate AGAIN (never trust the token alone)
  BEGIN; target write; audit row; COMMIT
  on idempotency key conflict: return the stored original, replayed: true
```

The token binds to a hash of the computed diff, not just the order. The guarantee is "what was
approved is still what will happen."

## House rules

- **Money is integer paise.** Never a float. Field names end `_paise`.
- **`pg` returns `BIGINT`/`NUMERIC` as strings.** Use `INTEGER` for paise or register a type parser.
- **ESM.** `"type": "module"`, `.js` extensions on relative imports even from `.ts`.
- **Express 5 does not auto-catch async errors.** Wrap every handler.
- **No floating promises.** `@typescript-eslint/no-floating-promises` is on. Do not disable it.
- **Errors are written for an agent reader.** Every error returns `{ error, message, retryable }`
  where `message` names the next action. No stack traces cross the wire.
- **Domain layer imports nothing from MCP.** Rules and actions are plain functions over plain data.
- **Timestamps are `TIMESTAMPTZ`,** serialized explicitly to ISO strings.
- **Config is Zod-parsed at boot.** Missing value means crash loudly, never a silent default.

## Read strategy

`diagnose_order` uses **one joined query**. A single Postgres statement is already a consistent
snapshot under MVCC, so no explicit transaction is needed for the read.

`list_open_exceptions` uses **one set-based query per rule**. Do not load a context per order and
loop; that is N+1 and scales with the order book rather than the answer.

Consequence: each rule exists twice, as a TypeScript predicate and a SQL predicate. A parity test
asserts both agree across the whole seed. If you change one, change and re-test the other.

## Out of scope

Do not build, even if it seems helpful: a frontend, authentication or user management, a complete
commerce backend, CI/CD, catalogue, returns, refunds, a webhook receiver, carrier integration,
multi-tenancy, a review-case approval workflow.

`audit_log.actor` and `review_cases.requested_by` are caller-supplied strings. That is intentional.

## Phases

Work one phase at a time. Do not start a phase until the previous gate passes. Full detail in
`docs/BUILD_SPEC.md` section 12.

| # | Work | Gate |
|---|---|---|
| 0 | repo, ESM tsconfig, env parsing, health endpoint, Postgres connection | `/health` reports db ok |
| 1 | migrations, deterministic seed, invariant checker | seed asserts 40 clean, 10 dirty |
| 2 | snapshot loader, 5 rules, rule tests | 10 rule tests green |
| 3 | action classes, authority gate, authority tests | 6 authority tests green |
| 4 | MCP wiring, 3 read tools | a real MCP client lists the tools |
| 5 | diff engine, token, `preview_action` | 4 token tests green |
| 6 | `apply_action`: atomic write and audit, idempotency, review cases | 5 tests green |
| 7 | error contract pass, tool description rewrite, deploy | hosted URL live |
| 8 | demo rehearsal, video, README, AI worklog | submitted |

**Current phase: 0.**

## Tests

31 tests, targeting consequences rather than coverage. The false-positive group matters as much
as detection: every rule must stay silent across all 40 healthy orders.

Seed data is deterministic. Never introduce randomness that varies between runs; it makes tests
flaky and the demo unreliable.

## Tool descriptions are the interface

The consumer is an agent reading descriptions at runtime, not a developer reading docs.

- Front-load the most important sentence. Agents may not read to the end.
- State when **not** to use a tool and what to use instead.
- Put the next instruction in the response payload as `next_step`, not only in the description.
- Bound every list response and report the total separately from what was returned.

## Rejected alternatives

Do not reintroduce these. Each was considered and rejected for a stated reason, recorded in
`docs/SYSTEM_DESIGN.md` section 12b of the build spec.

- Materialised view for the worklist
- A separate exceptions database
- A reasoning agent inside the server
- Agent-first diagnosis with deterministic fallback
- A combined `fix_order` tool that diagnoses and writes in one call

## Worklog

`docs/AI_WORKLOG.md` is a required deliverable. Append to it as work happens, not at the end.
Record the model used per phase and why, prompts that shaped the design, any suggestion that was
rejected or substantially changed, how each phase was verified, and remaining risks.