import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ACTION_DESCRIPTORS, ACTION_DESCRIPTORS_BY_ID } from '../../domain/actions/classes.js';
import { computeDiff } from '../../domain/actions/computeDiff.js';
import type { Diff, DiffChange } from '../../domain/actions/diff.js';
import { checkAuthority } from '../../domain/authority.js';
import { loadOrderContext } from '../../domain/context.js';
import { RULES } from '../../domain/rules/index.js';
import { pool } from '../../infra/db.js';
import { env } from '../../infra/env.js';
import { hashDiff, verifyActionToken } from '../../infra/token.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const KNOWN_ACTION_IDS = ACTION_DESCRIPTORS.map((descriptor) => descriptor.id) as [string, ...string[]];
const KNOWN_FINDING_IDS = RULES.map((rule) => rule.id) as [string, ...string[]];

const AUDIT_IDEMPOTENCY_CONSTRAINT = 'audit_log_idempotency_key_key';
const REVIEW_CASE_OPEN_CONSTRAINT = 'review_cases_open_order_finding_idx';

const inputShape = {
  order_id: z.coerce.number().int().positive(),
  finding_id: z.enum(KNOWN_FINDING_IDS),
  action_id: z.enum(KNOWN_ACTION_IDS),
  action_token: z.string().min(1),
  idempotency_key: z.string().min(1),
  actor: z.string().min(1),
};

const outputShape = {
  applied: z.boolean(),
  replayed: z.boolean(),
  audit_id: z.number(),
  review_case_id: z.number().optional(),
  changes: z.array(
    z.object({
      table: z.string(),
      operation: z.enum(['insert', 'update']),
      before: z.record(z.string(), z.unknown()).nullable(),
      after: z.record(z.string(), z.unknown()),
    }),
  ),
};

export interface ApplyActionArgs {
  order_id: number;
  finding_id: string;
  action_id: string;
  action_token: string;
  idempotency_key: string;
  actor: string;
}

// `now` and `policyMaxOrderValuePaise` default to the real clock/config; both are overridable
// so tests can exercise expiry- and threshold-dependent branches deterministically.
export interface ApplyActionOptions {
  now?: Date;
  policyMaxOrderValuePaise?: number;
}

interface ApplyActionSuccess {
  applied: true;
  replayed: boolean;
  audit_id: number;
  review_case_id?: number;
  changes: DiffChange[];
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: string }).code === '23505' &&
    (err as { constraint?: string }).constraint === constraint
  );
}

