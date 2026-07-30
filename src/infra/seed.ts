import { pool } from './db.js';

// Deterministic per run: every timestamp is an offset from a single `now` captured once at
// the top of the script, never Math.random(). Re-running produces the same shape of data,
// just anchored to a later moment — which is what the tolerance-window rules need, since
// "healthy" only means "within N hours of now", not a fixed calendar date.
const now = new Date();
const hoursAgo = (h: number): Date => new Date(now.getTime() - h * 3600_000);
const minutesAgo = (m: number): Date => new Date(now.getTime() - m * 60_000);

interface LineSeed {
  sku: string;
  qty: number;
  allocated_qty: number;
  warehouse: string;
}

interface PaymentSeed {
  intent_id: string;
  auth_at: Date | null;
  capture_at: Date | null;
  capture_status: 'none' | 'succeeded' | 'failed';
  amount_paise: number;
}

interface FulfillmentSeed {
  warehouse: string;
  requested_at: Date;
  acked_at: Date | null;
  retry_count: number;
  carrier_ref: string | null;
  label_status: 'none' | 'created' | 'rejected';
}

interface OrderSeed {
  id: number;
  financial_status: 'pending' | 'paid' | 'refunded';
  fulfillment_status: 'unfulfilled' | 'partial' | 'fulfilled';
  total_paise: number;
  address_status: 'valid' | 'rejected' | 'unverified';
  address_reject_reason: string | null;
  risk_status: 'none' | 'hold' | 'cleared';
  risk_hold_at: Date | null;
  lines: LineSeed[];
  payment: PaymentSeed | null;
  fulfillment: FulfillmentSeed | null;
}

// Seven healthy lifecycle stages, cycled across the 40 healthy orders. Two of them
// (indices 2 and 4) deliberately sit just inside a tolerance window, to prove the windows
// actually protect a healthy order rather than only existing on paper.
const HEALTHY_TEMPLATES: Array<(id: number) => OrderSeed> = [
  // 0: fully complete
  (id) => ({
    id,
    financial_status: 'paid',
    fulfillment_status: 'fulfilled',
    total_paise: 100000 + id * 137,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-A', qty: 2, allocated_qty: 2, warehouse: 'WH1' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: hoursAgo(49),
      capture_at: hoursAgo(48),
      capture_status: 'succeeded',
      amount_paise: 100000 + id * 137,
    },
    fulfillment: {
      warehouse: 'WH1',
      requested_at: hoursAgo(40),
      acked_at: hoursAgo(39),
      retry_count: 0,
      carrier_ref: `CARRIER-${id}`,
      label_status: 'created',
    },
  }),
  // 1: freshly placed, payment not yet attempted
  (id) => ({
    id,
    financial_status: 'pending',
    fulfillment_status: 'unfulfilled',
    total_paise: 90000 + id * 113,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-B', qty: 1, allocated_qty: 0, warehouse: 'WH2' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: null,
      capture_at: null,
      capture_status: 'none',
      amount_paise: 90000 + id * 113,
    },
    fulfillment: null,
  }),
  // 2: fulfillment requested 30 min ago, unacked — well inside the 4h tolerance
  (id) => ({
    id,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 120000 + id * 151,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-C', qty: 3, allocated_qty: 3, warehouse: 'WH1' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: hoursAgo(6),
      capture_at: hoursAgo(5),
      capture_status: 'succeeded',
      amount_paise: 120000 + id * 151,
    },
    fulfillment: {
      warehouse: 'WH1',
      requested_at: minutesAgo(30),
      acked_at: null,
      retry_count: 0,
      carrier_ref: null,
      label_status: 'none',
    },
  }),
  // 3: risk hold placed 2h ago — well inside the 24h tolerance
  (id) => ({
    id,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 80000 + id * 97,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'hold',
    risk_hold_at: hoursAgo(2),
    lines: [{ sku: 'SKU-D', qty: 1, allocated_qty: 1, warehouse: 'WH2' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: hoursAgo(4),
      capture_at: hoursAgo(3),
      capture_status: 'succeeded',
      amount_paise: 80000 + id * 97,
    },
    fulfillment: null,
  }),
  // 4: capture succeeded 10 min ago, not yet reflected — well inside the 30 min tolerance
  (id) => ({
    id,
    financial_status: 'pending',
    fulfillment_status: 'unfulfilled',
    total_paise: 65000 + id * 89,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-A', qty: 1, allocated_qty: 0, warehouse: 'WH1' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: minutesAgo(12),
      capture_at: minutesAgo(10),
      capture_status: 'succeeded',
      amount_paise: 65000 + id * 89,
    },
    fulfillment: null,
  }),
  // 5: address not yet verified — a transient state, not a rejection
  (id) => ({
    id,
    financial_status: 'pending',
    fulfillment_status: 'unfulfilled',
    total_paise: 70000 + id * 101,
    address_status: 'unverified',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-B', qty: 2, allocated_qty: 0, warehouse: 'WH2' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: null,
      capture_at: null,
      capture_status: 'none',
      amount_paise: 70000 + id * 101,
    },
    fulfillment: null,
  }),
  // 6: risk hold from days ago, since cleared — fully complete otherwise
  (id) => ({
    id,
    financial_status: 'paid',
    fulfillment_status: 'fulfilled',
    total_paise: 110000 + id * 149,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'cleared',
    risk_hold_at: hoursAgo(72),
    lines: [{ sku: 'SKU-E', qty: 2, allocated_qty: 2, warehouse: 'WH1' }],
    payment: {
      intent_id: `pi_${id}`,
      auth_at: hoursAgo(81),
      capture_at: hoursAgo(80),
      capture_status: 'succeeded',
      amount_paise: 110000 + id * 149,
    },
    fulfillment: {
      warehouse: 'WH1',
      requested_at: hoursAgo(75),
      acked_at: hoursAgo(74),
      retry_count: 0,
      carrier_ref: `CARRIER-${id}`,
      label_status: 'created',
    },
  }),
];

