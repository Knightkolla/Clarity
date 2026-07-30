import type { Rule } from './types.js';

const TOLERANCE_MS = 24 * 3600_000;

// I7: a risk hold is resolved, within a 24h tolerance.
export const riskHoldUnclearedRule: Rule = {
  id: 'risk_hold_uncleared',
  severity: 'blocking',
  invariant: 'I7',
  evaluate(ctx, now) {
    if (ctx.order.riskStatus !== 'hold' || ctx.order.riskHoldAt === null) return null;
    if (now.getTime() - ctx.order.riskHoldAt.getTime() < TOLERANCE_MS) return null;

    return {
      findingId: 'risk_hold_uncleared',
      invariant: 'I7',
      severity: 'blocking',
      title: 'Risk hold not cleared',
      explanation: `Risk hold placed at ${ctx.order.riskHoldAt.toISOString()} has not been cleared, more than 24 hours ago.`,
      evidence: [
        {
          source: 'orders',
          field: 'risk_status',
          value: ctx.order.riskStatus,
          at: ctx.order.riskHoldAt.toISOString(),
        },
      ],
    };
  },
};
