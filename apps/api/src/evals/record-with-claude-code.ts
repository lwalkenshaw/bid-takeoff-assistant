/**
 * Records extraction and answer fixtures using Claude Code's headless mode (`claude -p`) instead of the API.
 *
 * Why: lets you record real Claude responses with a Claude subscription and no API key. It sends
 * the same system prompt and the same page text as AnthropicProvider, so replay, the eval and the
 * demo behave exactly as they would with API-recorded fixtures.
 *
 * Differences from the API path, worth being upfront about:
 *  - Claude Code returns text, not a tool call, so the prompt asks for bare JSON and the
 *    result is parsed and validated with the same zod schema. A response that doesn't parse fails
 *    loudly; nothing is patched up.
 *  - Temperature can't be set, so re-recording may give slightly different output.
 *  - Fixtures are marked "recordedVia": "claude-code".
 *  - This is for personal development and demos. A production deployment should call the API.
 *
 * Usage (from the repo root, with Claude Code installed and logged in):
 *   npm run record:cc                      # extraction for all golden documents, then the answer eval questions
 *   npm run record:cc -- --only answers    # or --only extraction
 *   npm run record:cc -- --model opus
 *   npm run record:cc -- --dry-run         # print the prompt sizes, don't call Claude
 *
 * Answers are recorded against whatever retrieval the evals will use: hybrid if embeddings have
 * been recorded (`npm run record:embeddings` first), keyword otherwise.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  AnswerResponseSchema,
  ExtractionResponseSchema,
  ExtractedItemSchema,
  PROMPT_VERSION,
  type AnswerResponse,
  type ExtractionResponse,
} from '@bta/shared';
import { REPO_ROOT_DIR, loadConfig, loadEnvFile } from '../config';
import { ANSWER_SYSTEM_PROMPT, buildAnswerMessage } from '../answer/prompt';
import { RecordedAnswerProvider, writeAnswerFixture } from '../answer/providers';
import { createEmbedder } from '../embeddings/embedder';
import { RecordedProvider } from '../extraction/providers';
import { SYSTEM_PROMPT, buildUserMessage } from '../extraction/prompt';
import { HybridSearch } from '../search/hybrid-search';
import { InMemoryVectorStore } from '../search/vector-store';
import { loadAnswerGolden } from './answer-eval';
import { loadGolden, loadPages, sha256File } from './eval-lib';
import { evalEmbedder, loadEvalDocuments } from './search-eval';

const OutputSchema = z.object({ items: z.array(ExtractedItemSchema), notes: z.array(z.string()) });

function systemPromptForCli(): string {
  const schema = JSON.stringify(z.toJSONSchema(OutputSchema), null, 2);
  // Same rules as the API prompt; only the output instruction differs (JSON text instead of a tool call).
  return SYSTEM_PROMPT.replace(
    'Record the result with the record_takeoff tool.',
    'Respond with ONLY a JSON object matching this JSON Schema. No prose, no markdown fences.\n\n' + schema,
  );
}

/** Same rules as the API answer prompt; only the output instruction differs (JSON text instead of a tool call). */
export function answerSystemPromptForCli(): string {
  const schema = JSON.stringify(z.toJSONSchema(AnswerResponseSchema), null, 2);
  const toolLine = 'Record the result with the record_answer tool.';
  if (!ANSWER_SYSTEM_PROMPT.includes(toolLine)) throw new Error('Answer prompt no longer ends with the tool instruction');
  return ANSWER_SYSTEM_PROMPT.replace(
    toolLine,
    'Respond with ONLY a JSON object matching this JSON Schema. No prose, no markdown fences.\n\n' + schema,
  );
}

/** Pulls the JSON object out of the model's text, tolerating stray code fences. */
export function parseModelJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`No JSON object in model output: ${text.slice(0, 200)}`);
  return JSON.parse(cleaned.slice(start, end + 1));
}

