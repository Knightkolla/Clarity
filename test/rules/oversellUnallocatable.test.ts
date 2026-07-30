import { describe, expect, it } from 'vitest';
import { oversellUnallocatableRule } from '../../src/domain/rules/oversellUnallocatable.js';
import { HEALTHY_ORDER_IDS, loadContext } from './helpers.js';

describe('oversell_unallocatable (I2)', () => {
  it('fires on orders 1051 and 1052', async () => {
    for (const id of [1051, 1052]) {
      const ctx = await loadContext(id);
      const finding = oversellUnallocatableRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should trip oversell_unallocatable`).not.toBeNull();
      expect(finding?.findingId).toBe('oversell_unallocatable');
      expect(finding?.invariant).toBe('I2');
    }
  });

  it('stays silent across all 40 healthy orders', async () => {
    for (const id of HEALTHY_ORDER_IDS) {
      const ctx = await loadContext(id);
      const finding = oversellUnallocatableRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should not trip oversell_unallocatable`).toBeNull();
    }
  });
});
