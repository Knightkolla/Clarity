import { describe, expect, it } from 'vitest';
import { applyAction } from '../../src/mcp/tools/applyAction.js';
import { previewAction } from '../../src/mcp/tools/previewAction.js';
import { env } from '../../src/infra/env.js';
import { signActionToken } from '../../src/infra/token.js';
import { pool } from '../../src/infra/db.js';

const NONEXISTENT_ORDER_ID = 999_999;

// Systematically exercises every error code in BUILD_SPEC section 9's table, proving each is
// actually reachable end-to-end through the tool that produces it — not just plausible from
// reading the code. stale_preview and duplicate_open_case are exercised in
// test/actions/applyAction.test.ts already; not duplicated here.
describe('error contract: every section 9 code is reachable', () => {
  it('order_not_found via preview_action', async () => {
    const outcome = await previewAction({
      order_id: NONEXISTENT_ORDER_ID,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_create_review_case',
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('order_not_found');
      expect(outcome.structured.retryable).toBe(false);
    }
  });

  it('order_not_found via apply_action', async () => {
    // A validly-signed token for an order that doesn't exist — token verification passes,
    // and the order lookup that follows is what must produce this code, not a crash.
    const token = signActionToken(
      { orderId: NONEXISTENT_ORDER_ID, actionId: 'a_create_review_case', diffHash: 'irrelevant' },
      env.MCP_TOKEN_SECRET,
      new Date(),
    );
    const outcome = await applyAction({
      order_id: NONEXISTENT_ORDER_ID,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_create_review_case',
      action_token: token,
      idempotency_key: 'error-contract-order-not-found',
      actor: 'test-actor',
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) expect(outcome.structured.error).toBe('order_not_found');
  });

  it('no_finding_for_action via preview_action', async () => {
    // Order 1000 is a healthy seeded order with no active findings at all.
    const outcome = await previewAction({
      order_id: 1000,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_create_review_case',
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('no_finding_for_action');
      expect(outcome.structured.retryable).toBe(false);
    }
  });

  it('no_finding_for_action via apply_action, when the finding resolves between preview and apply', async () => {
    const before = await pool.query<{ risk_status: string; risk_hold_at: string }>(
      'SELECT risk_status, risk_hold_at FROM orders WHERE id = 1081',
    );
    const original = before.rows[0];

    try {
      const preview = await previewAction({
        order_id: 1081,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
      });
      expect(preview.isError).toBe(false);
      if (preview.isError) return;

      // The underlying problem gets resolved before apply runs — risk_status flips away
      // from 'hold', so the finding no longer fires at all (distinct from stale_preview,
      // which is about the finding still firing but with different evidence).
      await pool.query("UPDATE orders SET risk_status = 'cleared' WHERE id = 1081");

      const outcome = await applyAction({
        order_id: 1081,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
        action_token: preview.structured.action_token,
        idempotency_key: 'error-contract-no-finding',
        actor: 'test-actor',
      });

      expect(outcome.isError).toBe(true);
      if (outcome.isError) expect(outcome.structured.error).toBe('no_finding_for_action');
    } finally {
      await pool.query('UPDATE orders SET risk_status = $1, risk_hold_at = $2 WHERE id = 1081', [
        original.risk_status,
        original.risk_hold_at,
      ]);
    }
  });

  it('action_not_executable via apply_action (not a crash), for a restricted action_id', async () => {
    // preview_action never issues a token for a restricted action, so this simulates a token
    // obtained some other way (BUILD_SPEC M3) — a manually-signed one. Before this phase's
    // fix, computeDiff() didn't support restricted action ids and threw before the authority
    // gate ever ran; this proves the class-check now runs first and returns cleanly instead.
    const token = signActionToken(
      { orderId: 1080, actionId: 'a_clear_or_cancel_hold', diffHash: 'irrelevant' },
      env.MCP_TOKEN_SECRET,
      new Date(),
    );
    const outcome = await applyAction({
      order_id: 1080,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_clear_or_cancel_hold',
      action_token: token,
      idempotency_key: 'error-contract-action-not-executable',
      actor: 'test-actor',
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('action_not_executable');
      expect(outcome.structured.retryable).toBe(false);
    }
  });

  it('invalid_token via apply_action, for a tampered signature', async () => {
    const preview = await previewAction({
      order_id: 1043,
      finding_id: 'capture_not_reflected',
      action_id: 'a_attach_diagnosis',
    });
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const [payloadB64, signature] = preview.structured.action_token.split('.');
    const flipped = signature[0] === 'A' ? 'B' : 'A';
    const tampered = `${payloadB64}.${flipped}${signature.slice(1)}`;

    const outcome = await applyAction({
      order_id: 1043,
      finding_id: 'capture_not_reflected',
      action_id: 'a_attach_diagnosis',
      action_token: tampered,
      idempotency_key: 'error-contract-invalid-token',
      actor: 'test-actor',
    });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('invalid_token');
      expect(outcome.structured.retryable).toBe(false);
    }
  });

  it('expired_token via apply_action, using an injectable clock', async () => {
    // Anchored to real "now", not a fixed past date — the seed's own timestamps are relative
    // to whenever it last ran, so a hardcoded past t0 could predate the evidence this finding
    // depends on and make it not fire at all. Only the *offset* between t0 and t0+11min needs
    // to be deterministic, not the absolute value of t0 itself.
    const t0 = new Date();
    const preview = await previewAction(
      { order_id: 1043, finding_id: 'capture_not_reflected', action_id: 'a_attach_diagnosis' },
      { now: t0 },
    );
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const elevenMinutesLater = new Date(t0.getTime() + 11 * 60_000);
    const outcome = await applyAction(
      {
        order_id: 1043,
        finding_id: 'capture_not_reflected',
        action_id: 'a_attach_diagnosis',
        action_token: preview.structured.action_token,
        idempotency_key: 'error-contract-expired-token',
        actor: 'test-actor',
      },
      { now: elevenMinutesLater },
    );
    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('expired_token');
      expect(outcome.structured.retryable).toBe(true);
    }
  });

  it('policy_blocked via preview_action and apply_action, using an injectable threshold', async () => {
    const previewBlocked = await previewAction(
      { order_id: 1080, finding_id: 'risk_hold_uncleared', action_id: 'a_create_review_case' },
      { policyMaxOrderValuePaise: 0 },
    );
    expect(previewBlocked.isError).toBe(true);
    if (previewBlocked.isError) {
      expect(previewBlocked.structured.error).toBe('policy_blocked');
      expect(previewBlocked.structured.retryable).toBe(false);
    }

    // A real token from a normal-threshold preview, then applied under an artificially low
    // threshold — proving apply's own value gate, independent of preview's.
    const preview = await previewAction({
      order_id: 1080,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_create_review_case',
    });
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const applyBlocked = await applyAction(
      {
        order_id: 1080,
        finding_id: 'risk_hold_uncleared',
        action_id: 'a_create_review_case',
        action_token: preview.structured.action_token,
        idempotency_key: 'error-contract-policy-blocked',
        actor: 'test-actor',
      },
      { policyMaxOrderValuePaise: 0 },
    );
    expect(applyBlocked.isError).toBe(true);
    if (applyBlocked.isError) expect(applyBlocked.structured.error).toBe('policy_blocked');

    const caseCount = await pool.query('SELECT count(*)::int AS n FROM review_cases WHERE order_id = 1080 AND finding_id = $1', [
      'risk_hold_uncleared',
    ]);
    expect(caseCount.rows[0].n).toBe(0);
  });
});
