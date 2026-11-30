import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { ANSWER_PROMPT_VERSION, AnswerResponseSchema, type AnswerResponse, type SearchHit } from '@bta/shared';
import type { AppConfig } from '../config';
import { FixtureMissingError, type MessagesClient } from '../extraction/providers';
import { normalize } from '../extraction/grounding';
import { ANSWER_SYSTEM_PROMPT, answerToolDefinition, buildAnswerMessage } from './prompt';

export interface AnswerInput {
  question: string;
  /** Ids of the documents that were searched, so the same question about another bid is a different fixture. */
  scope: string[];
  hits: SearchHit[];
}

export interface AnswerProvider {
  readonly name: string;
  readonly model: string;
  answer(input: AnswerInput): Promise<AnswerResponse>;
}

export const ANSWER_PROVIDER = Symbol('ANSWER_PROVIDER');

/** Calls Claude with the record_answer tool. Same request shape as the extraction provider. */
export class AnthropicAnswerProvider implements AnswerProvider {
  readonly name = 'anthropic';
  private readonly client: MessagesClient;

  constructor(apiKey: string, readonly model: string, client?: MessagesClient) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 3, timeout: 60_000 });
  }

  async answer(input: AnswerInput): Promise<AnswerResponse> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 8000,
      system: ANSWER_SYSTEM_PROMPT,
      tools: [answerToolDefinition()],
      tool_choice: { type: 'auto' },
      messages: [{ role: 'user', content: buildAnswerMessage(input.question, input.hits) }],
    });
    if (response.stop_reason === 'max_tokens') throw new Error('Answer was truncated (max_tokens).');
    if (response.stop_reason === 'refusal') throw new Error('The model declined this question (stop_reason: refusal).');
    const block = response.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') throw new Error('Model did not call record_answer');
    return AnswerResponseSchema.parse(block.input);
  }
}

/**
 * Record/replay for answers. The key is the question, the documents searched, the prompt
 * version and the model. It deliberately leaves out which passages were retrieved: a replayed
 * answer is still checked against the passages retrieved now, so if retrieval has changed and
 * the quote is no longer among them, the answer comes back unverified instead of silently passing.
 */
export class RecordedAnswerProvider implements AnswerProvider {
  readonly name: string;

  constructor(
    private readonly mode: 'replay' | 'record',
    private readonly fixturesDir: string,
    readonly model: string,
    private readonly inner?: AnswerProvider,
  ) {
    this.name = `${mode}:${inner?.name ?? 'fixtures'}`;
    if (mode === 'record' && !inner) throw new Error('record mode needs a live provider');
  }

  static fixtureKey(question: string, scope: string[], model: string): string {
    const hash = crypto
      .createHash('sha256')
      .update(`${normalize(question)}\n${[...scope].sort().join(',')}`)
      .digest('hex')
      .slice(0, 16);
    return `${hash}.${ANSWER_PROMPT_VERSION}.${model.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
  }

  static fixturePath(fixturesDir: string, question: string, scope: string[], model: string): string {
    return path.join(fixturesDir, 'llm', 'answers', `${RecordedAnswerProvider.fixtureKey(question, scope, model)}.json`);
  }

  async answer(input: AnswerInput): Promise<AnswerResponse> {
    const file = RecordedAnswerProvider.fixturePath(this.fixturesDir, input.question, input.scope, this.model);
    if (this.mode === 'replay') {
      let raw: string;
      try {
        raw = await fs.readFile(file, 'utf8');
      } catch {
        throw new FixtureMissingError(
          `No recorded answer for this question (${path.basename(file)}). ` +
            'Set LLM_MODE=live with ANTHROPIC_API_KEY to ask anything, or record the eval questions with `npm run record:cc`.',
        );
      }
      return AnswerResponseSchema.parse(JSON.parse(raw).response);
    }
    const response = await this.inner!.answer(input);
    await writeAnswerFixture(file, input, this.model, response, { handWritten: false });
    return response;
  }
}

export async function writeAnswerFixture(
  file: string,
  input: AnswerInput,
  model: string,
  response: AnswerResponse,
  extra: Record<string, unknown>,
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    JSON.stringify(
      {
        key: path.basename(file, '.json'),
        question: input.question,
        scope: [...input.scope].sort(),
        model,
        promptVersion: ANSWER_PROMPT_VERSION,
        recordedAt: new Date().toISOString(),
        // Kept for the reader: which passages the model saw when this was recorded.
        passagesShown: input.hits.map((h) => `${h.filename} p${h.page}: ${h.heading}`),
        ...extra,
        response,
      },
      null,
      2,
    ),
  );
}

export function createAnswerProvider(config: AppConfig): AnswerProvider {
  const live = () => new AnthropicAnswerProvider(config.anthropicApiKey!, config.anthropicModel);
  switch (config.llmMode) {
    case 'live':
      return live();
    case 'record':
      return new RecordedAnswerProvider('record', config.fixturesDir, config.anthropicModel, live());
    default:
      return new RecordedAnswerProvider('replay', config.fixturesDir, config.anthropicModel);
  }
}
