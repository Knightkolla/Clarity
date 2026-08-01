import type { OrderContext } from '../context.js';
import { evaluateRules } from '../rules/index.js';
import { resolvingActionFor } from './classes.js';
import type { Diff } from './diff.js';

// One review_cases row for exactly the finding named by findingId — matching the DB's own
// (order_id, finding_id) uniqueness key, and matching how a finding already carries its own
// resolving action, team, and evidence individually. Returns null if that finding isn't
// currently active on this order (the caller maps this to no_finding_for_action).
export function computeCreateReviewCaseDiff(ctx: OrderContext, findingId: string, now: Date): Diff | null {
  const findings = ctx.order.status === 'open' ? evaluateRules(ctx, now) : [];
  const finding = findings.find((f) => f.findingId === findingId);
  if (!finding) return null;

  const resolvingAction = resolvingActionFor(finding.findingId);

  return {
    action_id: 'a_create_review_case',
    order_id: ctx.order.id,
    summary: `Create a review case for ${finding.findingId}, escalated to ${resolvingAction.assignedTeam ?? 'the assigned team'}.`,
    changes: [
      {
        table: 'review_cases',
        operation: 'insert',
        before: null,
        after: {
          order_id: ctx.order.id,
          finding_id: finding.findingId,
          action_id: resolvingAction.id,
          action_class: resolvingAction.class,
          assigned_team: resolvingAction.assignedTeam ?? null,
          reason: resolvingAction.summary,
          evidence_json: finding.evidence,
          status: 'open',
        },
      },
    ],
  };
}
