import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerApplyAction } from './tools/applyAction.js';
import { registerDiagnoseOrder } from './tools/diagnoseOrder.js';
import { registerFindOrder } from './tools/findOrder.js';
import { registerGetAuditTrail } from './tools/getAuditTrail.js';
import { registerListOpenExceptions } from './tools/listOpenExceptions.js';
import { registerPreviewAction } from './tools/previewAction.js';

const require = createRequire(import.meta.url);
const { version } = require('../../package.json') as { version: string };

// Stateless mode (StreamableHTTPServerTransport with sessionIdGenerator: undefined) means one
// server+transport pair is created per HTTP request, not shared across requests — so this is
// a factory, not a singleton.
export function createMcpServer(): McpServer {
  const server = new McpServer({ name: 'commerce-ops-mcp', version });

  registerListOpenExceptions(server);
  registerFindOrder(server);
  registerDiagnoseOrder(server);
  registerPreviewAction(server);
  registerApplyAction(server);
  registerGetAuditTrail(server);

  return server;
}
