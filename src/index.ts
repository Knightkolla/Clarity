import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createRequire } from 'node:module';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { env } from './infra/env.js';
import { pool } from './infra/db.js';
import { createMcpServer } from './mcp/server.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

function asyncHandler(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

const app = express();

app.get(
  '/health',
  asyncHandler(async (_req, res) => {
    try {
      const result = await pool.query<{ count: string }>('SELECT count(*) FROM orders');
      res.json({ status: 'ok', db: 'ok', seeded_orders: Number(result.rows[0].count), version });
    } catch {
      res.status(503).json({ status: 'error', db: 'error', version });
    }
  }),
);

app.use((req: Request, res: Response, next: NextFunction) => {
  const header = req.header('authorization');
  const headerToken = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
  // Fallback for MCP clients that pass the token as a query param instead of a header.
  const queryToken = req.query.token ?? req.query.access_token;
  const token = headerToken ?? (typeof queryToken === 'string' ? queryToken : undefined);

  if (token !== env.MCP_ACCESS_TOKEN) {
    res.status(401).json({
      error: 'unauthorized',
      message: 'Provide a valid Bearer token in the Authorization header, or ?token=/?access_token= as a fallback.',
      retryable: false,
    });
    return;
  }

  next();
});

const methodNotAllowed: RequestHandler = (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. This server is stateless; use POST /mcp.' },
    id: null,
  });
};

app.post(
  '/mcp',
  express.json(),
  asyncHandler(async (req, res) => {
    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }),
);

app.get('/mcp', methodNotAllowed);
app.delete('/mcp', methodNotAllowed);

app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: 'not_found',
    message: 'No route matches this request.',
    retryable: false,
  });
});

// Final safety net. Anything that reaches here — a malformed JSON body from express.json(),
// an unexpected exception forwarded via asyncHandler's next(err) — must never put a raw
// error message or a stack trace on the wire, matching the same rule the MCP tool layer
// enforces via safeToolCall. The real error is logged server-side only.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[http] unhandled error:', err);
  if (res.headersSent) return;
  res.status(500).json({
    error: 'internal_error',
    message: 'Something went wrong handling this request. Retrying is safe.',
    retryable: true,
  });
});

app.listen(env.PORT, () => {
  console.log(`listening on ${env.PORT}`);
});
