# Data Model and Authority Boundary

Commerce Ops MCP. Documented before implementation, per your note.

**Version 0.1, 30 July 2026.** Living document. Anything that changes during the build is
recorded in section 10 with the reason, rather than quietly amended.

All data is synthetic. PostgreSQL. Money as integer paise. Timestamps `TIMESTAMPTZ`, UTC.

---

## 1. Scope rule

An entity exists only if a diagnostic rule reads it or an allowed action writes it. Nothing
else is modelled. Eight tables, listed with the reason each one earns its place.

Excluded on purpose, with the reason:

| Excluded | Why |
|---|---|
| Catalogue, variants, pricing | No rule reads product attributes |
| Returns, RMA, refunds | Refunds are outside the action boundary, so no rule can act on them |
| Webhook event log | Would be the correct place to prove a missed notification. Excluded for time; the absence of a status transition is used as the proxy signal instead, and this is a stated limitation |
| Shipments, tracking events | Post-handoff tracking is a different problem from orders that never ship |
| Carriers, label vendors | No external calls in scope |
| Staff users, roles, permissions | Auth is out of scope; `actor` is a caller-supplied string |
| Discounts, tax lines, currencies | Single currency, no rule depends on order composition |

---

## 2. Entities

**`customers`** — needed because ops looks orders up by email or phone, not order number.
`id, email, phone, name, created_at`

**`orders`** — the root aggregate.
`id, customer_id, status, financial_status, fulfillment_status, total_paise,
address_status, address_reject_reason, risk_status, risk_hold_at, created_at, updated_at`

**`order_lines`** — needed to detect allocation shortfalls at line level, not order level.
`id, order_id, sku, qty, allocated_qty, warehouse`

**`payments`** — the authoritative record of what the processor did. Read only; never written.
`id, order_id, intent_id, auth_at, capture_at, capture_status, amount_paise`

**`inventory`** — per SKU per warehouse. `synced_at` matters: a stale feed is itself a finding.
`sku, warehouse, on_hand, reserved, synced_at` (PK `sku, warehouse`)

**`fulfillments`** — the request to the warehouse and whether it was acknowledged.
`id, order_id, warehouse, requested_at, acked_at, retry_count, carrier_ref, label_status`

**`review_cases`** — the escalation record. This is the primary write target of the system.
`id, order_id, finding_id, action_id, action_class, assigned_team, reason,
evidence_json, requested_by, status, created_at, resolved_at, resolved_by, idempotency_key`

**`audit_log`** — every write, with before and after state.
`id, order_id, actor, action, before_json, after_json, reversible, idempotency_key, created_at`

## 3. Relationships

```
customers 1---N orders 1---N order_lines
                  |
                  +---N payments        (read-only, processor record of truth)
                  +---N fulfillments
                  +---N review_cases
                  +---N audit_log

inventory (sku, warehouse) <--- referenced by order_lines.sku / .warehouse
                                (no FK: inventory is a separate system in reality)
```

`inventory` deliberately has no foreign key to `order_lines`. In a real deployment these live
in different systems and can legitimately disagree. That disagreement is precisely what the
system is built to detect, so the schema must permit it.

## 4. Statuses

| Field | Values | Notes |
|---|---|---|
| `orders.status` | `open`, `cancelled`, `closed` | Only `open` orders are diagnosed |
| `orders.financial_status` | `pending`, `paid`, `refunded` | Mirror of the processor. Can drift. Never written by this system |
| `orders.fulfillment_status` | `unfulfilled`, `partial`, `fulfilled` | Never written by this system |
| `orders.address_status` | `valid`, `rejected`, `unverified` | `rejected` carries a reason |
| `orders.risk_status` | `none`, `hold`, `cleared` | `hold` requires `risk_hold_at` |
| `payments.capture_status` | `none`, `succeeded`, `failed` | Source of truth for money |
| `fulfillments.label_status` | `none`, `created`, `rejected` | |
| `review_cases.status` | `open`, `approved`, `rejected`, `applied` | Only `open` is created in this scope |

Intended progression for a healthy order:

```
created -> financial_status: pending -> paid
        -> lines allocated (allocated_qty = qty)
        -> fulfillment requested -> acknowledged
        -> fulfillment_status: unfulfilled -> fulfilled
```

Every diagnostic finding is a stall at one of those arrows.

## 5. Invariants

This is the centre of the design. **Each diagnostic rule is one invariant violation plus a
tolerance window.** The rules are not a list of symptoms someone thought of; they are the
negation of the invariants below.

