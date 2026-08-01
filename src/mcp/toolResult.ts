// Shared shape for every tool's core logic, and the boundary where it becomes an MCP
// CallToolResult. BUILD_SPEC section 9: every error is {error, message, retryable}, and no
// stack trace or raw internal error should ever cross the wire.

export interface ToolSuccess<T> {
  isError: false;
  structured: T;
}

export interface ToolFailure {
  isError: true;
  structured: { error: string; message: string; retryable: boolean; [key: string]: unknown };
}

export type ToolOutcome<T> = ToolSuccess<T> | ToolFailure;

interface CallToolResultLike {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function toCallToolResult<T>(outcome: ToolOutcome<T>): CallToolResultLike {
  return {
    content: [{ type: 'text', text: JSON.stringify(outcome.structured, null, 2) }],
    ...(outcome.isError ? { isError: true } : { structuredContent: outcome.structured as Record<string, unknown> }),
  };
}

// Every tool's registered callback should be `(args) => safeToolCall(name, () => coreFn(args))`.
// The SDK's own catch (McpServer's CallToolRequest handler) forwards a thrown Error's
// `.message` to the client verbatim — which would leak a raw Postgres error message or any
// other internal detail. Catching here first means every unexpected failure is translated to
// the same safe shape at this one boundary, regardless of which tool or what broke.
export async function safeToolCall<T>(toolName: string, fn: () => Promise<ToolOutcome<T>>): Promise<CallToolResultLike> {
  try {
    const outcome = await fn();
    return toCallToolResult(outcome);
  } catch (err) {
    console.error(`[${toolName}] unexpected error:`, err);
    return toCallToolResult({
      isError: true,
      structured: {
        error: 'internal_error',
        message: 'Something went wrong handling this request. Retrying is safe; if it keeps failing, this is a server-side issue, not a data problem.',
        retryable: true,
      },
    });
  }
}
