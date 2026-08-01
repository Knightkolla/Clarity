import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { applyAction, performWrite } from '../../src/mcp/tools/applyAction.js';
import { previewAction } from '../../src/mcp/tools/previewAction.js';
import { computeDiff } from '../../src/domain/actions/computeDiff.js';
import { loadOrderContext } from '../../src/domain/context.js';
import { pool } from '../../src/infra/db.js';

async function clearReviewCases(orderId: number, findingId: string): Promise<void> {
  await pool.query('DELETE FROM review_cases WHERE order_id = $1 AND finding_id = $2', [orderId, findingId]);
}

function poisonAfter(client: PoolClient, throwOnCallNumber: number): void {
  const originalQuery = client.query.bind(client);
  let calls = 0;
  // @ts-expect-error -- test-only monkeypatch of a real pg client's query method
  client.query = (...queryArgs: Parameters<typeof originalQuery>) => {
    calls += 1;
    if (calls === throwOnCallNumber) {
      return Promise.reject(new Error('INJECTED_TEST_FAILURE'));
    }
    return originalQuery(...queryArgs);
  };
}

describe('apply_action', () => {
  it('rejects a stale preview when the order changes between preview and apply', async () => {
    await clearReviewCases(1080, 'risk_hold_uncleared');
    const before = await pool.query<{ risk_hold_at: string }>('SELECT risk_hold_at FROM orders WHERE id = 1080');
    const originalRiskHoldAt = before.rows[0].risk_hold_at;

    try {
      const preview = await previewAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
      });
      expect(preview.isError).toBe(false);
      if (preview.isError) return;

      // Mutate the order after preview but before apply — still a valid risk_hold_uncleared
      // finding (still well past the 24h tolerance), but its evidence timestamp now differs,
      // so the recomputed diff hashes differently.
      await pool.query("UPDATE orders SET risk_hold_at = risk_hold_at - interval '1 hour' WHERE id = 1080");

      const outcome = await applyAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
        action_token: preview.structured.action_token,
        idempotency_key: randomUUID(),
        actor: 'test-actor',
      });

      expect(outcome.isError).toBe(true);
      if (outcome.isError) {
        expect(outcome.structured.error).toBe('stale_preview');
        expect(outcome.structured.retryable).toBe(true);
      }

      const caseCount = await pool.query('SELECT count(*)::int AS n FROM review_cases WHERE order_id = 1080 AND finding_id = $1', [
        'risk_hold_uncleared',
      ]);
      expect(caseCount.rows[0].n).toBe(0);
    } finally {
      await pool.query('UPDATE orders SET risk_hold_at = $1 WHERE id = 1080', [originalRiskHoldAt]);
      await clearReviewCases(1080, 'risk_hold_uncleared');
    }
  });

  it('replays the same idempotency_key with the original result and writes nothing new', async () => {
    const idempotencyKey = randomUUID();
    const preview = await previewAction({
      order_id: 1043,
      finding_id: 'capture_not_reflected',
      action_id: 'a_attach_diagnosis',
    });
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const first = await applyAction({
      order_id: 1043,
      finding_id: 'capture_not_reflected',
      action_id: 'a_attach_diagnosis',
      action_token: preview.structured.action_token,
      idempotency_key: idempotencyKey,
      actor: 'test-actor',
    });
    expect(first.isError).toBe(false);
    if (first.isError) return;
    expect(first.structured.replayed).toBe(false);

    const second = await applyAction({
      order_id: 1043,
      finding_id: 'capture_not_reflected',
      action_id: 'a_attach_diagnosis',
      action_token: preview.structured.action_token,
      idempotency_key: idempotencyKey,
      actor: 'test-actor',
    });
    expect(second.isError).toBe(false);
    if (second.isError) return;
    expect(second.structured.replayed).toBe(true);
    expect(second.structured.audit_id).toBe(first.structured.audit_id);

    const rowCount = await pool.query('SELECT count(*)::int AS n FROM audit_log WHERE idempotency_key = $1', [idempotencyKey]);
    expect(rowCount.rows[0].n).toBe(1);
  });

  it('produces two separate audit rows for two different idempotency keys', async () => {
    const preview = await previewAction({
      order_id: 1051,
      finding_id: 'oversell_unallocatable',
      action_id: 'a_attach_diagnosis',
    });
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const keyA = randomUUID();
    const keyB = randomUUID();

    const resultA = await applyAction({
      order_id: 1051,
      finding_id: 'oversell_unallocatable',
      action_id: 'a_attach_diagnosis',
      action_token: preview.structured.action_token,
      idempotency_key: keyA,
      actor: 'test-actor',
    });
    const resultB = await applyAction({
      order_id: 1051,
      finding_id: 'oversell_unallocatable',
      action_id: 'a_attach_diagnosis',
      action_token: preview.structured.action_token,
      idempotency_key: keyB,
      actor: 'test-actor',
    });

    expect(resultA.isError).toBe(false);
    expect(resultB.isError).toBe(false);
    if (resultA.isError || resultB.isError) return;

    expect(resultA.structured.replayed).toBe(false);
    expect(resultB.structured.replayed).toBe(false);
    expect(resultA.structured.audit_id).not.toBe(resultB.structured.audit_id);
  });

  it('rolls back both the target write and the audit row on a forced failure, in either order', async () => {
    await clearReviewCases(1080, 'risk_hold_uncleared');

    const ctx = await loadOrderContext(1080);
    if (!ctx) throw new Error('expected order 1080 to exist');
    const diff = computeDiff(ctx, 'a_create_review_case', 'risk_hold_uncleared', new Date());
    if (!diff) throw new Error('expected an active risk_hold_uncleared finding on order 1080');

    // Scenario A: the target write (review_cases) succeeds, then the audit_log write is
    // forced to fail. Neither should survive the rollback.
    const keyA = randomUUID();
    const clientA = await pool.connect();
    try {
      await clientA.query('BEGIN');
      poisonAfter(clientA, 2); // 1st call = review_cases insert (succeeds), 2nd = audit_log (forced failure)
      await expect(performWrite(clientA, diff, { actor: 'test-actor', idempotency_key: keyA })).rejects.toThrow(
        'INJECTED_TEST_FAILURE',
      );
    } finally {
      await clientA.query('ROLLBACK');
      clientA.release();
    }

    const afterA = await pool.query('SELECT count(*)::int AS n FROM review_cases WHERE order_id = 1080 AND finding_id = $1', [
      'risk_hold_uncleared',
    ]);
    expect(afterA.rows[0].n).toBe(0);
    const auditAfterA = await pool.query('SELECT count(*)::int AS n FROM audit_log WHERE idempotency_key = $1', [keyA]);
    expect(auditAfterA.rows[0].n).toBe(0);

    // Scenario B (the reverse): the target write itself is forced to fail immediately.
    const keyB = randomUUID();
    const clientB = await pool.connect();
    try {
      await clientB.query('BEGIN');
      poisonAfter(clientB, 1); // 1st call = review_cases insert, forced to fail immediately
      await expect(performWrite(clientB, diff, { actor: 'test-actor', idempotency_key: keyB })).rejects.toThrow(
        'INJECTED_TEST_FAILURE',
      );
    } finally {
      await clientB.query('ROLLBACK');
      clientB.release();
    }

    const afterB = await pool.query('SELECT count(*)::int AS n FROM review_cases WHERE order_id = 1080 AND finding_id = $1', [
      'risk_hold_uncleared',
    ]);
    expect(afterB.rows[0].n).toBe(0);
    const auditAfterB = await pool.query('SELECT count(*)::int AS n FROM audit_log WHERE idempotency_key = $1', [keyB]);
    expect(auditAfterB.rows[0].n).toBe(0);
  });

  it('returns the existing case id for a duplicate open case instead of erroring hard', async () => {
    await clearReviewCases(1080, 'risk_hold_uncleared');

    try {
      const firstPreview = await previewAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
      });
      expect(firstPreview.isError).toBe(false);
      if (firstPreview.isError) return;

      const firstApply = await applyAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
        action_token: firstPreview.structured.action_token,
        idempotency_key: randomUUID(),
        actor: 'test-actor',
      });
      expect(firstApply.isError).toBe(false);
      if (firstApply.isError) return;
      const existingCaseId = firstApply.structured.review_case_id;
      expect(existingCaseId).toBeDefined();

      const secondPreview = await previewAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
      });
      expect(secondPreview.isError).toBe(false);
      if (secondPreview.isError) return;

      const secondApply = await applyAction({
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
        action_token: secondPreview.structured.action_token,
        idempotency_key: randomUUID(),
        actor: 'test-actor',
      });

      expect(secondApply.isError).toBe(true);
      if (secondApply.isError) {
        expect(secondApply.structured.error).toBe('duplicate_open_case');
        expect(secondApply.structured.review_case_id).toBe(existingCaseId);
      }

      const caseCount = await pool.query('SELECT count(*)::int AS n FROM review_cases WHERE order_id = 1080 AND finding_id = $1', [
        'risk_hold_uncleared',
      ]);
      expect(caseCount.rows[0].n).toBe(1);
    } finally {
      await clearReviewCases(1080, 'risk_hold_uncleared');
    }
  });
});
