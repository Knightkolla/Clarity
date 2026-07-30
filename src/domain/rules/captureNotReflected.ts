import type { Rule } from './types.js';

const TOLERANCE_MS = 30 * 60_000;

// I1: a succeeded capture implies the order is paid, within a 30 min settlement lag.
export const captureNotReflectedRule: Rule = {
  id: 'capture_not_reflected',
  severity: 'blocking',
  invariant: 'I1',
  evaluate(ctx, now) {
    const succeeded = ctx.payments.find((p) => p.captureStatus === 'succeeded' && p.captureAt !== null);
    if (!succeeded || succeeded.captureAt === null) return null;
    if (ctx.order.financialStatus === 'paid') return null;
    if (now.getTime() - succeeded.captureAt.getTime() < TOLERANCE_MS) return null;

    return {
      findingId: 'capture_not_reflected',
      invariant: 'I1',
      severity: 'blocking',
      title: 'Payment captured but order not marked paid',
      explanation:
        `Payment ${succeeded.intentId} succeeded at ${succeeded.captureAt.toISOString()}, more than ` +
        `30 minutes ago, but financial_status is still '${ctx.order.financialStatus}'.`,
      evidence: [
        {
          source: 'payments',
          field: 'capture_status',
          value: succeeded.captureStatus,
          at: succeeded.captureAt.toISOString(),
        },
        {
          source: 'orders',
          field: 'financial_status',
          value: ctx.order.financialStatus,
          at: ctx.order.updatedAt.toISOString(),
        },
      ],
    };
  },
};
