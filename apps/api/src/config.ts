import fs from 'node:fs';
import path from 'node:path';

export type LlmMode = 'replay' | 'record' | 'live';
/** off = keyword search only. replay/record/live mirror LLM_MODE, for the embedding model. */
export type EmbeddingsMode = 'off' | 'replay' | 'record' | 'live';
export type EmbeddingsProviderName = 'voyage' | 'openai';

const EMBEDDING_DEFAULTS: Record<EmbeddingsProviderName, { model: string; baseUrl: string; keyVar: string }> = {
  voyage: { model: 'voyage-4', baseUrl: 'https://api.voyageai.com/v1', keyVar: 'VOYAGE_API_KEY' },
  openai: { model: 'text-embedding-3-small', baseUrl: 'https://api.openai.com/v1', keyVar: 'OPENAI_API_KEY' },
};

export interface AppConfig {
  port: number;
  webOrigin: string;
  dataDir: string;
  fixturesDir: string;
  /** Page text snapshots and pre-rendered page images, used when OCR tools are not installed. */
  pagesDir: string;
  llmMode: LlmMode;
  anthropicApiKey: string | undefined;
  anthropicModel: string;
  sageBaseUrl: string;
  sageApiKey: string;
  sageWebhookSecret: string;
  /** Mean Tesseract word confidence (0-100) below which OCR'd items get flagged. */
  ocrLowConfidence: number;
  /** Model self-reported confidence below which items get flagged. */
  modelLowConfidence: number;
  maxUploadBytes: number;
  embeddingsMode: EmbeddingsMode;
  embeddingsProvider: EmbeddingsProviderName;
  embeddingsModel: string;
  /** Vector size. Must match the pgvector column, so changing it means re-indexing. */
  embeddingsDimensions: number;
  embeddingsApiKey: string | undefined;
  embeddingsBaseUrl: string;
  /** Postgres with pgvector. When unset, vectors are kept in memory and rebuilt on demand. */
  databaseUrl: string | undefined;
  /** Vector hits below this cosine similarity are dropped. Calibrate with `npm run eval:search`. */
  vectorMinSimilarity: number;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function numFrom(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (Number.isNaN(n)) throw new Error(`Config ${name} must be a number, got "${raw}"`);
  return n;
}

function num(name: string, fallback: number): number {
  return numFrom(process.env, name, fallback);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const llmMode = (env.LLM_MODE ?? 'replay') as LlmMode;
  if (!['replay', 'record', 'live'].includes(llmMode)) {
    throw new Error(`LLM_MODE must be replay, record or live, got "${llmMode}"`);
  }
  if (llmMode !== 'replay' && !env.ANTHROPIC_API_KEY) {
    throw new Error(`LLM_MODE=${llmMode} needs ANTHROPIC_API_KEY. Use LLM_MODE=replay to run on recorded fixtures.`);
  }
  const embeddingsMode = (env.EMBEDDINGS_MODE ?? 'replay') as EmbeddingsMode;
  if (!['off', 'replay', 'record', 'live'].includes(embeddingsMode)) {
    throw new Error(`EMBEDDINGS_MODE must be off, replay, record or live, got "${embeddingsMode}"`);
  }
  const embeddingsProvider = (env.EMBEDDINGS_PROVIDER ?? 'voyage') as EmbeddingsProviderName;
  const embeddingDefaults = EMBEDDING_DEFAULTS[embeddingsProvider];
  if (!embeddingDefaults) throw new Error(`EMBEDDINGS_PROVIDER must be voyage or openai, got "${embeddingsProvider}"`);
  const embeddingsApiKey = env.EMBEDDINGS_API_KEY || env[embeddingDefaults.keyVar] || undefined;
  if ((embeddingsMode === 'record' || embeddingsMode === 'live') && !embeddingsApiKey) {
    throw new Error(
      `EMBEDDINGS_MODE=${embeddingsMode} needs ${embeddingDefaults.keyVar}. ` +
        'Use EMBEDDINGS_MODE=replay to run on recorded vectors, or off for keyword search only.',
    );
  }
  const embeddingsDimensions = numFrom(env, 'EMBEDDINGS_DIMENSIONS', 512);
  if (!Number.isInteger(embeddingsDimensions) || embeddingsDimensions < 8 || embeddingsDimensions > 4096) {
    throw new Error(`EMBEDDINGS_DIMENSIONS must be a whole number between 8 and 4096, got ${embeddingsDimensions}`);
  }
  return {
    embeddingsMode,
    embeddingsProvider,
    embeddingsModel: env.EMBEDDINGS_MODEL || embeddingDefaults.model,
    embeddingsDimensions,
    embeddingsApiKey,
    embeddingsBaseUrl: (env.EMBEDDINGS_BASE_URL || embeddingDefaults.baseUrl).replace(/\/+$/, ''),
    databaseUrl: env.DATABASE_URL || undefined,
    vectorMinSimilarity: numFrom(env, 'VECTOR_MIN_SIMILARITY', 0),
    port: num('PORT', 4000),
    webOrigin: env.WEB_ORIGIN ?? 'http://localhost:3000',
    dataDir: path.resolve(REPO_ROOT, env.DATA_DIR ?? 'data'),
    fixturesDir: path.resolve(REPO_ROOT, env.FIXTURES_DIR ?? 'fixtures'),
    pagesDir: path.resolve(REPO_ROOT, env.PAGES_DIR ?? 'fixtures/pages'),
    llmMode,
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    anthropicModel: env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5',
    sageBaseUrl: env.SAGE_BASE_URL ?? 'http://localhost:4100',
    sageApiKey: env.SAGE_API_KEY ?? 'dev-sage-key',
    sageWebhookSecret: env.SAGE_WEBHOOK_SECRET ?? 'dev-webhook-secret',
    ocrLowConfidence: num('OCR_LOW_CONFIDENCE', 85),
    modelLowConfidence: num('MODEL_LOW_CONFIDENCE', 0.7),
    maxUploadBytes: num('MAX_UPLOAD_MB', 25) * 1024 * 1024,
  };
}

/**
 * Loads `.env` from the repo root, for local runs. Variables already set in the real environment
 * win, so `LLM_MODE=live npm run eval` still overrides the file. Entry points call this; tests
 * do not, so a developer's .env can never change a test result.
 */
export function loadEnvFile(): void {
  const file = path.join(REPO_ROOT, '.env');
  if (typeof process.loadEnvFile !== 'function' || !fs.existsSync(file)) return;
  process.loadEnvFile(file);
}

export const REPO_ROOT_DIR = REPO_ROOT;
export const CONFIG = Symbol('CONFIG');
