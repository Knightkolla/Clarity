import type { OrderContext } from '../context.js';
import { evaluateRules } from '../rules/index.js';
import type { Diff } from './diff.js';

// a_attach_diagnosis writes the diagnosis to the order "as an internal note" (DATA_MODEL
// section 6), but orders is read-only to this system with no note column (CLAUDE.md). The
// note is realized as a single audit_log row recording exactly the one finding named by
// findingId — matching a_create_review_case's per-finding scope, since both executable
// actions now share the same {order_id, finding_id, action_id} contract. Returns null if
// that finding isn't currently active on this order.
//
// Deliberately excludes `now` from the returned Diff itself (no "checked_at" stamp anywhere
// in it) — `now` is only used to evaluate whether the finding still fires. The diff must
// reproduce identically whether computed at preview time or moments later at apply time, and
// a wall-clock timestamp baked into the hashed content would make every apply look stale.
export function computeAttachDiagnosisDiff(ctx: OrderContext, findingId: string, now: Date): Diff | null {
  const findings = ctx.order.status === 'open' ? evaluateRules(ctx, now) : [];
  const finding = findings.find((f) => f.findingId === findingId);
  if (!finding) return null;

  return {
    action_id: 'a_attach_diagnosis',
    order_id: ctx.order.id,
    summary: `Attach a diagnosis note for ${finding.findingId}.`,
    changes: [
      {
        table: 'audit_log',
        operation: 'insert',
        before: null,
        after: {
          order_id: ctx.order.id,
          action: 'attach_diagnosis',
          note: {
            finding_id: finding.findingId,
            invariant: finding.invariant,
            severity: finding.severity,
            evidence: finding.evidence,
          },
        },
      },
    ],
  };
}
