import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolvingActionFor } from '../../domain/actions/classes.js';
import { loadOrderContext } from '../../domain/context.js';
import { sweepFinding } from '../../domain/exceptionSweep.js';
import { evaluateRules } from '../../domain/rules/index.js';
import type { Finding } from '../../domain/rules/index.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const RELATED_ORDERS_CAP = 5;

const inputShape = {
  order_id: z.coerce.number().int().positive(),
};

const resolvingActionOutputShape = z.object({
  id: z.string(),
  class: z.string(),
  executable: z.boolean(),
  assigned_team: z.string().optional(),
});

const outputShape = {
  order_id: z.number(),
  order_status: z.string(),
  checked_at: z.string(),
  findings: z.array(
    z.object({
      finding_id: z.string(),
      invariant: z.string(),
      severity: z.enum(['blocking', 'warning']),
      title: z.string(),
      explanation: z.string(),
      evidence: z.array(
        z.object({
          source: z.string(),
          field: z.string(),
          value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
          at: z.string().nullable(),
        }),
      ),
      resolving_action: resolvingActionOutputShape,
    }),
  ),
  related_orders_with_same_finding: z.array(z.object({ finding_id: z.string(), order_ids: z.array(z.number()) })),
  next_step: z.string(),
};

interface WireFinding {
  finding_id: string;
  invariant: string;
  severity: Finding['severity'];
  title: string;
  explanation: string;
  evidence: Finding['evidence'];
  resolving_action: {
    id: string;
    class: string;
    executable: boolean;
    assigned_team?: string;
  };
}

interface DiagnoseOrderSuccess {
  order_id: number;
  order_status: string;
  checked_at: string;
  findings: WireFinding[];
  related_orders_with_same_finding: Array<{ finding_id: string; order_ids: number[] }>;
  next_step: string;
}

function buildNextStep(orderStatus: string, findings: WireFinding[]): string {
  if (orderStatus !== 'open') {
    return `This order is '${orderStatus}'; only open orders are diagnosed against these invariants.`;
  }
  if (findings.length === 0) {
    return 'No findings. This order is healthy relative to the five monitored invariants.';
  }

  // Wording rule: "can be fixed from here" only when a resolving action is actually
  // executable — never implied for a restricted one, however well evidenced the finding.
  const executable = findings.filter((f) => f.resolving_action.executable);
  if (executable.length > 0) {
    return 'This order can be fixed from here. Call preview_action, then apply_action, to resolve it.';
  }

  const teams = Array.from(
    new Set(findings.map((f) => f.resolving_action.assigned_team).filter((team): team is string => Boolean(team))),
  );
  return (
    `None of these findings can be fixed from here. Call preview_action with a_create_review_case ` +
    `to escalate to: ${teams.join(', ')}.`
  );
}

// Core logic, exported separately from MCP wiring for direct testability.
export async function diagnoseOrder(args: { order_id: number }): Promise<ToolOutcome<DiagnoseOrderSuccess>> {
  const ctx = await loadOrderContext(args.order_id);
  if (!ctx) {
    return {
      isError: true,
      structured: {
        error: 'order_not_found',
        message: `No order matches id ${args.order_id}. Call find_order to locate the right one.`,
        retryable: false,
      },
    };
  }

  const checkedAt = new Date();
  const findings = ctx.order.status === 'open' ? evaluateRules(ctx, checkedAt) : [];

  const findingsOut: WireFinding[] = findings.map((finding) => {
    const action = resolvingActionFor(finding.findingId);
    return {
      finding_id: finding.findingId,
      invariant: finding.invariant,
      severity: finding.severity,
      title: finding.title,
      explanation: finding.explanation,
      evidence: finding.evidence,
      resolving_action: {
        id: action.id,
        class: action.class,
        executable: action.executable,
        assigned_team: action.assignedTeam,
      },
    };
  });

  const relatedOrdersWithSameFinding = (
    await Promise.all(
      findings.map(async (finding) => {
        const siblings = await sweepFinding(finding.findingId, null);
        const orderIds = siblings
          .map((sibling) => sibling.orderId)
          .filter((id) => id !== ctx.order.id)
          .slice(0, RELATED_ORDERS_CAP);
        return orderIds.length > 0 ? { finding_id: finding.findingId, order_ids: orderIds } : null;
      }),
    )
  ).filter((entry): entry is { finding_id: string; order_ids: number[] } => entry !== null);

  return {
    isError: false,
    structured: {
      order_id: ctx.order.id,
      order_status: ctx.order.status,
      checked_at: checkedAt.toISOString(),
      findings: findingsOut,
      related_orders_with_same_finding: relatedOrdersWithSameFinding,
      next_step: buildNextStep(ctx.order.status, findingsOut),
    },
  };
}

export function registerDiagnoseOrder(server: McpServer): void {
  server.registerTool(
    'diagnose_order',
    {
      title: 'Diagnose a stalled order',
      description:
        'Call this to get the evidence-backed reason one specific order is stuck — five ' +
        'deterministic invariant checks, each returned finding naming whether it can be fixed ' +
        'here or which team it escalates to, never a guess. Do not use this to search across many ' +
        'orders for problems (use list_open_exceptions) or to locate an order id from a customer ' +
        'email or phone (use find_order) — this tool needs an order_id already in hand.',
      inputSchema: inputShape,
      outputSchema: outputShape,
      annotations: { readOnlyHint: true, title: 'Diagnose a stalled order' },
    },
    async (args) => safeToolCall('diagnose_order', () => diagnoseOrder(args)),
  );
}
