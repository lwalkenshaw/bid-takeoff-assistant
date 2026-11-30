/**
 * Turns text into vectors for semantic search.
 *
 * Mirrors the extraction providers: a live HTTP provider (Voyage or any OpenAI-compatible
 * endpoint), wrapped by record/replay so tests, evals and CI never need a key or the network.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig, EmbeddingsProviderName } from '../config';

/** Retrieval models embed questions and passages differently, so the caller says which it is. */
export type EmbedKind = 'document' | 'query';

export interface Embedder {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], kind: EmbedKind): Promise<number[][]>;
}

export const EMBEDDER = Symbol('EMBEDDER');

export class EmbeddingApiError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpEmbedderOptions {
  provider: EmbeddingsProviderName;
  apiKey: string;
  model: string;
  dimensions: number;
  baseUrl: string;
  fetch?: FetchLike;
  /** Injected in tests so retries don't really wait. */
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  batchSize?: number;
}

/**
 * Calls POST {baseUrl}/embeddings. Voyage and OpenAI share the response shape
 * ({ data: [{ index, embedding }] }) and differ only in two request fields.
 * Retries 429 and 5xx with backoff, honouring Retry-After; other 4xx fail at once.
 */
export class HttpEmbedder implements Embedder {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  private readonly fetchFn: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly batchSize: number;

  constructor(private readonly options: HttpEmbedderOptions) {
    this.name = options.provider;
    this.model = options.model;
    this.dimensions = options.dimensions;
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxAttempts = options.maxAttempts ?? 4;
    this.batchSize = options.batchSize ?? 64;
  }

  private body(texts: string[], kind: EmbedKind): Record<string, unknown> {
    return this.options.provider === 'voyage'
      ? { input: texts, model: this.model, input_type: kind, output_dimension: this.dimensions }
      : { input: texts, model: this.model, dimensions: this.dimensions };
  }

