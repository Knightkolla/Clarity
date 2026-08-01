import type { OrderContext } from '../context.js';
import { computeAttachDiagnosisDiff } from './attachDiagnosis.js';
import { computeCreateReviewCaseDiff } from './createReviewCase.js';
import type { Diff } from './diff.js';

// Dispatches to the pure diff computation for whichever executable action was requested,
// scoped to one specific finding. Returns null if that finding isn't currently active on the
// order (caller maps this to no_finding_for_action). An unrecognized actionId is a caller
// error, not a state to handle gracefully — this is only ever called after the authority
// gate has confirmed the action is executable.
export function computeDiff(ctx: OrderContext, actionId: string, findingId: string, now: Date): Diff | null {
  switch (actionId) {
    case 'a_create_review_case':
      return computeCreateReviewCaseDiff(ctx, findingId, now);
    case 'a_attach_diagnosis':
      return computeAttachDiagnosisDiff(ctx, findingId, now);
    default:
      throw new Error(`computeDiff has no implementation for executable action: ${actionId}`);
  }
}
