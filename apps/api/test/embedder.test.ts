import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import {
  EmbeddingApiError,
  EmbeddingFixtureMissingError,
  HttpEmbedder,
  RecordedEmbedder,
  createEmbedder,
  decodeVector,
  encodeVector,
} from '../src/embeddings/embedder';
import { FakeEmbedder } from './helpers/fake-embedder';

function fakeFetch(replies: { status: number; body?: unknown; headers?: Record<string, string> }[]) {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(init.body as string), headers: init.headers as Record<string, string> });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status, headers: reply.headers });
  };
  return { fetchFn, calls };
}

const ok = (vectors: number[][]) => ({
  status: 200,
  // Returned out of order on purpose: the client must sort by index.
  body: { data: vectors.map((embedding, index) => ({ index, embedding })).reverse() },
});

const base = { apiKey: 'k', model: 'voyage-4', dimensions: 2, baseUrl: 'https://embed.test/v1', sleep: async () => {} };

describe('HttpEmbedder', () => {
  it('sends the Voyage request shape and returns vectors in input order', async () => {
    const { fetchFn, calls } = fakeFetch([ok([[1, 0], [0, 1]])]);
    const out = await new HttpEmbedder({ ...base, provider: 'voyage', fetch: fetchFn }).embed(['a', 'b'], 'query');

    expect(out).toEqual([[1, 0], [0, 1]]);
    expect(calls[0].url).toBe('https://embed.test/v1/embeddings');
    expect(calls[0].headers.authorization).toBe('Bearer k');
    expect(calls[0].body).toEqual({ input: ['a', 'b'], model: 'voyage-4', input_type: 'query', output_dimension: 2 });
  });

  it('sends the OpenAI request shape, which has no input_type', async () => {
    const { fetchFn, calls } = fakeFetch([ok([[1, 0]])]);
    await new HttpEmbedder({ ...base, provider: 'openai', model: 'text-embedding-3-small', fetch: fetchFn }).embed(['a'], 'document');
    expect(calls[0].body).toEqual({ input: ['a'], model: 'text-embedding-3-small', dimensions: 2 });
  });

  it('retries a 429 and a 503, then succeeds', async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 429, headers: { 'retry-after': '1' } }, { status: 503 }, ok([[1, 0]])]);
    const waits: number[] = [];
    const embedder = new HttpEmbedder({ ...base, provider: 'voyage', fetch: fetchFn, sleep: async (ms) => void waits.push(ms) });
    expect(await embedder.embed(['a'], 'document')).toEqual([[1, 0]]);
    expect(calls).toHaveLength(3);
    expect(waits[0]).toBe(1000); // Retry-After is honoured
  });

  it('does not retry a 401: a bad key will not fix itself', async () => {
    const { fetchFn, calls } = fakeFetch([{ status: 401, body: { detail: 'bad key' } }]);
    const embedder = new HttpEmbedder({ ...base, provider: 'voyage', fetch: fetchFn });
    await expect(embedder.embed(['a'], 'document')).rejects.toBeInstanceOf(EmbeddingApiError);
    expect(calls).toHaveLength(1);
  });

  it('fails loudly when the model returns a different vector size than configured', async () => {
    const { fetchFn } = fakeFetch([ok([[1, 0, 0]])]);
    const embedder = new HttpEmbedder({ ...base, provider: 'voyage', fetch: fetchFn });
    await expect(embedder.embed(['a'], 'document')).rejects.toThrow(/EMBEDDINGS_DIMENSIONS/);
  });

  it('splits large inputs into batches', async () => {
    const { fetchFn, calls } = fakeFetch([ok([[1, 0], [1, 0]]), ok([[0, 1]])]);
    const out = await new HttpEmbedder({ ...base, provider: 'voyage', fetch: fetchFn, batchSize: 2 }).embed(['a', 'b', 'c'], 'document');
    expect(calls.map((c) => c.body.input)).toEqual([['a', 'b'], ['c']]);
    expect(out).toHaveLength(3);
  });
});

describe('RecordedEmbedder', () => {
  it('round-trips a vector through the compact fixture encoding', () => {
    expect(decodeVector(encodeVector([0.5, -0.25, 1]))).toEqual([0.5, -0.25, 1]);
  });

  it('records once, then replays with no live calls, and keeps questions apart from passages', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-emb-'));
    const live = new FakeEmbedder(8);
    const recorder = new RecordedEmbedder('record', dir, live.model, 8, live);
    const first = await recorder.embed(['warranty', 'gauge'], 'document');
    await recorder.embed(['warranty'], 'document'); // already recorded: no new call
    await recorder.embed(['warranty'], 'query'); // same text as a question is a separate vector
    expect(live.calls.map((c) => [c.kind, c.texts])).toEqual([
      ['document', ['warranty', 'gauge']],
      ['query', ['warranty']],
    ]);

    const replay = new RecordedEmbedder('replay', dir, live.model, 8);
    expect(await replay.hasRecordings()).toBe(true);
    expect(await replay.embed(['gauge', 'warranty'], 'document')).toEqual([first[1], first[0]]);
  });

  it('in replay mode, a text with no recorded vector is an error that says how to fix it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-emb-'));
    const replay = new RecordedEmbedder('replay', dir, 'voyage-4', 8);
    expect(await replay.hasRecordings()).toBe(false);
    await expect(replay.embed(['never seen'], 'query')).rejects.toBeInstanceOf(EmbeddingFixtureMissingError);
    await expect(replay.embed(['never seen'], 'query')).rejects.toThrow(/record:embeddings/);
  });
});

describe('embedding config', () => {
  const env = (extra: Record<string, string>) => ({ LLM_MODE: 'replay', ...extra }) as NodeJS.ProcessEnv;

  it('defaults to replay with Voyage, so nothing needs a key out of the box', () => {
    const config = loadConfig(env({}));
    expect(config).toMatchObject({ embeddingsMode: 'replay', embeddingsProvider: 'voyage', embeddingsModel: 'voyage-4', embeddingsDimensions: 512 });
    expect(createEmbedder(config)?.name).toBe('replay:fixtures');
  });

  it('refuses live mode without the provider key, naming the variable', () => {
    expect(() => loadConfig(env({ EMBEDDINGS_MODE: 'live' }))).toThrow(/VOYAGE_API_KEY/);
    expect(() => loadConfig(env({ EMBEDDINGS_MODE: 'live', EMBEDDINGS_PROVIDER: 'openai' }))).toThrow(/OPENAI_API_KEY/);
  });

  it('picks the provider default model and key, and off disables embeddings', () => {
    const openai = loadConfig(env({ EMBEDDINGS_MODE: 'live', EMBEDDINGS_PROVIDER: 'openai', OPENAI_API_KEY: 'sk' }));
    expect(openai).toMatchObject({ embeddingsModel: 'text-embedding-3-small', embeddingsApiKey: 'sk', embeddingsBaseUrl: 'https://api.openai.com/v1' });
    expect(createEmbedder(openai)?.name).toBe('openai');
    expect(createEmbedder(loadConfig(env({ EMBEDDINGS_MODE: 'off' })))).toBeNull();
  });
});
