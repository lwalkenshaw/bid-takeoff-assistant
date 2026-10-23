import crypto from 'node:crypto';

/**
 * Signature format: "t=<unix seconds>,v1=<hex hmac-sha256 of `${t}.${rawBody}`>".
 * Signing the timestamp with the body stops an attacker replaying an old, validly signed event.
 */
export function signWebhook(secret: string, rawBody: string, timestampSec: number): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export function verifyWebhook(
  secret: string,
  header: string | undefined,
  rawBody: string,
  nowMs: number = Date.now(),
  toleranceSec = 300,
): VerifyResult {
  if (!header) return { ok: false, reason: 'missing signature header' };
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const [k, ...v] = kv.trim().split('=');
      return [k, v.join('=')];
    }),
  );
  const t = Number(parts.t);
  if (!parts.t || Number.isNaN(t) || !parts.v1) return { ok: false, reason: 'malformed signature header' };
  if (Math.abs(nowMs / 1000 - t) > toleranceSec) return { ok: false, reason: 'timestamp outside tolerance' };

  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  let given: Buffer;
  try {
    given = Buffer.from(parts.v1, 'hex');
  } catch {
    return { ok: false, reason: 'malformed signature' };
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'signature mismatch' };
  }
  return { ok: true };
}
