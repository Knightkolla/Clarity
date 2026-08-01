import { describe, expect, it } from 'vitest';
import { hashDiff, signActionToken, verifyActionToken } from '../../src/infra/token.js';

const SECRET = 'test-secret-do-not-use-in-prod';

describe('token', () => {
  it('a valid token round-trips: sign then verify returns the same payload', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const diffHash = hashDiff({ a: 1, b: 2 });
    const token = signActionToken({ orderId: 1043, actionId: 'a_create_review_case', diffHash }, SECRET, now);

    const result = verifyActionToken(token, SECRET, now);

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload).toEqual({
        order_id: 1043,
        action_id: 'a_create_review_case',
        diff_hash: diffHash,
        exp: now.getTime() + 10 * 60_000,
      });
    }
  });

  it('rejects a tampered signature', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const diffHash = hashDiff({ a: 1 });
    const token = signActionToken({ orderId: 1043, actionId: 'a_attach_diagnosis', diffHash }, SECRET, now);

    const [payloadB64, signature] = token.split('.');
    const flippedChar = signature[0] === 'A' ? 'B' : 'A';
    const tampered = `${payloadB64}.${flippedChar}${signature.slice(1)}`;

    const result = verifyActionToken(tampered, SECRET, now);

    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe('invalid_signature');
  });

  it('rejects an expired token', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const diffHash = hashDiff({ a: 1 });
    const token = signActionToken({ orderId: 1043, actionId: 'a_create_review_case', diffHash }, SECRET, now);

    const elevenMinutesLater = new Date(now.getTime() + 11 * 60_000);
    const result = verifyActionToken(token, SECRET, elevenMinutesLater);

    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe('expired');
  });

  it('hashes the same diff identically regardless of object key order', () => {
    const diffA = {
      action_id: 'a_create_review_case',
      order_id: 1043,
      changes: [{ table: 'review_cases', operation: 'insert', after: { finding_id: 'x', order_id: 1043 } }],
    };
    const diffB = {
      order_id: 1043,
      changes: [{ after: { order_id: 1043, finding_id: 'x' }, operation: 'insert', table: 'review_cases' }],
      action_id: 'a_create_review_case',
    };

    expect(hashDiff(diffA)).toBe(hashDiff(diffB));
  });
});
