import { describe, expect, it } from 'vitest';
import { signWebhook, verifyWebhook } from '../src/sync/webhook-signature';

const secret = 'shh';
const body = JSON.stringify({ id: 'evt_1', type: 'estimate.posted' });
const now = 1_800_000_000_000;
const t = now / 1000;

describe('webhook signatures', () => {
  it('accepts a valid signature', () => {
    expect(verifyWebhook(secret, signWebhook(secret, body, t), body, now)).toEqual({ ok: true });
  });

  it('rejects a tampered body', () => {
    const header = signWebhook(secret, body, t);
    expect(verifyWebhook(secret, header, body.replace('posted', 'failed'), now)).toMatchObject({ ok: false, reason: 'signature mismatch' });
  });

  it('rejects the wrong secret', () => {
    expect(verifyWebhook(secret, signWebhook('other', body, t), body, now).ok).toBe(false);
  });

  it('rejects replays of old events', () => {
    const header = signWebhook(secret, body, t - 3600);
    expect(verifyWebhook(secret, header, body, now)).toMatchObject({ ok: false, reason: 'timestamp outside tolerance' });
  });

  it('rejects missing or malformed headers', () => {
    expect(verifyWebhook(secret, undefined, body, now).ok).toBe(false);
    expect(verifyWebhook(secret, 'garbage', body, now).ok).toBe(false);
  });
});