const HEALTHY_ORDER_IDS = Array.from({ length: 40 }, (_, i) => 1000 + i);

const healthyOrders: OrderSeed[] = HEALTHY_ORDER_IDS.map((id, i) =>
  HEALTHY_TEMPLATES[i % HEALTHY_TEMPLATES.length](id),
);

// Two fixed IDs per invariant, per the client-specified demo/test IDs. Each is built to trip
// exactly one of I1/I2/I5/I6/I7 and nothing else — every other field is set to the same
// value a healthy order would have.
const dirtyOrders: OrderSeed[] = [
  // I1 capture_not_reflected: capture succeeded hours ago, financial_status never flipped.
  {
    id: 1043,
    financial_status: 'pending',
    fulfillment_status: 'unfulfilled',
    total_paise: 458000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-A', qty: 2, allocated_qty: 0, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1043',
      auth_at: hoursAgo(3),
      capture_at: hoursAgo(2),
      capture_status: 'succeeded',
      amount_paise: 458000,
    },
    fulfillment: null,
  },
  {
    id: 1044,
    financial_status: 'pending',
    fulfillment_status: 'unfulfilled',
    total_paise: 213000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-B', qty: 1, allocated_qty: 0, warehouse: 'WH2' }],
    payment: {
      intent_id: 'pi_1044',
      auth_at: hoursAgo(6),
      capture_at: hoursAgo(5),
      capture_status: 'succeeded',
      amount_paise: 213000,
    },
    fulfillment: null,
  },
  // I2 oversell_unallocatable: paid, but a line can't be fully allocated.
  {
    id: 1051,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 340000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-OVERSELL-1', qty: 5, allocated_qty: 2, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1051',
      auth_at: hoursAgo(11),
      capture_at: hoursAgo(10),
      capture_status: 'succeeded',
      amount_paise: 340000,
    },
    fulfillment: null,
  },
  {
    id: 1052,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 256000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-OVERSELL-2', qty: 4, allocated_qty: 1, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1052',
      auth_at: hoursAgo(13),
      capture_at: hoursAgo(12),
      capture_status: 'succeeded',
      amount_paise: 256000,
    },
    fulfillment: null,
  },
  // I5 fulfillment_unacked: requested hours ago, still unacked, past the 4h tolerance.
  {
    id: 1060,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 175000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-C', qty: 2, allocated_qty: 2, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1060',
      auth_at: hoursAgo(21),
      capture_at: hoursAgo(20),
      capture_status: 'succeeded',
      amount_paise: 175000,
    },
    fulfillment: {
      warehouse: 'WH1',
      requested_at: hoursAgo(6),
      acked_at: null,
      retry_count: 1,
      carrier_ref: null,
      label_status: 'none',
    },
  },
  {
    id: 1061,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 198000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-D', qty: 1, allocated_qty: 1, warehouse: 'WH2' }],
    payment: {
      intent_id: 'pi_1061',
      auth_at: hoursAgo(11),
      capture_at: hoursAgo(10),
      capture_status: 'succeeded',
      amount_paise: 198000,
    },
    fulfillment: {
      warehouse: 'WH2',
      requested_at: hoursAgo(10),
      acked_at: null,
      retry_count: 2,
      carrier_ref: null,
      label_status: 'none',
    },
  },
  // I6 address_rejected: address validation failed, order otherwise fully progressed.
  {
    id: 1072,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 132000,
    address_status: 'rejected',
    address_reject_reason: 'undeliverable_address',
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-A', qty: 2, allocated_qty: 2, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1072',
      auth_at: hoursAgo(31),
      capture_at: hoursAgo(30),
      capture_status: 'succeeded',
      amount_paise: 132000,
    },
    fulfillment: null,
  },
  {
    id: 1073,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 189000,
    address_status: 'rejected',
    address_reject_reason: 'po_box_not_supported',
    risk_status: 'none',
    risk_hold_at: null,
    lines: [{ sku: 'SKU-B', qty: 1, allocated_qty: 1, warehouse: 'WH2' }],
    payment: {
      intent_id: 'pi_1073',
      auth_at: hoursAgo(15),
      capture_at: hoursAgo(14),
      capture_status: 'succeeded',
      amount_paise: 189000,
    },
    fulfillment: null,
  },
  // I7 risk_hold_uncleared: hold placed over 24h ago, never resolved.
  {
    id: 1080,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 410000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'hold',
    risk_hold_at: hoursAgo(30),
    lines: [{ sku: 'SKU-C', qty: 3, allocated_qty: 3, warehouse: 'WH1' }],
    payment: {
      intent_id: 'pi_1080',
      auth_at: hoursAgo(36),
      capture_at: hoursAgo(35),
      capture_status: 'succeeded',
      amount_paise: 410000,
    },
    fulfillment: null,
  },
  {
    id: 1081,
    financial_status: 'paid',
    fulfillment_status: 'unfulfilled',
    total_paise: 275000,
    address_status: 'valid',
    address_reject_reason: null,
    risk_status: 'hold',
    risk_hold_at: hoursAgo(48),
    lines: [{ sku: 'SKU-D', qty: 2, allocated_qty: 2, warehouse: 'WH2' }],
    payment: {
      intent_id: 'pi_1081',
      auth_at: hoursAgo(49),
      capture_at: hoursAgo(48),
      capture_status: 'succeeded',
      amount_paise: 275000,
    },
    fulfillment: null,
  },
];

