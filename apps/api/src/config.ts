import path from 'node:path';

export type LlmMode = 'replay' | 'record' | 'live';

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
}

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (Number.isNaN(n)) throw new Error(`Config ${name} must be a number, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const llmMode = (env.LLM_MODE ?? 'replay') as LlmMode;
  if (!['replay', 'record', 'live'].includes(llmMode)) {
    throw new Error(`LLM_MODE must be replay, record or live, got "${llmMode}"`);
  }
  if (llmMode !== 'replay' && !env.ANTHROPIC_API_KEY) {
    throw new Error(`LLM_MODE=${llmMode} needs ANTHROPIC_API_KEY. Use LLM_MODE=replay to run on recorded fixtures.`);
  }
  return {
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

export const REPO_ROOT_DIR = REPO_ROOT;
export const CONFIG = Symbol('CONFIG');
