import { describe, expect, it } from 'vitest';
import type { EstimatePayload } from '@bta/shared';
import { SageApiError, SageClient, type AttemptInfo } from '../src/sync/sage-client';

const payload: EstimatePayload = {
  externalId: 'doc_1',
  projectName: 'Test',
  lines: [{ lineNo: 1, itemCode: '07 41 13', description: 'Roof panels', quantity: 100, unit: 'SF' }],
};

function scripted(responses: Array<() => Response | Promise<Response>>) {
  const calls: { headers: Record<string, string> }[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls.push({ headers: init.headers as Record<string, string> });
    const next = responses.shift();
    if (!next) throw new Error('no more scripted responses');
    return next();
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function client(fetchImpl: typeof fetch, sleeps: number[], attempts: AttemptInfo[] = []) {
  return new SageClient({
    baseUrl: 'http://sage.test',
    apiKey: 'k',
    fetchImpl,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 1, // no jitter, so delays are predictable
    onAttempt: (a) => attempts.push(a),
  });
}

describe('SageClient', () => {
  it('retries 429 using Retry-After and 5xx using backoff, keeping one idempotency key', async () => {
    const { fetchImpl, calls } = scripted([
      json(429, { error: 'rate limited' }, { 'retry-after': '2' }),
      json(503, { error: 'unavailable' }),
      json(201, { estimateId: 'EST-1', status: 'accepted' }),
    ]);
    const sleeps: number[] = [];
    const result = await client(fetchImpl, sleeps).createEstimate(payload, 'key-123');

    expect(result).toMatchObject({ estimateId: 'EST-1', attempts: 3 });
    expect(sleeps).toEqual([2000, 1000]);
    expect(new Set(calls.map((c) => c.headers['idempotency-key']))).toEqual(new Set(['key-123']));
  });

  it('retries network errors', async () => {
    const { fetchImpl } = scripted([
      () => {
        throw new TypeError('fetch failed');
      },
      json(201, { estimateId: 'EST-2', status: 'accepted' }),
    ]);
    const result = await client(fetchImpl, []).createEstimate(payload, 'k');
    expect(result.attempts).toBe(2);
  });

  it('does not retry validation errors', async () => {
    const { fetchImpl, calls } = scripted([json(422, { error: 'bad unit' }), json(201, {})]);
    const err = await client(fetchImpl, []).createEstimate(payload, 'k').catch((e) => e);
    expect(err).toBeInstanceOf(SageApiError);
    expect(err.retryable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('gives up after the attempt limit and says it is retryable later', async () => {
    const { fetchImpl, calls } = scripted(Array.from({ length: 5 }, () => json(500, {})));
    const sleeps: number[] = [];
    const err = await client(fetchImpl, sleeps).createEstimate(payload, 'k').catch((e) => e);
    expect(err.retryable).toBe(true);
    expect(calls).toHaveLength(5);
    expect(sleeps).toEqual([500, 1000, 2000, 4000]);
  });

  it('refuses to send an invalid payload at all', async () => {
    const { fetchImpl, calls } = scripted([]);
    await expect(client(fetchImpl, []).createEstimate({ ...payload, lines: [] }, 'k')).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