const allOrders = [...healthyOrders, ...dirtyOrders];

const INVENTORY: Array<{ sku: string; warehouse: string; on_hand: number; reserved: number }> = [
  { sku: 'SKU-A', warehouse: 'WH1', on_hand: 500, reserved: 120 },
  { sku: 'SKU-A', warehouse: 'WH2', on_hand: 300, reserved: 50 },
  { sku: 'SKU-B', warehouse: 'WH1', on_hand: 400, reserved: 80 },
  { sku: 'SKU-B', warehouse: 'WH2', on_hand: 350, reserved: 60 },
  { sku: 'SKU-C', warehouse: 'WH1', on_hand: 450, reserved: 100 },
  { sku: 'SKU-C', warehouse: 'WH2', on_hand: 200, reserved: 40 },
  { sku: 'SKU-D', warehouse: 'WH1', on_hand: 380, reserved: 70 },
  { sku: 'SKU-D', warehouse: 'WH2', on_hand: 320, reserved: 55 },
  { sku: 'SKU-E', warehouse: 'WH1', on_hand: 260, reserved: 30 },
  { sku: 'SKU-E', warehouse: 'WH2', on_hand: 240, reserved: 25 },
  // Genuinely short everywhere — order 1051's shortfall cannot be reallocated.
  { sku: 'SKU-OVERSELL-1', warehouse: 'WH1', on_hand: 2, reserved: 2 },
  // Short at the order's own warehouse, but feasible elsewhere — order 1052's shortfall
  // could be met by a reallocation, which is the distinction the finding's evidence payload
  // needs to carry in phase 2.
  { sku: 'SKU-OVERSELL-2', warehouse: 'WH1', on_hand: 1, reserved: 1 },
  { sku: 'SKU-OVERSELL-2', warehouse: 'WH2', on_hand: 10, reserved: 0 },
];

