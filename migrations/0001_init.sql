-- Commerce Ops MCP: initial schema.
-- Eight tables per docs/DATA_MODEL.md section 2 and docs/BUILD_SPEC.md section 4.
--
-- Read-only to this system: customers, orders, order_lines, payments, inventory, fulfillments.
-- Written by this system: review_cases, audit_log, and order notes (a column on orders).

CREATE TABLE customers (
    id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email       TEXT NOT NULL UNIQUE,
    phone       TEXT NOT NULL,
    name        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- orders.id is assigned explicitly (by the seed, standing in for the upstream commerce
-- system) rather than generated here, since this table is never written by this system.
CREATE TABLE orders (
    id                      INTEGER PRIMARY KEY,
    customer_id             INTEGER NOT NULL REFERENCES customers (id),
    status                  TEXT NOT NULL CHECK (status IN ('open', 'cancelled', 'closed')),
    financial_status        TEXT NOT NULL CHECK (financial_status IN ('pending', 'paid', 'refunded')),
    fulfillment_status      TEXT NOT NULL CHECK (fulfillment_status IN ('unfulfilled', 'partial', 'fulfilled')),
    total_paise             INTEGER NOT NULL CHECK (total_paise >= 0),
    address_status          TEXT NOT NULL CHECK (address_status IN ('valid', 'rejected', 'unverified')),
    address_reject_reason   TEXT,
    risk_status             TEXT NOT NULL CHECK (risk_status IN ('none', 'hold', 'cleared')),
    risk_hold_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (risk_status <> 'hold' OR risk_hold_at IS NOT NULL)
);

CREATE TABLE order_lines (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES orders (id),
    sku             TEXT NOT NULL,
    qty             INTEGER NOT NULL CHECK (qty > 0),
    allocated_qty   INTEGER NOT NULL DEFAULT 0 CHECK (allocated_qty >= 0),
    warehouse       TEXT NOT NULL,
    CHECK (allocated_qty <= qty)
);

-- Read only; never written. The authoritative record of what the processor did.
CREATE TABLE payments (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES orders (id),
    intent_id       TEXT NOT NULL,
    auth_at         TIMESTAMPTZ,
    capture_at      TIMESTAMPTZ,
    capture_status  TEXT NOT NULL CHECK (capture_status IN ('none', 'succeeded', 'failed')),
    amount_paise    INTEGER NOT NULL CHECK (amount_paise >= 0)
);

-- No FK to order_lines.sku/warehouse: inventory is a separate system in reality and the two
-- are allowed to disagree. That disagreement is what oversell_unallocatable detects.
CREATE TABLE inventory (
    sku         TEXT NOT NULL,
    warehouse   TEXT NOT NULL,
    on_hand     INTEGER NOT NULL CHECK (on_hand >= 0),
    reserved    INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    synced_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (sku, warehouse),
    CHECK (reserved <= on_hand)
);

CREATE TABLE fulfillments (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES orders (id),
    warehouse       TEXT NOT NULL,
    requested_at    TIMESTAMPTZ NOT NULL,
    acked_at        TIMESTAMPTZ,
    retry_count     INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    carrier_ref     TEXT,
    label_status    TEXT NOT NULL DEFAULT 'none' CHECK (label_status IN ('none', 'created', 'rejected'))
);

-- The escalation record; primary write target of this system.
CREATE TABLE review_cases (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES orders (id),
    finding_id      TEXT NOT NULL,
    action_id       TEXT NOT NULL,
    action_class    TEXT NOT NULL,
    assigned_team   TEXT NOT NULL,
    reason          TEXT NOT NULL,
    evidence_json   JSONB NOT NULL,
    requested_by    TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'applied')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at     TIMESTAMPTZ,
    resolved_by     TEXT,
    idempotency_key TEXT NOT NULL
);

-- I9: at most one open review case per (order, finding). Structural, not application logic.
CREATE UNIQUE INDEX review_cases_open_order_finding_idx
    ON review_cases (order_id, finding_id)
    WHERE status = 'open';

-- Every write, with before/after state. I8: a write and its audit row commit together.
CREATE TABLE audit_log (
    id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id        INTEGER NOT NULL REFERENCES orders (id),
    actor           TEXT NOT NULL,
    action          TEXT NOT NULL,
    before_json     JSONB,
    after_json      JSONB,
    reversible      BOOLEAN NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
