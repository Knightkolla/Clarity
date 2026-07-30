import { describe, expect, it } from 'vitest';
import { captureNotReflectedRule } from '../../src/domain/rules/captureNotReflected.js';
import { HEALTHY_ORDER_IDS, loadContext } from './helpers.js';

describe('capture_not_reflected (I1)', () => {
  it('fires on orders 1043 and 1044', async () => {
    for (const id of [1043, 1044]) {
      const ctx = await loadContext(id);
      const finding = captureNotReflectedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should trip capture_not_reflected`).not.toBeNull();
      expect(finding?.findingId).toBe('capture_not_reflected');
      expect(finding?.invariant).toBe('I1');
    }
  });

  it('stays silent across all 40 healthy orders', async () => {
    for (const id of HEALTHY_ORDER_IDS) {
      const ctx = await loadContext(id);
      const finding = captureNotReflectedRule.evaluate(ctx, new Date());
      expect(finding, `order ${id} should not trip capture_not_reflected`).toBeNull();
    }
  });
});
