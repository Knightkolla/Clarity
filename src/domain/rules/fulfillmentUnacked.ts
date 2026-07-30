import type { Rule } from './types.js';

const TOLERANCE_MS = 4 * 3600_000;

// I5: a fulfillment request is acknowledged, within a 4h tolerance. Treated as a softer
// signal than the other four — an unacked request can still resolve on its own — so this is
// the one rule marked 'warning' rather than 'blocking'.
export const fulfillmentUnackedRule: Rule = {
  id: 'fulfillment_unacked',
  severity: 'warning',
  invariant: 'I5',
  evaluate(ctx, now) {
    const unacked = ctx.fulfillments.find((f) => f.ackedAt === null);
    if (!unacked) return null;
    if (now.getTime() - unacked.requestedAt.getTime() < TOLERANCE_MS) return null;

    return {
      findingId: 'fulfillment_unacked',
      invariant: 'I5',
      severity: 'warning',
      title: 'Fulfillment request not acknowledged',
      explanation:
        `Fulfillment requested from ${unacked.warehouse} at ${unacked.requestedAt.toISOString()} ` +
        `has not been acknowledged, more than 4 hours ago.`,
      evidence: [
        {
          source: 'fulfillments',
          field: 'requested_at',
          value: unacked.requestedAt.toISOString(),
          at: unacked.requestedAt.toISOString(),
        },
        { source: 'fulfillments', field: 'acked_at', value: null, at: null },
      ],
    };
  },
};
