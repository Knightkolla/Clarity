import { pool } from '../infra/db.js';

export type OrderStatus = 'open' | 'cancelled' | 'closed';
export type FinancialStatus = 'pending' | 'paid' | 'refunded';
export type FulfillmentStatus = 'unfulfilled' | 'partial' | 'fulfilled';
export type AddressStatus = 'valid' | 'rejected' | 'unverified';
export type RiskStatus = 'none' | 'hold' | 'cleared';
export type CaptureStatus = 'none' | 'succeeded' | 'failed';
export type LabelStatus = 'none' | 'created' | 'rejected';

export interface InventoryByWarehouse {
  warehouse: string;
  onHand: number;
  reserved: number;
  syncedAt: Date;
}

export interface OrderLineContext {
  id: number;
  sku: string;
  qty: number;
  allocatedQty: number;
  warehouse: string;
  // Every warehouse currently stocking this SKU, not just this line's own — needed to tell
  // whether a shortfall could be met by reallocation elsewhere (BUILD_SPEC section 5).
  inventory: InventoryByWarehouse[];
}

export interface PaymentContext {
  id: number;
  intentId: string;
  authAt: Date | null;
  captureAt: Date | null;
  captureStatus: CaptureStatus;
  amountPaise: number;
}

export interface FulfillmentContext {
  id: number;
  warehouse: string;
  requestedAt: Date;
  ackedAt: Date | null;
  retryCount: number;
  carrierRef: string | null;
  labelStatus: LabelStatus;
}

export interface OrderContext {
  order: {
    id: number;
    customerId: number;
    status: OrderStatus;
    financialStatus: FinancialStatus;
    fulfillmentStatus: FulfillmentStatus;
    totalPaise: number;
    addressStatus: AddressStatus;
    addressRejectReason: string | null;
    riskStatus: RiskStatus;
    riskHoldAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
  lines: OrderLineContext[];
  payments: PaymentContext[];
  fulfillments: FulfillmentContext[];
}

interface RawInventory {
  warehouse: string;
  on_hand: number;
  reserved: number;
  synced_at: string;
}

interface RawLine {
  id: number;
  sku: string;
  qty: number;
  allocated_qty: number;
  warehouse: string;
  inventory: RawInventory[] | null;
}

interface RawPayment {
  id: number;
  intent_id: string;
  auth_at: string | null;
  capture_at: string | null;
  capture_status: CaptureStatus;
  amount_paise: number;
}

interface RawFulfillment {
  id: number;
  warehouse: string;
  requested_at: string;
  acked_at: string | null;
  retry_count: number;
  carrier_ref: string | null;
  label_status: LabelStatus;
}

interface RawRow {
  id: number;
  customer_id: number;
  status: OrderStatus;
  financial_status: FinancialStatus;
  fulfillment_status: FulfillmentStatus;
  total_paise: number;
  address_status: AddressStatus;
  address_reject_reason: string | null;
  risk_status: RiskStatus;
  risk_hold_at: Date | null;
  created_at: Date;
  updated_at: Date;
  lines: RawLine[];
  payments: RawPayment[];
  fulfillments: RawFulfillment[];
}

// One statement, one round trip: a single Postgres query already observes one consistent
// snapshot under MVCC (BUILD_SPEC 4b), so every rule sees identical data without an explicit
// transaction. LATERAL + json_agg nests the child rows so the result is one row per order
// rather than a cross-joined, denormalized result set that would need JS-side dedup.
const ORDER_CONTEXT_QUERY = `
  SELECT
    o.id,
    o.customer_id,
    o.status,
    o.financial_status,
    o.fulfillment_status,
    o.total_paise,
    o.address_status,
    o.address_reject_reason,
    o.risk_status,
    o.risk_hold_at,
    o.created_at,
    o.updated_at,
    COALESCE(lines.lines, '[]'::json) AS lines,
    COALESCE(pays.payments, '[]'::json) AS payments,
    COALESCE(fulfs.fulfillments, '[]'::json) AS fulfillments
  FROM orders o
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object(
      'id', ol.id,
      'sku', ol.sku,
      'qty', ol.qty,
      'allocated_qty', ol.allocated_qty,
      'warehouse', ol.warehouse,
      'inventory', (
        SELECT json_agg(json_build_object(
          'warehouse', inv.warehouse,
          'on_hand', inv.on_hand,
          'reserved', inv.reserved,
          'synced_at', inv.synced_at
        ) ORDER BY inv.warehouse)
        FROM inventory inv
        WHERE inv.sku = ol.sku
      )
    ) ORDER BY ol.id) AS lines
    FROM order_lines ol
    WHERE ol.order_id = o.id
  ) lines ON true
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object(
      'id', p.id,
      'intent_id', p.intent_id,
      'auth_at', p.auth_at,
      'capture_at', p.capture_at,
      'capture_status', p.capture_status,
      'amount_paise', p.amount_paise
    ) ORDER BY p.id) AS payments
    FROM payments p
    WHERE p.order_id = o.id
  ) pays ON true
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object(
      'id', f.id,
      'warehouse', f.warehouse,
      'requested_at', f.requested_at,
      'acked_at', f.acked_at,
      'retry_count', f.retry_count,
      'carrier_ref', f.carrier_ref,
      'label_status', f.label_status
    ) ORDER BY f.id) AS fulfillments
    FROM fulfillments f
    WHERE f.order_id = o.id
  ) fulfs ON true
  WHERE o.id = $1
`;

function toDate(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

export async function loadOrderContext(orderId: number): Promise<OrderContext | null> {
  const result = await pool.query<RawRow>(ORDER_CONTEXT_QUERY, [orderId]);
  const row = result.rows[0];
  if (!row) return null;

  return {
    order: {
      id: row.id,
      customerId: row.customer_id,
      status: row.status,
      financialStatus: row.financial_status,
      fulfillmentStatus: row.fulfillment_status,
      totalPaise: row.total_paise,
      addressStatus: row.address_status,
      addressRejectReason: row.address_reject_reason,
      riskStatus: row.risk_status,
      riskHoldAt: row.risk_hold_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    lines: row.lines.map((line) => ({
      id: line.id,
      sku: line.sku,
      qty: line.qty,
      allocatedQty: line.allocated_qty,
      warehouse: line.warehouse,
      inventory: (line.inventory ?? []).map((inv) => ({
        warehouse: inv.warehouse,
        onHand: inv.on_hand,
        reserved: inv.reserved,
        syncedAt: new Date(inv.synced_at),
      })),
    })),
    payments: row.payments.map((payment) => ({
      id: payment.id,
      intentId: payment.intent_id,
      authAt: toDate(payment.auth_at),
      captureAt: toDate(payment.capture_at),
      captureStatus: payment.capture_status,
      amountPaise: payment.amount_paise,
    })),
    fulfillments: row.fulfillments.map((fulfillment) => ({
      id: fulfillment.id,
      warehouse: fulfillment.warehouse,
      requestedAt: new Date(fulfillment.requested_at),
      ackedAt: toDate(fulfillment.acked_at),
      retryCount: fulfillment.retry_count,
      carrierRef: fulfillment.carrier_ref,
      labelStatus: fulfillment.label_status,
    })),
  };
}