async function seed(): Promise<void> {
  await pool.query(
    'TRUNCATE audit_log, review_cases, fulfillments, inventory, payments, order_lines, orders, customers RESTART IDENTITY CASCADE',
  );

  for (const inv of INVENTORY) {
    await pool.query(
      'INSERT INTO inventory (sku, warehouse, on_hand, reserved, synced_at) VALUES ($1, $2, $3, $4, $5)',
      [inv.sku, inv.warehouse, inv.on_hand, inv.reserved, now],
    );
  }

  for (const order of allOrders) {
    const customer = await pool.query<{ id: number }>(
      'INSERT INTO customers (email, phone, name) VALUES ($1, $2, $3) RETURNING id',
      [`customer${order.id}@example.test`, `+91900000${order.id}`, `Customer ${order.id}`],
    );
    const customerId = customer.rows[0].id;

    await pool.query(
      `INSERT INTO orders
        (id, customer_id, status, financial_status, fulfillment_status, total_paise,
         address_status, address_reject_reason, risk_status, risk_hold_at, created_at, updated_at)
       VALUES ($1, $2, 'open', $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
      [
        order.id,
        customerId,
        order.financial_status,
        order.fulfillment_status,
        order.total_paise,
        order.address_status,
        order.address_reject_reason,
        order.risk_status,
        order.risk_hold_at,
        hoursAgo(96),
      ],
    );

    for (const line of order.lines) {
      await pool.query(
        'INSERT INTO order_lines (order_id, sku, qty, allocated_qty, warehouse) VALUES ($1, $2, $3, $4, $5)',
        [order.id, line.sku, line.qty, line.allocated_qty, line.warehouse],
      );
    }

    if (order.payment) {
      await pool.query(
        `INSERT INTO payments (order_id, intent_id, auth_at, capture_at, capture_status, amount_paise)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          order.id,
          order.payment.intent_id,
          order.payment.auth_at,
          order.payment.capture_at,
          order.payment.capture_status,
          order.payment.amount_paise,
        ],
      );
    }

    if (order.fulfillment) {
      await pool.query(
        `INSERT INTO fulfillments (order_id, warehouse, requested_at, acked_at, retry_count, carrier_ref, label_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          order.id,
          order.fulfillment.warehouse,
          order.fulfillment.requested_at,
          order.fulfillment.acked_at,
          order.fulfillment.retry_count,
          order.fulfillment.carrier_ref,
          order.fulfillment.label_status,
        ],
      );
    }
  }

  console.log(`Seeded ${healthyOrders.length} healthy orders and ${dirtyOrders.length} broken orders.`);
}

await seed();
await pool.end();
