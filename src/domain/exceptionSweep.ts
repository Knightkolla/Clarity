import { resolvingActionFor } from './actions/classes.js';
import { pool } from '../infra/db.js';
import { RULES } from './rules/index.js';
import type { Severity } from './rules/types.js';

// The list_open_exceptions read strategy from BUILD_SPEC section 4b: one set-based query per
// rule, never a context load per order. Shared with diagnose_order's "related orders with the
// same finding," which is the same sweep for a single finding id.

export interface OpenException {
  orderId: number;
  findingId: string;
  severity: Severity;
  assignedTeam: string | undefined;
  sinceAt: Date;
}

interface SweepRow {
  order_id: number;
  since_at: string;
}

// Each query returns (order_id, since_at) for open orders currently tripping that invariant,
// with the same tolerance windows as the domain rules. since_at is the timestamp the
// violation is measured from — the same field each rule's tolerance check uses — so
// older_than_hours filters consistently against "how long has this actually been broken."
const SWEEP_QUERIES: Readonly<Record<string, string>> = {
  capture_not_reflected: `
    SELECT DISTINCT o.id AS order_id, p.capture_at AS since_at
    FROM orders o
    JOIN payments p ON p.order_id = o.id
    WHERE o.status = 'open'
      AND p.capture_status = 'succeeded'
      AND p.capture_at < now() - interval '30 minutes'
      AND o.financial_status <> 'paid'
      AND ($1::double precision IS NULL OR p.capture_at < now() - make_interval(secs => $1::double precision * 3600))
  `,
  oversell_unallocatable: `
    SELECT DISTINCT o.id AS order_id, o.updated_at AS since_at
    FROM orders o
    JOIN order_lines ol ON ol.order_id = o.id
    WHERE o.status = 'open'
      AND o.financial_status = 'paid'
      AND ol.allocated_qty <> ol.qty
      AND ($1::double precision IS NULL OR o.updated_at < now() - make_interval(secs => $1::double precision * 3600))
  `,
  fulfillment_unacked: `
    SELECT DISTINCT o.id AS order_id, f.requested_at AS since_at
    FROM orders o
    JOIN fulfillments f ON f.order_id = o.id
    WHERE o.status = 'open'
      AND f.acked_at IS NULL
      AND f.requested_at < now() - interval '4 hours'
      AND ($1::double precision IS NULL OR f.requested_at < now() - make_interval(secs => $1::double precision * 3600))
  `,
  address_rejected: `
    SELECT id AS order_id, updated_at AS since_at
    FROM orders
    WHERE status = 'open'
      AND address_status = 'rejected'
      AND ($1::double precision IS NULL OR updated_at < now() - make_interval(secs => $1::double precision * 3600))
  `,
  risk_hold_uncleared: `
    SELECT id AS order_id, risk_hold_at AS since_at
    FROM orders
    WHERE status = 'open'
      AND risk_status = 'hold'
      AND risk_hold_at < now() - interval '24 hours'
      AND ($1::double precision IS NULL OR risk_hold_at < now() - make_interval(secs => $1::double precision * 3600))
  `,
};

const SEVERITY_BY_FINDING: Readonly<Record<string, Severity>> = Object.fromEntries(
  RULES.map((rule) => [rule.id, rule.severity]),
);

export async function sweepFinding(findingId: string, olderThanHours: number | null): Promise<OpenException[]> {
  const sql = SWEEP_QUERIES[findingId];
  if (!sql) throw new Error(`No sweep query registered for finding: ${findingId}`);

  const result = await pool.query<SweepRow>(sql, [olderThanHours]);
  const severity = SEVERITY_BY_FINDING[findingId];
  const assignedTeam = resolvingActionFor(findingId).assignedTeam;

  return result.rows.map((row) => ({
    orderId: row.order_id,
    findingId,
    severity,
    assignedTeam,
    sinceAt: new Date(row.since_at),
  }));
}

export async function sweepFindings(
  findingIds: readonly string[],
  olderThanHours: number | null,
): Promise<OpenException[]> {
  const results = await Promise.all(findingIds.map((id) => sweepFinding(id, olderThanHours)));
  return results.flat();
}
