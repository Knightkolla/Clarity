import type { Rule } from './types.js';

// I6: an open order has a valid address, no tolerance. Fires on the literal 'rejected'
// status only — 'unverified' is a normal pre-verification state, not a violation, even
// though it also isn't 'valid'.
export const addressRejectedRule: Rule = {
  id: 'address_rejected',
  severity: 'blocking',
  invariant: 'I6',
  evaluate(ctx) {
    if (ctx.order.addressStatus !== 'rejected') return null;

    return {
      findingId: 'address_rejected',
      invariant: 'I6',
      severity: 'blocking',
      title: 'Delivery address rejected',
      explanation: ctx.order.addressRejectReason
        ? `Address validation rejected this order's address: ${ctx.order.addressRejectReason}.`
        : "Address validation rejected this order's address.",
      evidence: [
        {
          source: 'orders',
          field: 'address_status',
          value: ctx.order.addressStatus,
          at: ctx.order.updatedAt.toISOString(),
        },
        {
          source: 'orders',
          field: 'address_reject_reason',
          value: ctx.order.addressRejectReason,
          at: null,
        },
      ],
    };
  },
};
