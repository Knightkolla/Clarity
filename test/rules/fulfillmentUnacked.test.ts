import { describe, expect, it } from 'vitest';
import { fulfillmentUnackedRule } from '../../src/domain/rules/fulfillmentUnacked.js';
import { HEALTHY_ORDER_IDS, loadContext } from './helpers.js';

describe('fulfillment_unacked (I5)', () => {
  it('fires on orders 1060 and 1061', async () => {
    for (const id of [1060, 1061]) {
      const ctx = await loadContext(id);
      const finding = fulfillmentUnackedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should trip fulfillment_unacked`).not.toBeNull();
      expect(finding?.findingId).toBe('fulfillment_unacked');
      expect(finding?.invariant).toBe('I5');
    }
  });

  it('stays silent across all 40 healthy orders', async () => {
    for (const id of HEALTHY_ORDER_IDS) {
      const ctx = await loadContext(id);
      const finding = fulfillmentUnackedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should not trip fulfillment_unacked`).toBeNull();
    }
  });
});
