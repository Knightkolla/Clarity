import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadOrderContext } from '../../domain/context.js';
import { pool } from '../../infra/db.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const inputShape = {
  order_id: z.coerce.number().int().positive(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
};

const outputShape = {
  order_id: z.number(),
  audit_entries: z.array(
    z.object({
      id: z.number(),
      actor: z.string(),
      action: z.string(),
      before: z.record(z.string(), z.unknown()).nullable(),
      after: z.record(z.string(), z.unknown()).nullable(),
      reversible: z.boolean(),
      idempotency_key: z.string(),
      created_at: z.string(),
    }),
  ),
  total_audit_entries: z.number(),
  review_cases: z.array(
    z.object({
      id: z.number(),
      finding_id: z.string(),
      action_id: z.string(),
      action_class: z.string(),
      assigned_team: z.string(),
      reason: z.string(),
      status: z.string(),
      requested_by: z.string(),
      created_at: z.string(),
      resolved_at: z.string().nullable(),
      resolved_by: z.string().nullable(),
    }),
  ),
  next_step: z.string(),
};

interface AuditRow {
  id: number;
  actor: string;
  action: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  reversible: boolean;
  idempotency_key: string;
  created_at: Date;
}

interface ReviewCaseRow {
  id: number;
  finding_id: string;
  action_id: string;
  action_class: string;
  assigned_team: string;
  reason: string;
  status: string;
  requested_by: string;
  created_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
}

interface GetAuditTrailSuccess {
  order_id: number;
  audit_entries: Array<{
    id: number;
    actor: string;
    action: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    reversible: boolean;
    idempotency_key: string;
    created_at: string;
  }>;
  total_audit_entries: number;
  review_cases: Array<{
    id: number;
    finding_id: string;
    action_id: string;
    action_class: string;
    assigned_team: string;
    reason: string;
    status: string;
    requested_by: string;
    created_at: string;
    resolved_at: string | null;
    resolved_by: string | null;
  }>;
  next_step: string;
}

// Core logic, exported separately from MCP wiring for direct testability.
export async function getAuditTrail(args: {
  order_id: number;
  limit?: number;
}): Promise<ToolOutcome<GetAuditTrailSuccess>> {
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

  const limit = args.limit ?? DEFAULT_LIMIT;

  const [totalResult, auditResult, reviewCaseResult] = await Promise.all([
    pool.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log WHERE order_id = $1', [args.order_id]),
    pool.query<AuditRow>(
      `SELECT id, actor, action, before_json, after_json, reversible, idempotency_key, created_at
       FROM audit_log WHERE order_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [args.order_id, limit],
    ),
    pool.query<ReviewCaseRow>(
      `SELECT id, finding_id, action_id, action_class, assigned_team, reason, status, requested_by,
              created_at, resolved_at, resolved_by
       FROM review_cases WHERE order_id = $1 ORDER BY created_at DESC, id DESC`,
      [args.order_id],
    ),
  ]);

  const auditEntries = auditResult.rows.map((row) => ({
    id: row.id,
    actor: row.actor,
    action: row.action,
    before: row.before_json,
    after: row.after_json,
    reversible: row.reversible,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at.toISOString(),
  }));

  const reviewCases = reviewCaseResult.rows.map((row) => ({
    id: row.id,
    finding_id: row.finding_id,
    action_id: row.action_id,
    action_class: row.action_class,
    assigned_team: row.assigned_team,
    reason: row.reason,
    status: row.status,
    requested_by: row.requested_by,
    created_at: row.created_at.toISOString(),
    resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
    resolved_by: row.resolved_by,
  }));

  return {
    isError: false,
    structured: {
      order_id: args.order_id,
      audit_entries: auditEntries,
      total_audit_entries: totalResult.rows[0].n,
      review_cases: reviewCases,
      next_step:
        auditEntries.length > 0 || reviewCases.length > 0
          ? 'This is history, not a pending action — call diagnose_order for the current state before deciding anything new.'
          : 'No writes have been made against this order yet.',
    },
  };
}

export function registerGetAuditTrail(server: McpServer): void {
  server.registerTool(
    'get_audit_trail',
    {
      title: 'Get audit trail',
      description:
        "Look up what's already been written for one order — every past apply_action call and " +
        `every review case ever opened for it, most recent first (bounded, default ${DEFAULT_LIMIT}, ` +
        `max ${MAX_LIMIT}, with the total count reported separately from what was returned). This ` +
        "is history, not current state — call diagnose_order for that, not this. Do not use it " +
        "to decide whether an action is still valid, either; a stale review here won't catch a " +
        "change since the last write the way preview_action's own token check does.",
      inputSchema: inputShape,
      outputSchema: outputShape,
      annotations: { readOnlyHint: true, title: 'Get audit trail' },
    },
    async (args) => safeToolCall('get_audit_trail', () => getAuditTrail(args)),
  );
}
