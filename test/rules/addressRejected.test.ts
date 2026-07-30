import { describe, expect, it } from 'vitest';
import { addressRejectedRule } from '../../src/domain/rules/addressRejected.js';
import { HEALTHY_ORDER_IDS, loadContext } from './helpers.js';

describe('address_rejected (I6)', () => {
  it('fires on orders 1072 and 1073', async () => {
    for (const id of [1072, 1073]) {
      const ctx = await loadContext(id);
      const finding = addressRejectedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should trip address_rejected`).not.toBeNull();
      expect(finding?.findingId).toBe('address_rejected');
      expect(finding?.invariant).toBe('I6');
    }
  });

  it('stays silent across all 40 healthy orders, including the unverified-address one', async () => {
    for (const id of HEALTHY_ORDER_IDS) {
      const ctx = await loadContext(id);
      const finding = addressRejectedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should not trip address_rejected`).toBeNull();
    }
  });
});
