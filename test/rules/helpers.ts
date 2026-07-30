import { expect } from 'vitest';
import { loadOrderContext, type OrderContext } from '../../src/domain/context.js';

export const HEALTHY_ORDER_IDS = Array.from({ length: 40 }, (_, i) => 1000 + i);

export async function loadContext(id: number): Promise<OrderContext> {
  const ctx = await loadOrderContext(id);
  expect(ctx, `expected order ${id} to exist in the seed`).not.toBeNull();
  return ctx as OrderContext;
}
