import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyAction } from '../../src/mcp/tools/applyAction.js';
import { previewAction } from '../../src/mcp/tools/previewAction.js';
import { pool } from '../../src/infra/db.js';

// AI_WORKLOG.md risk #2: the idempotency guard is check-then-act (SELECT, then INSERT) ahead
// of the UNIQUE constraint on audit_log.idempotency_key, which is the real backstop for two
// concurrent first-time calls racing on the same key. That race was never independently
// load-tested. This test drives it directly: two apply_action calls sharing one
// idempotency_key, fired via Promise.all so both reach the database before either commits, not
// one after the other.
//
// Action choice matters here: a_create_review_case also collides on a second, unrelated unique
// index (one open review case per order+finding), which would mask whether the idempotency-key
// race itself is what's being caught. a_attach_diagnosis writes only to audit_log, so the only
// constraint in play is the one this test is actually about.
//
// Run repeatedly (not once) since a race that resolves cleanly on one run can still be a race —
// the assertion is the invariant (exactly one row, exactly one replay), not that it merely
// passed once.
const ITERATIONS = 25;

describe('apply_action idempotency under real concurrency', () => {
  it(
    `resolves ${ITERATIONS} concurrent same-key apply_action pairs to exactly one row and exactly one replay each time`,
    async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        const preview = await previewAction({
          order_id: 1044,
          finding_id: 'capture_not_reflected',
          action_id: 'a_attach_diagnosis',
        });
        expect(preview.isError).toBe(false);
        if (preview.isError) throw new Error(`iteration ${i}: preview_action failed unexpectedly`);

        const idempotencyKey = randomUUID();
        const callArgs = {
          order_id: 1044,
          finding_id: 'capture_not_reflected',
          action_id: 'a_attach_diagnosis',
          action_token: preview.structured.action_token,
          idempotency_key: idempotencyKey,
          actor: 'concurrency-test',
        };

        const [resultA, resultB] = await Promise.all([applyAction(callArgs), applyAction(callArgs)]);

        expect(resultA.isError, `iteration ${i}: call A errored: ${JSON.stringify(resultA)}`).toBe(false);
        expect(resultB.isError, `iteration ${i}: call B errored: ${JSON.stringify(resultB)}`).toBe(false);
        if (resultA.isError || resultB.isError) continue;

        const replayFlags = [resultA.structured.replayed, resultB.structured.replayed].sort();
        expect(replayFlags, `iteration ${i}: expected exactly one replay`).toEqual([false, true]);
        expect(resultA.structured.audit_id, `iteration ${i}: audit_id must match`).toBe(resultB.structured.audit_id);

        const rowCount = await pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM audit_log WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        expect(rowCount.rows[0].n, `iteration ${i}: expected exactly one audit_log row`).toBe(1);
      }
    },
    60_000,
  );
});