| # | Invariant | Tolerance | Violation = finding |
|---|---|---|---|
| I1 | If a payment capture succeeded, the order is `paid` | 30 min | `capture_not_reflected` |
| I2 | For every line, `allocated_qty = qty` on a paid order | none | `oversell_unallocatable` |
| I3 | `allocated_qty <= qty` always | none | data corruption, not an ops finding |
| I4 | `inventory.reserved <= inventory.on_hand` | none | data corruption |
| I5 | A fulfillment request is acknowledged | 4 h | `fulfillment_unacked` |
| I6 | An open order has `address_status = valid` | none | `address_rejected` |
| I7 | A risk hold is resolved | 24 h | `risk_hold_uncleared` |
| I8 | Every state change has exactly one audit row, written in the same transaction | none | enforced structurally |
| I9 | At most one `open` review case per (order, finding) | none | enforced by unique index |

Tolerance windows exist because a short lag is normal system behaviour, not a defect. Without
I1's 30-minute window the system would flag healthy orders mid-settlement.

The synthetic dataset is built directly from this table: 40 orders that violate nothing, and
10 that each violate exactly one invariant. The test suite asserts both directions, so a false
positive on a healthy order is a test failure.

## 6. Authority boundary

Per your note that conclusive diagnosis does not by itself authorize a write, authority is
decided by the class of action required, independently of diagnostic confidence.

| Class | Covers | Executable |
|---|---|---|
| `EXTERNAL_EFFECT` | any call to a processor, carrier or warehouse system | Never |
| `FINANCIAL_STATE` | `financial_status`, captures, voids, refunds, holds | Never |
| `PHYSICAL_STATE` | stock allocation or reservation, fulfillment requeue | Never |
| `POLICY_DECISION` | address correction, fraud clearance | Never |
| `INTERNAL_RECORD` | review cases, internal notes | Yes, gated |

The gate checks class first, then value. A restricted class routes to human review at any
order value. The value threshold applies only within `INTERNAL_RECORD`.

The escalation set is therefore computed, not chosen. Every finding whose resolving action
falls in one of the top four classes escalates by construction.

### Mapping

| Finding | Resolving action | Class | Outcome |
|---|---|---|---|
| `capture_not_reflected` | reconcile order financial status | `FINANCIAL_STATE` | escalate to `finance` |
| `oversell_unallocatable` | reallocate or backorder | `PHYSICAL_STATE` | escalate to `inventory` |
| `fulfillment_unacked` | requeue the warehouse request | `PHYSICAL_STATE` | escalate to `fulfillment` |
| `address_rejected` | correct the delivery address | `POLICY_DECISION` | escalate to `support` |
| `risk_hold_uncleared` | clear or cancel the hold | `POLICY_DECISION` | escalate to `risk` |

### Allowed actions

Two, both `INTERNAL_RECORD`:

**`a_create_review_case`** — creates a routed case carrying the finding, the evidence snapshot
and the requesting actor. This is the escalation, and it is a real write with real hazards: a
duplicate case means a supervisor works the same problem twice. It therefore passes through
the full preview, token, idempotency and audit path.

**`a_attach_diagnosis`** — writes the diagnosis and evidence to the order as an internal note
so the next person handling the same order does not re-investigate. Supports the
repeat-contact measure without touching operational state.

Nothing in the allowed set moves money, alters stock, or contacts an external system.

## 7. Consistency and atomicity

Diagnosis runs inside a single `REPEATABLE READ` transaction, so every rule evaluates against
one database snapshot. Rules cannot disagree because they cannot see different data.

Every allowed write and its `audit_log` row are committed in one transaction. A state change
without its audit record is impossible by construction, not by convention.

Duplicate suppression is structural: a unique index on `review_cases (order_id, finding_id)`
where `status = 'open'`, and a unique constraint on `audit_log.idempotency_key`. A retried
call returns the original result and writes nothing.

## 8. One item for your call

`capture_not_reflected` is resolved by copying an already-confirmed processor outcome into a
stale local mirror. No processor call, no money movement. I have classified it as
`FINANCIAL_STATE` and therefore restricted, on the basis that any write to
`orders.financial_status` is a financial state change regardless of how well evidenced it is.

That is the conservative reading of your constraint and it is what I am building. If you
intended local reconciliation against a confirmed capture to sit inside the allowed boundary,
say so and I will move it. I would rather over-restrict and be corrected than assume the
permission.

## 9. Known limitations

- No webhook event log, so a missed notification is inferred from the absence of a status
  transition rather than proven from a delivery record.
- `audit_log.actor` and `review_cases.requested_by` are caller-supplied strings. Real identity
  requires authenticated sessions, which are out of scope.
- Review cases are created but not worked. There is no approval workflow in this scope, so
  cases terminate at `open`.
- Inventory is modelled as a single current level per SKU per warehouse, with no movement
  ledger, so the system detects a discrepancy but cannot explain how it arose.

---

## 10. Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 30 Jul | Initial. Eight entities, five invariants, action-class boundary, two executable actions. |