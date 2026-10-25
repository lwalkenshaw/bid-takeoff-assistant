import fs from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  ExtractionResponseSchema,
  PROMPT_VERSION,
  type ExtractionResponse,
  type PageText,
} from '@bta/shared';
import type { AppConfig } from '../config';
import { SYSTEM_PROMPT, buildUserMessage, toolDefinition } from './prompt';

export interface ExtractionInput {
  documentSha256: string;
  pages: PageText[];
}

export interface ExtractionProvider {
  readonly name: string;
  readonly model: string;
  extract(input: ExtractionInput): Promise<ExtractionResponse>;
}

export const EXTRACTION_PROVIDER = Symbol('EXTRACTION_PROVIDER');

/** The slice of the SDK client we use, so tests can pass a fake. */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
}

/**
 * Calls Claude with the record_takeoff tool so the response is structured JSON.
 * Current models (Sonnet 5.5, Opus 5.5) reject forced tool_choice and a custom temperature, so
 * the request uses tool_choice auto and the prompt names the tool. Determinism comes from
 * replayed fixtures and the code checks, not from sampling settings.
 */
export class AnthropicProvider implements ExtractionProvider {
  readonly name = 'anthropic';
  private readonly client: MessagesClient;

  constructor(apiKey: string, readonly model: string, client?: MessagesClient) {
    // The SDK already retries 408/409/429/5xx with backoff; we just set sane limits.
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 3, timeout: 120_000 });
  }

  async extract(input: ExtractionInput): Promise<ExtractionResponse> {
    const tool = toolDefinition();
    const response = await this.client.messages.create({
      model: this.model,
      // Thinking shares this budget on current models, so leave room beyond the tool call itself.
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      tools: [tool],
      tool_choice: { type: 'auto' },
      messages: [{ role: 'user', content: buildUserMessage(input.pages) }],
    });
    if (response.stop_reason === 'max_tokens') {
      // A truncated tool call is silently incomplete data. Fail loudly instead.
      throw new Error('Extraction was truncated (max_tokens). Split the document or raise the limit.');
    }
    if (response.stop_reason === 'refusal') {
      throw new Error('The model declined this document (stop_reason: refusal). Nothing was extracted.');
    }
    const block = response.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') {
      throw new Error('Model did not call record_takeoff');
    }
    return ExtractionResponseSchema.parse(block.input);
  }
}

export class FixtureMissingError extends Error {}

/**
 * Record/replay wrapper. In replay mode no network calls are made, so tests, evals and the
 * demo are deterministic and free. Fixtures are keyed by document hash + prompt version +
 * model, so changing the prompt or model forces a re-record rather than a stale pass.
 */
export class RecordedProvider implements ExtractionProvider {
  readonly name: string;

  constructor(
    private readonly mode: 'replay' | 'record',
    private readonly fixturesDir: string,
    readonly model: string,
    private readonly inner?: ExtractionProvider,
  ) {
    this.name = `${mode}:${inner?.name ?? 'fixtures'}`;
    if (mode === 'record' && !inner) throw new Error('record mode needs a live provider');
  }

  static fixtureKey(sha256: string, model: string): string {
    const safeModel = model.replace(/[^a-zA-Z0-9.-]/g, '_');
    return `${sha256.slice(0, 16)}.${PROMPT_VERSION}.${safeModel}`;
  }

  private fixturePath(sha256: string): string {
    return path.join(this.fixturesDir, 'llm', `${RecordedProvider.fixtureKey(sha256, this.model)}.json`);
  }

  async extract(input: ExtractionInput): Promise<ExtractionResponse> {
    const file = this.fixturePath(input.documentSha256);
    if (this.mode === 'replay') {
      let raw: string;
      try {
        raw = await fs.readFile(file, 'utf8');
      } catch {
        throw new FixtureMissingError(
          `No recorded response for this document (${path.basename(file)}). ` +
            'Record one with `npm run record:cc` (Claude Code, no API key) or LLM_MODE=record with ANTHROPIC_API_KEY set.',
        );
      }
      return ExtractionResponseSchema.parse(JSON.parse(raw).response);
    }
    const response = await this.inner!.extract(input);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify(
        {
          key: RecordedProvider.fixtureKey(input.documentSha256, this.model),
          documentSha256: input.documentSha256,
          model: this.model,
          promptVersion: PROMPT_VERSION,
          recordedAt: new Date().toISOString(),
          handWritten: false,
          response,
        },
        null,
        2,
      ),
    );
    return response;
  }
}

export function createProvider(config: AppConfig): ExtractionProvider {
  const live = () => new AnthropicProvider(config.anthropicApiKey!, config.anthropicModel);
  switch (config.llmMode) {
    case 'live':
      return live();
    case 'record':
      return new RecordedProvider('record', config.fixturesDir, config.anthropicModel, live());
    default:
      return new RecordedProvider('replay', config.fixturesDir, config.anthropicModel);
  }
}