  private async request(texts: string[], kind: EmbedKind): Promise<number[][]> {
    let lastError: EmbeddingApiError | null = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(`${this.options.baseUrl}/embeddings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
          body: JSON.stringify(this.body(texts, kind)),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        lastError = new EmbeddingApiError(`Embedding request failed: ${(err as Error).message}`, null);
        if (attempt < this.maxAttempts) await this.sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      if (res.ok) {
        const json = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
        const rows = [...(json.data ?? [])].sort((a, b) => a.index - b.index);
        if (rows.length !== texts.length) {
          throw new EmbeddingApiError(`Expected ${texts.length} embeddings, got ${rows.length}`, res.status);
        }
        for (const row of rows) {
          if (row.embedding.length !== this.dimensions) {
            throw new EmbeddingApiError(
              `${this.model} returned ${row.embedding.length} dimensions, expected ${this.dimensions}. ` +
                'Set EMBEDDINGS_DIMENSIONS to a size this model supports.',
              res.status,
            );
          }
        }
        return rows.map((r) => r.embedding);
      }
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      lastError = new EmbeddingApiError(`Embedding API returned ${res.status}: ${detail}`, res.status);
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt === this.maxAttempts) break;
      const retryAfter = Number(res.headers.get('retry-after'));
      await this.sleep(retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** (attempt - 1));
    }
    throw lastError!;
  }

  async embed(texts: string[], kind: EmbedKind): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      out.push(...(await this.request(texts.slice(i, i + this.batchSize), kind)));
    }
    return out;
  }
}

export class EmbeddingFixtureMissingError extends Error {}

interface EmbeddingFixtureFile {
  model: string;
  dimensions: number;
  recordedAt: string;
  /** key -> base64 of the little-endian Float32 vector. */
  vectors: Record<string, string>;
}

export function encodeVector(vector: number[]): string {
  return Buffer.from(new Float32Array(vector).buffer).toString('base64');
}

export function decodeVector(encoded: string): number[] {
  const buf = Buffer.from(encoded, 'base64');
  return Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
}

/**
 * Record/replay for embeddings. One fixture file per model and vector size, keyed by a hash of
 * the text and whether it was embedded as a question or a passage. In replay mode a text with
 * no recorded vector throws, and the caller falls back to keyword search and says so.
 */
export class RecordedEmbedder implements Embedder {
  readonly name: string;
  private cache: EmbeddingFixtureFile | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly mode: 'replay' | 'record',
    private readonly fixturesDir: string,
    readonly model: string,
    readonly dimensions: number,
    private readonly inner?: Embedder,
  ) {
    this.name = `${mode}:${inner?.name ?? 'fixtures'}`;
    if (mode === 'record' && !inner) throw new Error('record mode needs a live embedder');
  }

  static key(text: string, kind: EmbedKind): string {
    return crypto.createHash('sha256').update(`${kind}\n${text}`).digest('hex').slice(0, 20);
  }

  static fixtureFile(fixturesDir: string, model: string, dimensions: number): string {
    const safeModel = model.replace(/[^a-zA-Z0-9.-]/g, '_');
    return path.join(fixturesDir, 'embeddings', `${safeModel}.${dimensions}.json`);
  }

  private get file(): string {
    return RecordedEmbedder.fixtureFile(this.fixturesDir, this.model, this.dimensions);
  }

  private async load(): Promise<EmbeddingFixtureFile> {
    if (this.cache) return this.cache;
    try {
      this.cache = JSON.parse(await fs.readFile(this.file, 'utf8')) as EmbeddingFixtureFile;
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
      this.cache = { model: this.model, dimensions: this.dimensions, recordedAt: '', vectors: {} };
    }
    return this.cache;
  }

  /** True when a fixture file with at least one vector exists for this model and size. */
  async hasRecordings(): Promise<boolean> {
    return Object.keys((await this.load()).vectors).length > 0;
  }

  async embed(texts: string[], kind: EmbedKind): Promise<number[][]> {
    const fixture = await this.load();
    const keys = texts.map((t) => RecordedEmbedder.key(t, kind));
    const missing = texts.filter((_, i) => !fixture.vectors[keys[i]]);

    if (missing.length && this.mode === 'replay') {
      throw new EmbeddingFixtureMissingError(
        `No recorded ${this.model} embedding for ${missing.length} text(s) ` +
          `(${path.basename(this.file)}). Record them with \`npm run record:embeddings\`, ` +
          'or set EMBEDDINGS_MODE=live to embed on demand.',
      );
    }
    if (missing.length) {
      const unique = [...new Set(missing)];
      const vectors = await this.inner!.embed(unique, kind);
      unique.forEach((text, i) => (fixture.vectors[RecordedEmbedder.key(text, kind)] = encodeVector(vectors[i])));
      fixture.recordedAt = new Date().toISOString();
      await this.persist(fixture);
    }
    return keys.map((k) => decodeVector(fixture.vectors[k]));
  }

  private persist(fixture: EmbeddingFixtureFile): Promise<void> {
    // Sorted keys keep the file stable, so re-recording unchanged text gives no diff.
    const sorted = Object.fromEntries(Object.entries(fixture.vectors).sort(([a], [b]) => a.localeCompare(b)));
    const snapshot = JSON.stringify({ ...fixture, vectors: sorted }, null, 1);
    this.writeChain = this.writeChain.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, snapshot);
    });
    return this.writeChain;
  }
}

/** Returns null when EMBEDDINGS_MODE=off: search then stays keyword only. */
export function createEmbedder(config: AppConfig): Embedder | null {
  if (config.embeddingsMode === 'off') return null;
  const live = () =>
    new HttpEmbedder({
      provider: config.embeddingsProvider,
      apiKey: config.embeddingsApiKey!,
      model: config.embeddingsModel,
      dimensions: config.embeddingsDimensions,
      baseUrl: config.embeddingsBaseUrl,
    });
  switch (config.embeddingsMode) {
    case 'live':
      return live();
    case 'record':
      return new RecordedEmbedder('record', config.fixturesDir, config.embeddingsModel, config.embeddingsDimensions, live());
    default:
      return new RecordedEmbedder('replay', config.fixturesDir, config.embeddingsModel, config.embeddingsDimensions);
  }
}