interface CliResult {
  text: string;
  model: string | null;
  costUsd: number | null;
}

/** Parses `claude -p --output-format json` output. Accepts structured_output if a future version provides it. */
export function parseCliOutput(stdout: string): CliResult {
  const out = JSON.parse(stdout);
  if (out.is_error || out.subtype === 'error') throw new Error(`Claude Code reported an error: ${out.result ?? stdout}`);
  const text = out.structured_output ? JSON.stringify(out.structured_output) : out.result;
  if (typeof text !== 'string') throw new Error('Unexpected Claude Code output: no "result" field');
  const models = out.modelUsage ? Object.keys(out.modelUsage) : [];
  return { text, model: models[0] ?? null, costUsd: typeof out.total_cost_usd === 'number' ? out.total_cost_usd : null };
}

/**
 * The hand-written seed fixtures demonstrate the guardrails catching bad output. Before
 * overwriting one, keep a copy in fixtures/seeded/llm. Replay it any time with FIXTURES_DIR=fixtures/seeded.
 */
async function keepSeededCopy(file: string): Promise<void> {
  let existing: { handWritten?: boolean };
  try {
    existing = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return;
  }
  if (!existing.handWritten) return;
  const dir = path.join(REPO_ROOT_DIR, 'fixtures', 'seeded', 'llm');
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, path.basename(file));
  await fs.copyFile(file, target).catch(() => {});
  console.log(`  kept the hand-written seed at ${path.relative(REPO_ROOT_DIR, target)}`);
}

function runClaude(args: string[], stdin: string): Promise<string> {
  const isWindows = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    // On Windows `claude` is a .cmd shim, which needs a shell to launch.
    const child = spawn('claude', args, { shell: isWindows });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err: any) =>
      reject(err?.code === 'ENOENT' ? new Error('Claude Code CLI ("claude") not found on PATH') : err),
    );
    child.on('close', (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(`claude exited with ${code}: ${stderr || stdout}`)),
    );
    child.stdin.end(stdin);
  });
}

interface RunOptions {
  cliModel: string;
  dryRun: boolean;
  /** Fixtures are keyed by the configured model so the API replays them without extra config. */
  fixtureModel: string;
  tmp: string;
}

function cliArgs(cliModel: string, promptFile: string): string[] {
  return [
    '-p',
    '--output-format', 'json',
    '--model', cliModel,
    '--system-prompt-file', promptFile,
    // No tools: this is pure reading, it must not touch files or run commands.
    '--tools', process.platform === 'win32' ? '""' : '',
  ];
}

async function recordExtraction(o: RunOptions): Promise<void> {
  const promptFile = path.join(o.tmp, 'extract-system-prompt.txt');
  await fs.writeFile(promptFile, systemPromptForCli());

  const cases = await loadGolden(path.join(REPO_ROOT_DIR, 'evals', 'golden'));
  for (const c of cases) {
    const pdf = path.join(REPO_ROOT_DIR, c.file);
    const sha = await sha256File(pdf);
    const pages = await loadPages(pdf, sha, path.join(REPO_ROOT_DIR, 'fixtures', 'pages'), {
      liveIngest: false,
      updateSnapshots: false,
    });
    const userMessage = buildUserMessage(pages);
    console.log(`\n${c.name}: ${pages.length} page(s), ${userMessage.length} chars`);
    if (o.dryRun) continue;

    const started = Date.now();
    const cli = parseCliOutput(await runClaude(cliArgs(o.cliModel, promptFile), userMessage));
    const response: ExtractionResponse = ExtractionResponseSchema.parse(parseModelJson(cli.text));

    const file = path.join(REPO_ROOT_DIR, 'fixtures', 'llm', `${RecordedProvider.fixtureKey(sha, o.fixtureModel)}.json`);
    await keepSeededCopy(file);
    await fs.writeFile(
      file,
      JSON.stringify(
        {
          key: RecordedProvider.fixtureKey(sha, o.fixtureModel),
          documentSha256: sha,
          model: o.fixtureModel,
          promptVersion: PROMPT_VERSION,
          recordedAt: new Date().toISOString(),
          handWritten: false,
          recordedVia: 'claude-code',
          cliModel: cli.model ?? o.cliModel,
          durationMs: Date.now() - started,
          costUsdReported: cli.costUsd,
          response,
        },
        null,
        2,
      ),
    );
    console.log(`  ${response.items.length} item(s) recorded with ${cli.model ?? o.cliModel} -> ${path.relative(REPO_ROOT_DIR, file)}`);
  }
}

