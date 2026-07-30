import type { Evidence, Rule } from './types.js';

// I2: allocated_qty = qty on every line of a paid order, no tolerance. Still computes
// feasibility — whether another warehouse could cover the shortfall — since the review case
// must tell the inventory team whether reallocation is even possible (BUILD_SPEC section 5).
export const oversellUnallocatableRule: Rule = {
  id: 'oversell_unallocatable',
  severity: 'blocking',
  invariant: 'I2',
  evaluate(ctx) {
    if (ctx.order.financialStatus !== 'paid') return null;

    const shortLines = ctx.lines.filter((line) => line.allocatedQty !== line.qty);
    if (shortLines.length === 0) return null;

    const evidence: Evidence[] = [];
    for (const line of shortLines) {
      const shortfall = line.qty - line.allocatedQty;
      evidence.push({
        source: 'order_lines',
        field: 'allocated_qty',
        value: `${line.sku}@${line.warehouse}: ${line.allocatedQty}/${line.qty}`,
        at: null,
      });

      const feasibleElsewhere = line.inventory.some(
        (inv) => inv.warehouse !== line.warehouse && inv.onHand - inv.reserved >= shortfall,
      );
      evidence.push({
        source: 'inventory',
        field: 'feasible_elsewhere',
        value: feasibleElsewhere,
        at: null,
      });
    }

    return {
      findingId: 'oversell_unallocatable',
      invariant: 'I2',
      severity: 'blocking',
      title: 'Paid order has an unallocatable line',
      explanation: `${shortLines.length} line(s) on this paid order have allocated_qty different from qty.`,
      evidence,
    };
  },
};
