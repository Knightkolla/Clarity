import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyAction } from '../../src/mcp/tools/applyAction.js';
import { getAuditTrail } from '../../src/mcp/tools/getAuditTrail.js';
import { previewAction } from '../../src/mcp/tools/previewAction.js';

describe('get_audit_trail', () => {
  it('returns order_not_found for a nonexistent order', async () => {
    const outcome = await getAuditTrail({ order_id: 999_999 });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) expect(outcome.structured.error).toBe('order_not_found');
  });

  it('shows an audit entry after a real apply_action call, and none before an unrelated one', async () => {
    const idempotencyKey = randomUUID();
    const preview = await previewAction({
      order_id: 1052,
      finding_id: 'oversell_unallocatable',
      action_id: 'a_attach_diagnosis',
    });
    expect(preview.isError).toBe(false);
    if (preview.isError) return;

    const before = await getAuditTrail({ order_id: 1052 });
    expect(before.isError).toBe(false);
    if (before.isError) return;
    const countBefore = before.structured.total_audit_entries;

    const applied = await applyAction({
      order_id: 1052,
      finding_id: 'oversell_unallocatable',
      action_id: 'a_attach_diagnosis',
      action_token: preview.structured.action_token,
      idempotency_key: idempotencyKey,
      actor: 'test-actor',
    });
    expect(applied.isError).toBe(false);
    if (applied.isError) return;

    const after = await getAuditTrail({ order_id: 1052 });
    expect(after.isError).toBe(false);
    if (after.isError) return;
    expect(after.structured.total_audit_entries).toBe(countBefore + 1);
    expect(after.structured.audit_entries[0].idempotency_key).toBe(idempotencyKey);
    expect(after.structured.audit_entries[0].action).toBe('a_attach_diagnosis');
  });
});
