import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockApp, type MockOptions } from '../src/app';

const base: MockOptions = {
  apiKey: 'k',
  webhookUrl: null,
  webhookSecret: 's',
  failureRate: 0,
  lostResponseRate: 0,
  duplicateWebhookRate: 0,
  webhookDelayMs: 0,
  rateLimit: { capacity: 100, refillPerSec: 100 },
  log: () => {},
};

const payload = {
  externalId: 'doc_1',
  projectName: 'Test',
  lines: [{ lineNo: 1, itemCode: '07 41 13', description: 'Roof panels', quantity: 100, unit: 'SF' }],
};

let close: (() => void) | null = null;
afterEach(() => close?.());

async function start(overrides: Partial<MockOptions> = {}) {
  const mock = createMockApp({ ...base, ...overrides });
  const server = mock.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  close = () => server.close();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown, key = 'key-1', apiKey = 'k') =>
    fetch(`${url}/v1/estimates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'idempotency-key': key },
      body: JSON.stringify(body),
    });
  return { mock, post };
}

describe('sage mock', () => {
  it('creates an estimate once per idempotency key', async () => {
    const { mock, post } = await start();
    const first = await post(payload);
    const second = await post(payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect((await second.json()).estimateId).toBe((await first.json()).estimateId);
    expect(mock.state.estimates).toHaveLength(1);
  });

  it('a lost response followed by a retry still yields exactly one estimate', async () => {
    // random() is consulted for the 503 check, then the lost-response check.
    const rolls = [1, 0];
    const { mock, post } = await start({ lostResponseRate: 0.5, random: () => rolls.shift() ?? 1 });
    expect((await post(payload)).status).toBe(504);
    expect((await post(payload)).status).toBe(200);
    expect(mock.state.estimates).toHaveLength(1);
  });

  it('rejects key reuse with a different payload', async () => {
    const { post } = await start();
    await post(payload);
    const res = await post({ ...payload, projectName: 'Other' });
    expect(res.status).toBe(409);
  });

  it('rate limits with Retry-After', async () => {
    const { post } = await start({ rateLimit: { capacity: 1, refillPerSec: 0.5 } });
    await post(payload, 'a');
    const res = await post(payload, 'b');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('validates payloads and auth', async () => {
    const { post } = await start();
    expect((await post({ ...payload, lines: [] })).status).toBe(422);
    expect((await post(payload, 'x', 'wrong')).status).toBe(401);
  });
});
