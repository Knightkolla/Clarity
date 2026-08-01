import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { sweepFindings } from '../../domain/exceptionSweep.js';
import { RULES } from '../../domain/rules/index.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const inputShape = {
  severity: z.enum(['blocking', 'warning']).optional(),
  older_than_hours: z.coerce.number().positive().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
};

const outputShape = {
  total: z.number(),
  returned: z.number(),
  exceptions: z.array(
    z.object({
      order_id: z.number(),
      finding_id: z.string(),
      severity: z.enum(['blocking', 'warning']),
      assigned_team: z.string().nullable(),
      open_for_hours: z.number(),
    }),
  ),
  next_step: z.string(),
};

interface ListOpenExceptionsSuccess {
  total: number;
  returned: number;
  exceptions: Array<{
    order_id: number;
    finding_id: string;
    severity: 'blocking' | 'warning';
    assigned_team: string | null;
    open_for_hours: number;
  }>;
  next_step: string;
}

// Core logic, exported separately from MCP wiring for direct testability.
export async function listOpenExceptions(args: {
  severity?: 'blocking' | 'warning';
  older_than_hours?: number;
  limit?: number;
}): Promise<ToolOutcome<ListOpenExceptionsSuccess>> {
  const limit = args.limit ?? DEFAULT_LIMIT;
  const olderThanHours = args.older_than_hours ?? null;
  const findingIds = RULES.filter((rule) => !args.severity || rule.severity === args.severity).map((rule) => rule.id);

  const all = await sweepFindings(findingIds, olderThanHours);
  all.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'blocking' ? -1 : 1;
    return a.sinceAt.getTime() - b.sinceAt.getTime();
  });

  const total = all.length;
  const page = all.slice(0, limit);
  const now = Date.now();

  return {
    isError: false,
    structured: {
      total,
      returned: page.length,
      exceptions: page.map((exception) => ({
        order_id: exception.orderId,
        finding_id: exception.findingId,
        severity: exception.severity,
        assigned_team: exception.assignedTeam ?? null,
        open_for_hours: Math.round(((now - exception.sinceAt.getTime()) / 3600_000) * 10) / 10,
      })),
      next_step:
        page.length > 0
          ? 'Call diagnose_order with one of these order_id values to see full evidence before acting.'
          : 'No open exceptions match these filters.',
    },
  };
}

export function registerListOpenExceptions(server: McpServer): void {
  server.registerTool(
    'list_open_exceptions',
    {
      title: 'List open exceptions',
      description:
        "Start here to see what's currently stalled across the whole order book, without knowing " +
        'an order id in advance. Returns a bounded worklist of summary lines only (order id, ' +
        'finding, severity, assigned team, how long it has been open — never full order details; ' +
        `default ${DEFAULT_LIMIT} rows, max ${MAX_LIMIT}), filterable by severity and age, with the ` +
        'total match count reported separately from how many were returned. Do not call this if ' +
        'you already have an order id or a customer email/phone — use find_order or diagnose_order ' +
        'directly instead, they are cheaper and more precise.',
      inputSchema: inputShape,
      outputSchema: outputShape,
      annotations: { readOnlyHint: true, title: 'List open exceptions' },
    },
    async (args) => safeToolCall('list_open_exceptions', () => listOpenExceptions(args)),
  );
}