/**
 * Records an answer for every question in evals/answers/questions.json. Retrieval runs first,
 * exactly as the answer eval runs it, so the model is shown the passages the eval will show it.
 */
async function recordAnswers(o: RunOptions): Promise<void> {
  const promptFile = path.join(o.tmp, 'answer-system-prompt.txt');
  await fs.writeFile(promptFile, answerSystemPromptForCli());

  const golden = await loadAnswerGolden(REPO_ROOT_DIR);
  const docs = await loadEvalDocuments(REPO_ROOT_DIR, golden.cases.map((c) => c.file));
  const config = loadConfig({ ...process.env, LLM_MODE: 'replay' });
  const { embedder, skipped } = await evalEmbedder(createEmbedder(config));
  const search = new HybridSearch(embedder, new InMemoryVectorStore());
  console.log(`\nAnswers: retrieval is ${embedder ? `hybrid (${embedder.model})` : `keyword only (${skipped})`}`);

  for (const c of golden.cases) {
    if (c.requires === 'hybrid' && !embedder) {
      console.log(`  skipped, needs embeddings: ${c.question}`);
      continue;
    }
    const doc = docs.find((d) => d.id === c.file)!;
    const scope = [doc.sha256.slice(0, 16)];
    const { hits } = await search.search([doc], c.question, 5);
    if (!hits.length) {
      console.log(`  nothing retrieved, no model call needed: ${c.question}`);
      continue;
    }
    const userMessage = buildAnswerMessage(c.question, hits);
    console.log(`  ${c.question} (${hits.length} passage(s), ${userMessage.length} chars)`);
    if (o.dryRun) continue;

    const started = Date.now();
    const cli = parseCliOutput(await runClaude(cliArgs(o.cliModel, promptFile), userMessage));
    const response: AnswerResponse = AnswerResponseSchema.parse(parseModelJson(cli.text));
    const file = RecordedAnswerProvider.fixturePath(path.join(REPO_ROOT_DIR, 'fixtures'), c.question, scope, o.fixtureModel);
    await writeAnswerFixture(file, { question: c.question, scope, hits }, o.fixtureModel, response, {
      handWritten: false,
      recordedVia: 'claude-code',
      cliModel: cli.model ?? o.cliModel,
      retrieval: embedder ? `hybrid:${embedder.model}` : 'keyword',
      durationMs: Date.now() - started,
      costUsdReported: cli.costUsd,
    });
    console.log(`    ${response.answered ? 'answered' : 'not in documents'} -> ${path.relative(REPO_ROOT_DIR, file)}`);
  }
}

async function main() {
  loadEnvFile();
  const argv = process.argv.slice(2);
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const only = flag('--only');
  if (only && only !== 'extraction' && only !== 'answers') throw new Error('--only must be extraction or answers');
  const dryRun = argv.includes('--dry-run');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-cc-'));
  const options: RunOptions = {
    cliModel: flag('--model') ?? 'sonnet',
    dryRun,
    fixtureModel: loadConfig({ ...process.env, LLM_MODE: 'replay' }).anthropicModel,
    tmp,
  };
  try {
    if (only !== 'answers') await recordExtraction(options);
    if (only !== 'extraction') await recordAnswers(options);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  if (!dryRun) console.log('\nDone. Run `npm run eval` and `npm run eval:answers` to score the new fixtures.');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
