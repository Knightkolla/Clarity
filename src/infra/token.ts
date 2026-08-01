import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// 10-minute expiry, per BUILD_SPEC section 7.
export const TOKEN_TTL_MS = 10 * 60_000;

export interface TokenPayload {
  order_id: number;
  action_id: string;
  diff_hash: string;
  exp: number;
}

// Recursively sorts object keys so two semantically-identical objects built via different
// code paths (different property insertion order) always serialize identically. Used for
// both the diff hash and the token payload itself, so neither can produce a false mismatch
// purely from key ordering.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJSONStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashDiff(diff: unknown): string {
  return createHash('sha256').update(canonicalJSONStringify(diff)).digest('hex');
}

function base64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function signPayload(payloadB64: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function signActionToken(
  params: { orderId: number; actionId: string; diffHash: string },
  secret: string,
  now: Date,
): string {
  const payload: TokenPayload = {
    order_id: params.orderId,
    action_id: params.actionId,
    diff_hash: params.diffHash,
    exp: now.getTime() + TOKEN_TTL_MS,
  };
  const payloadB64 = base64url(canonicalJSONStringify(payload));
  const signature = signPayload(payloadB64, secret);
  return `${payloadB64}.${signature}`;
}

export type VerifyResult =
  | { valid: true; payload: TokenPayload }
  | { valid: false; reason: 'malformed' | 'invalid_signature' | 'expired' };

// Signature checked before expiry, matching BUILD_SPEC section 7's apply_action order
// ("verify signature and expiry") — a tampered token is rejected as tampered, not as merely
// having a bad or missing expiry.
export function verifyActionToken(token: string, secret: string, now: Date): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'malformed' };
  const [payloadB64, signature] = parts;

  const expectedSignature = signPayload(payloadB64, secret);
  const signatureBuf = Buffer.from(signature, 'base64url');
  const expectedBuf = Buffer.from(expectedSignature, 'base64url');
  if (signatureBuf.length !== expectedBuf.length || !timingSafeEqual(signatureBuf, expectedBuf)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  if (now.getTime() > payload.exp) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true, payload };
}