// Performs the target write and the audit_log row inside a transaction the caller already
// began. Exported separately from applyAction() so a test can drive it directly against a
// real (or deliberately broken) client to prove atomicity, without going through token
// verification or the authority gate first.
export async function performWrite(
  client: PoolClient,
  diff: Diff,
  args: { actor: string; idempotency_key: string },
): Promise<ApplyActionSuccess> {
  const change = diff.changes[0];
  let reviewCaseId: number | undefined;
  let auditAfter: Record<string, unknown> = change.after;

  if (change.table === 'review_cases') {
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO review_cases
        (order_id, finding_id, action_id, action_class, assigned_team, reason, evidence_json, requested_by, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        change.after.order_id,
        change.after.finding_id,
        change.after.action_id,
        change.after.action_class,
        change.after.assigned_team,
        change.after.reason,
        JSON.stringify(change.after.evidence_json),
        args.actor,
        change.after.status,
        args.idempotency_key,
      ],
    );
    reviewCaseId = inserted.rows[0].id;
    auditAfter = { ...change.after, review_case_id: reviewCaseId };
  }

  const audited = await client.query<{ id: number }>(
    `INSERT INTO audit_log (order_id, actor, action, before_json, after_json, reversible, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      diff.order_id,
      args.actor,
      diff.action_id,
      change.before ? JSON.stringify(change.before) : null,
      JSON.stringify(auditAfter),
      true,
      args.idempotency_key,
    ],
  );

  return {
    applied: true,
    replayed: false,
    audit_id: audited.rows[0].id,
    review_case_id: reviewCaseId,
    changes: diff.changes,
  };
}

async function fetchReplayResponse(idempotencyKey: string): Promise<ToolOutcome<ApplyActionSuccess>> {
  const result = await pool.query<{
    id: number;
    action: string;
    before_json: Record<string, unknown> | null;
    after_json: Record<string, unknown> & { review_case_id?: number };
  }>('SELECT id, action, before_json, after_json FROM audit_log WHERE idempotency_key = $1', [idempotencyKey]);

  const row = result.rows[0];
  return {
    isError: false,
    structured: {
      applied: true,
      replayed: true,
      audit_id: row.id,
      review_case_id: row.after_json.review_case_id,
      changes: [
        {
          table: row.after_json.review_case_id !== undefined ? 'review_cases' : 'audit_log',
          operation: 'insert',
          before: row.before_json,
          after: row.after_json,
        },
      ],
    },
  };
}

async function fetchOpenReviewCaseId(orderId: number, findingId: string): Promise<number> {
  const result = await pool.query<{ id: number }>(
    "SELECT id FROM review_cases WHERE order_id = $1 AND finding_id = $2 AND status = 'open'",
    [orderId, findingId],
  );
  return result.rows[0].id;
}

// Core logic, exported separately from MCP wiring so it's directly callable from tests.
//
// Order of checks: verify token -> class-check the action (action_not_executable, before ever
// touching a diff) -> recompute diff and compare hash (no_finding_for_action / stale_preview)
// -> value-check the action again (policy_blocked) -> write. BUILD_SPEC section 7's own
// pseudocode puts "recompute diff, compare hash" before "authority gate again," but computeDiff
// only implements the two executable actions and throws for anything else — so the class
// portion of the gate has to run first, or a restricted action_id (which preview_action would
// never issue a token for, but a manually-signed or replayed-under-a-changed-policy token
// could still carry) would crash instead of cleanly returning action_not_executable. The value
// portion (policy_blocked) still runs where the spec places it, after the hash check, since by
// then the action is confirmed to be one computeDiff can handle.
export async function applyAction(
  args: ApplyActionArgs,
  options: ApplyActionOptions = {},
): Promise<ToolOutcome<ApplyActionSuccess>> {
  const now = options.now ?? new Date();
  const policyMaxOrderValuePaise = options.policyMaxOrderValuePaise ?? env.POLICY_MAX_ORDER_VALUE_PAISE;

  const verified = verifyActionToken(args.action_token, env.MCP_TOKEN_SECRET, now);
  if (!verified.valid) {
    if (verified.reason === 'expired') {
      return {
        isError: true,
        structured: {
          error: 'expired_token',
          message: 'The action token has expired. Call preview_action again.',
          retryable: true,
        },
      };
    }
    return {
      isError: true,
      structured: {
        error: 'invalid_token',
        message: 'The action token is invalid. Call preview_action again.',
        retryable: false,
      },
    };
  }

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

  // Class check first, and before computeDiff — see the function-level note above.
  if (!descriptor.executable) {
    return {
      isError: true,
      structured: {
        error: 'action_not_executable',
        message: `${args.action_id} is never executable (class ${descriptor.class}). Escalate with a_create_review_case instead.`,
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

  if (hashDiff(diff) !== verified.payload.diff_hash) {
    return {
      isError: true,
      structured: {
        error: 'stale_preview',
        message: 'This order changed since preview_action ran. Call preview_action again.',
        retryable: true,
      },
    };
  }

  // Never trust the token alone: the value-based half of the authority gate runs again here,
  // confirming the policy threshold still holds at the moment of writing, not just at preview.
  const decision = checkAuthority({
    actionClass: descriptor.class,
    orderTotalPaise: ctx.order.totalPaise,
    policyMaxOrderValuePaise,
  });
  if (!decision.authorized) {
    return {
      isError: true,
      structured: {
        error: decision.errorCode as string,
        message: decision.reason,
        retryable: false,
      },
    };
  }

  // Checked up front, before any write is attempted: performWrite's target write (e.g.
  // review_cases) runs before its audit_log write, so a retried idempotency_key would
  // otherwise risk hitting review_cases' own constraint first and being misreported as
  // duplicate_open_case instead of recognized as a replay. The UNIQUE constraint on
  // audit_log.idempotency_key remains a backstop below for a genuine race between two
  // concurrent first-time calls with the same key.
  const priorAttempt = await pool.query<{ id: number }>('SELECT id FROM audit_log WHERE idempotency_key = $1', [
    args.idempotency_key,
  ]);
  if (priorAttempt.rows.length > 0) {
    return fetchReplayResponse(args.idempotency_key);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await performWrite(client, diff, { actor: args.actor, idempotency_key: args.idempotency_key });
    await client.query('COMMIT');
    return { isError: false, structured: result };
  } catch (err) {
    await client.query('ROLLBACK');

    if (isUniqueViolation(err, AUDIT_IDEMPOTENCY_CONSTRAINT)) {
      return fetchReplayResponse(args.idempotency_key);
    }
    if (isUniqueViolation(err, REVIEW_CASE_OPEN_CONSTRAINT)) {
      const existingId = await fetchOpenReviewCaseId(args.order_id, args.finding_id);
      return {
        isError: true,
        structured: {
          error: 'duplicate_open_case',
          message: `An open review case already exists for this finding (review_case_id: ${existingId}).`,
          retryable: false,
          review_case_id: existingId,
        },
      };
    }
    throw err;
  } finally {
    client.release();
  }
}

export function registerApplyAction(server: McpServer): void {
  server.registerTool(
    'apply_action',
    {
      title: 'Apply an action',
      description:
        "Writes to the database, and requires a valid action_token from preview_action for this " +
        'exact order, finding, and action — this is the only tool in this server that writes ' +
        "anything. A stale, tampered, expired, or mismatched token is refused, never silently " +
        "reapplied to today's data. Retried calls with the same idempotency_key return the " +
        'original result rather than writing twice — always send one, and reuse it only when ' +
        "genuinely retrying the same attempt. Do not call this without calling preview_action " +
        'first in the same turn; there is no way to obtain a valid token any other way.',
      inputSchema: inputShape,
      outputSchema: outputShape,
      annotations: { destructiveHint: true, idempotentHint: true, title: 'Apply an action' },
    },
    async (args) => safeToolCall('apply_action', () => applyAction(args)),
  );
}
