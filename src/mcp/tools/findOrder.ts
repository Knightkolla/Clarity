import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { pool } from '../../infra/db.js';
import { safeToolCall, type ToolOutcome } from '../toolResult.js';

const MATCH_CAP = 10;

const inputSchema = z
  .object({
    order_id: z.coerce.number().int().positive().optional(),
    email: z.string().email().optional(),
    phone: z.string().min(1).optional(),
  })
  .refine((value) => value.order_id !== undefined || value.email !== undefined || value.phone !== undefined, {
    message: 'Provide at least one of order_id, email, or phone.',
  });

const outputShape = {
  returned: z.number(),
  truncated: z.boolean(),
  orders: z.array(
    z.object({
      order_id: z.number(),
      status: z.string(),
      financial_status: z.string(),
      fulfillment_status: z.string(),
      total_paise: z.number(),
      customer_email: z.string(),
      customer_phone: z.string(),
      customer_name: z.string(),
    }),
  ),
  next_step: z.string(),
};

interface OrderRow {
  order_id: number;
  status: string;
  financial_status: string;
  fulfillment_status: string;
  total_paise: number;
  customer_email: string;
  customer_phone: string;
  customer_name: string;
}

interface FindOrderSuccess {
  returned: number;
  truncated: boolean;
  orders: OrderRow[];
  next_step: string;
}

// Core logic, exported separately from MCP wiring for direct testability.
export async function findOrder(args: {
  order_id?: number;
  email?: string;
  phone?: string;
}): Promise<ToolOutcome<FindOrderSuccess>> {
  const result = await pool.query<OrderRow>(
    `SELECT o.id AS order_id, o.status, o.financial_status, o.fulfillment_status, o.total_paise,
            c.email AS customer_email, c.phone AS customer_phone, c.name AS customer_name
     FROM orders o
     JOIN customers c ON c.id = o.customer_id
     WHERE ($1::int IS NULL OR o.id = $1)
       AND ($2::text IS NULL OR c.email = $2)
       AND ($3::text IS NULL OR c.phone = $3)
     ORDER BY o.id
     LIMIT $4`,
    [args.order_id ?? null, args.email ?? null, args.phone ?? null, MATCH_CAP + 1],
  );

  const truncated = result.rows.length > MATCH_CAP;
  const orders = result.rows.slice(0, MATCH_CAP);

  return {
    isError: false,
    structured: {
      returned: orders.length,
      truncated,
      orders,
      next_step:
        orders.length === 0
          ? 'No matching order. Verify the id, email, or phone and try again.'
          : orders.length === 1
            ? `Call diagnose_order with order_id ${orders[0].order_id} to see findings.`
            : 'Multiple orders matched. Call diagnose_order with the specific order_id you need.',
    },
  };
}

export function registerFindOrder(server: McpServer): void {
  server.registerTool(
    'find_order',
    {
      title: 'Find an order',
      description:
        'Look up an order by id, customer email, or phone — at least one is required — before ' +
        `diagnosing it. Returns matching orders capped at ${MATCH_CAP} with a truncated flag if ` +
        'more existed, never the full commerce record. Do not use this to browse for stalled ' +
        "orders in general when you don't have an identifier yet; call list_open_exceptions " +
        'instead.',
      inputSchema,
      outputSchema: outputShape,
      annotations: { readOnlyHint: true, title: 'Find an order' },
    },
    async (args) => safeToolCall('find_order', () => findOrder(args)),
  );
}
