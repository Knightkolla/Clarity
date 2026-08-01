import { describe, expect, it } from 'vitest';
import { previewAction } from '../../src/mcp/tools/previewAction.js';

describe('preview_action authority gate', () => {
  it('refuses a restricted action with action_not_executable, same as apply will later', async () => {
    // Order 1080 has a real, active risk_hold_uncleared finding (phase 1 seed); its resolving
    // action is a_clear_or_cancel_hold, a restricted POLICY_DECISION action.
    const outcome = await previewAction({
      order_id: 1080,
      finding_id: 'risk_hold_uncleared',
      action_id: 'a_clear_or_cancel_hold',
    });

    expect(outcome.isError).toBe(true);
    if (outcome.isError) {
      expect(outcome.structured.error).toBe('action_not_executable');
      expect(outcome.structured.retryable).toBe(false);
    }
  });
});
