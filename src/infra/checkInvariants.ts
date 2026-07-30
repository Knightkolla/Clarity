import { pool } from './db.js';

// Phase 1 verification tool, not the domain rule engine (that's phase 2's
// src/domain/rules/, per BUILD_SPEC section 3). One set-based SQL predicate per invariant,
// matching the list_open_exceptions read strategy so this doubles as a preview of it.
// Deliberately duplicates the phase-2 predicates rather than importing them — there's
// nothing to import yet, and this script is disposable once phase 2's parity test exists.

interface ViolationRow {
  order_id: number;
}

const INVARIANT_QUERIES: Record<string, string> = {
  I1_capture_not_reflected: `
    SELECT DISTINCT o.id AS order_id
    FROM orders o
    JOIN payments p ON p.order_id = o.id
    WHERE o.status = 'open'
      AND p.capture_status = 'succeeded'
      AND p.capture_at < now() - interval '30 minutes'
      AND o.financial_status <> 'paid'
  `,
  I2_oversell_unallocatable: `
    SELECT DISTINCT o.id AS order_id
    FROM orders o
    JOIN order_lines ol ON ol.order_id = o.id
    WHERE o.status = 'open'
      AND o.financial_status = 'paid'
      AND ol.allocated_qty <> ol.qty
  `,
  I5_fulfillment_unacked: `
    SELECT DISTINCT o.id AS order_id
    FROM orders o
    JOIN fulfillments f ON f.order_id = o.id
    WHERE o.status = 'open'
      AND f.acked_at IS NULL
      AND f.requested_at < now() - interval '4 hours'
  `,
  I6_address_rejected: `
    SELECT id AS order_id
    FROM orders
    WHERE status = 'open'
      AND address_status = 'rejected'
  `,
  I7_risk_hold_uncleared: `
    SELECT id AS order_id
    FROM orders
    WHERE status = 'open'
      AND risk_status = 'hold'
      AND risk_hold_at < now() - interval '24 hours'
  `,
};

// The seed's intended failure class per fixed order id, for the self-check below. Not part
// of the reusable checker logic — just a record of what phase 1's seed was designed to prove.
const EXPECTED_DIRTY: Record<number, string> = {
  1043: 'I1_capture_not_reflected',
  1044: 'I1_capture_not_reflected',
  1051: 'I2_oversell_unallocatable',
  1052: 'I2_oversell_unallocatable',
  1060: 'I5_fulfillment_unacked',
  1061: 'I5_fulfillment_unacked',
  1072: 'I6_address_rejected',
  1073: 'I6_address_rejected',
  1080: 'I7_risk_hold_uncleared',
  1081: 'I7_risk_hold_uncleared',
};

async function check(): Promise<void> {
  const orderIds = (await pool.query<{ id: number }>('SELECT id FROM orders ORDER BY id')).rows.map(
    (r) => r.id,
  );

  const violations = new Map<number, string[]>();
  for (const id of orderIds) violations.set(id, []);

  for (const [invariant, sql] of Object.entries(INVARIANT_QUERIES)) {
    const result = await pool.query<ViolationRow>(sql);
    for (const row of result.rows) {
      violations.get(row.order_id)?.push(invariant);
    }
  }

  let clean = 0;
  let dirty = 0;
  let multiViolation = 0;
  let mismatches = 0;

  console.log('order_id | violations');
  console.log('---------|-----------');
  for (const id of orderIds) {
    const found = violations.get(id) ?? [];
    console.log(`${id} | ${found.length === 0 ? '(none)' : found.join(', ')}`);

    if (found.length === 0) {
      clean += 1;
      if (EXPECTED_DIRTY[id] !== undefined) {
        mismatches += 1;
        console.error(`  MISMATCH: expected ${id} to violate ${EXPECTED_DIRTY[id]}, found none`);
      }
    } else if (found.length === 1) {
      dirty += 1;
      const expected = EXPECTED_DIRTY[id];
      if (expected === undefined) {
        mismatches += 1;
        console.error(`  MISMATCH: ${id} was not expected to violate anything, found ${found[0]}`);
      } else if (expected !== found[0]) {
        mismatches += 1;
        console.error(`  MISMATCH: ${id} expected ${expected}, found ${found[0]}`);
      }
    } else {
      multiViolation += 1;
      console.error(`  MISMATCH: ${id} violates more than one invariant: ${found.join(', ')}`);
    }
  }

  console.log('');
  console.log(
    `${clean} clean, ${dirty} single-violation, ${multiViolation} multi-violation, ${orderIds.length} total.`,
  );

  const expectedClean = orderIds.length - Object.keys(EXPECTED_DIRTY).length;
  const ok = mismatches === 0 && multiViolation === 0 && clean === expectedClean && dirty === Object.keys(EXPECTED_DIRTY).length;

  if (!ok) {
    console.error('FAIL: seed does not match the intended 40 clean / 10 dirty split.');
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${clean} clean / ${dirty} dirty, each matching its intended failure class.`);
  }
}

await check();
await pool.end();
