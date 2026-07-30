import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createRequire } from 'node:module';
import { env } from './infra/env.js';
import { pool } from './infra/db.js';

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
      await pool.query('SELECT 1');
      res.json({ status: 'ok', db: 'ok', version });
    } catch {
      res.status(503).json({ status: 'error', db: 'error', version });
    }
  }),
);

app.use((req: Request, res: Response, next: NextFunction) => {
  const header = req.header('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;

  if (token !== env.MCP_ACCESS_TOKEN) {
    res.status(401).json({
      error: 'unauthorized',
      message: 'Provide a valid Bearer token in the Authorization header.',
      retryable: false,
    });
    return;
  }

  next();
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: 'not_found',
    message: 'No route matches this request.',
    retryable: false,
  });
});

app.listen(env.PORT, () => {
  console.log(`listening on ${env.PORT}`);
});
