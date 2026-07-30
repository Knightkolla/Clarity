import { describe, expect, it } from 'vitest';
import { riskHoldUnclearedRule } from '../../src/domain/rules/riskHoldUncleared.js';
import { HEALTHY_ORDER_IDS, loadContext } from './helpers.js';

describe('risk_hold_uncleared (I7)', () => {
  it('fires on orders 1080 and 1081', async () => {
    for (const id of [1080, 1081]) {
      const ctx = await loadContext(id);
      const finding = riskHoldUnclearedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should trip risk_hold_uncleared`).not.toBeNull();
      expect(finding?.findingId).toBe('risk_hold_uncleared');
      expect(finding?.invariant).toBe('I7');
    }
  });

  it('stays silent across all 40 healthy orders', async () => {
    for (const id of HEALTHY_ORDER_IDS) {
      const ctx = await loadContext(id);
      const finding = riskHoldUnclearedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should not trip risk_hold_uncleared`).toBeNull();
    }
  });
});
