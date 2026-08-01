import { describe, expect, it } from 'vitest';
import { safeToolCall } from '../../src/mcp/toolResult.js';

describe('safeToolCall', () => {
  it('never lets a raw thrown error message reach the response', async () => {
    const sensitiveMessage =
      'password authentication failed for user "commerce_ops_prod" at db-internal.example.net:5432';

    const result = await safeToolCall('test_tool', async () => {
      throw new Error(sensitiveMessage);
    });

    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).not.toContain(sensitiveMessage);
    expect(text).not.toContain('db-internal.example.net');

    const parsed = JSON.parse(text) as { error: string; message: string; retryable: boolean };
    expect(parsed.error).toBe('internal_error');
    expect(parsed.retryable).toBe(true);
  });

  it('passes through a well-formed outcome unchanged', async () => {
    const result = await safeToolCall('test_tool', async () => ({
      isError: false as const,
      structured: { hello: 'world' },
    }));

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ hello: 'world' });
  });
});
