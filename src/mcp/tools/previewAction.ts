import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ACTION_DESCRIPTORS, ACTION_DESCRIPTORS_BY_ID } from '../../domain/actions/classes.js';
import { computeDiff } from '../../domain/actions/computeDiff.js';
import type { Diff } from '../../domain/actions/diff.js';
import { checkAuthority } from '../../domain/authority.js';
import { loadOrderContext } from '../../domain/context.js';
import { RULES } from '../../domain/rules/index.js';
import { env } from '../../infra/env.js';
import { hashDiff, signActionToken, TOKEN_TTL_MS } from '../../infra/token.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const KNOWN_ACTION_IDS = ACTION_DESCRIPTORS.map((descriptor) => descriptor.id) as [string, ...string[]];
const KNOWN_FINDING_IDS = RULES.map((rule) => rule.id) as [string, ...string[]];

const inputShape = {
  order_id: z.coerce.number().int().positive(),
  finding_id: z.enum(KNOWN_FINDING_IDS),
  action_id: z.enum(KNOWN_ACTION_IDS),
};

const diffOutputShape = z.object({
  action_id: z.string(),
  order_id: z.number(),
  summary: z.string(),
  changes: z.array(
    z.object({
      table: z.string(),
      operation: z.enum(['insert', 'update']),
      before: z.record(z.string(), z.unknown()).nullable(),
      after: z.record(z.string(), z.unknown()),
    }),
  ),
});

const outputShape = {
  diff: diffOutputShape,
  executable: z.boolean(),
  reversible: z.boolean(),
  expires_at: z.string(),
  action_token: z.string(),
  next_step: z.string(),
};

interface PreviewActionSuccess {
  diff: Diff;
  executable: true;
  reversible: boolean;
  expires_at: string;
  action_token: string;
  next_step: string;
}

// `now` and `policyMaxOrderValuePaise` default to the real clock/config; both are overridable
// so tests can exercise expiry- and threshold-dependent branches deterministically, without
// reaching into process.env or waiting on the real clock.
export interface PreviewActionOptions {
  now?: Date;
  policyMaxOrderValuePaise?: number;
}

// Core logic, exported separately from MCP wiring so it's directly callable from tests.
export async function previewAction(
  args: { order_id: number; finding_id: string; action_id: string },
  options: PreviewActionOptions = {},
): Promise<ToolOutcome<PreviewActionSuccess>> {
  const now = options.now ?? new Date();
  const policyMaxOrderValuePaise = options.policyMaxOrderValuePaise ?? env.POLICY_MAX_ORDER_VALUE_PAISE;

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

  const descriptor = ACTION_DESCRIPTORS_BY_ID.get(args.action_id);
  if (!descriptor) {
    // Unreachable given the tool's Zod enum, but keeps this function honest on its own.
    throw new Error(`Unknown action_id passed validation: ${args.action_id}`);
  }

  // Authority gate here too, not only at apply — a caller can request any of the 7 known
  // action ids, and the 5 restricted ones must be refused at preview just as apply will
  // refuse them later (BUILD_SPEC section 7: both tools run the identical gate).
  const decision = checkAuthority({
    actionClass: descriptor.class,
    orderTotalPaise: ctx.order.totalPaise,
    policyMaxOrderValuePaise,
  });

  if (!decision.authorized) {
    const message =
      decision.errorCode === 'action_not_executable'
        ? `${args.action_id} is never executable (class ${descriptor.class}). ` +
          (descriptor.assignedTeam
            ? `Escalate with a_create_review_case to: ${descriptor.assignedTeam}.`
            : 'Escalate with a_create_review_case instead.')
        : decision.reason;

    return {
      isError: true,
      structured: {
        error: decision.errorCode as string,
        message,
        retryable: false,
      },
    };
  }

  const diff = computeDiff(ctx, args.action_id, args.finding_id, now);
  if (!diff) {
    return {
      isError: true,
      structured: {
        error: 'no_finding_for_action',
        message: `Finding '${args.finding_id}' is not currently active on order ${args.order_id}. Call diagnose_order to see current findings.`,
        retryable: false,
      },
    };
  }

  const diffHash = hashDiff(diff);
  const actionToken = signActionToken({ orderId: ctx.order.id, actionId: args.action_id, diffHash }, env.MCP_TOKEN_SECRET, now);
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS);

  return {
    isError: false,
    structured: {
      diff,
      executable: true,
      reversible: true,
      expires_at: expiresAt.toISOString(),
      action_token: actionToken,
      next_step: 'Call apply_action with this action_token, a fresh idempotency_key, and an actor name to write this change.',
    },
  };
}

export function registerPreviewAction(server: McpServer): void {
  server.registerTool(
    'preview_action',
    {
      title: 'Preview an action',
      description:
        'Call this before any write, to see exactly what one specific finding\'s action would ' +
        'change and get the token apply_action requires — this tool itself writes nothing. Do not ' +
        'call it expecting a restricted resolving action to succeed (reconciling payment, ' +
        'reallocating stock, requeuing fulfillment, correcting an address, or clearing a fraud ' +
        'hold) — those are never executable here regardless of order value; only ' +
        'a_create_review_case and a_attach_diagnosis are, and only for the one finding_id you pass.',
      inputSchema: inputShape,
      outputSchema: outputShape,
      annotations: { readOnlyHint: true, title: 'Preview an action' },
    },
    async (args) => safeToolCall('preview_action', () => previewAction(args)),
  );
}
