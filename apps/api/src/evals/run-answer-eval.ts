/**
 * Runs search, answer and verification over evals/answers/questions.json and writes
 * evals/answers-report.md.
 *
 *   npm run eval:answers                    replay recorded answers (default, free, deterministic)
 *   LLM_MODE=live npm run eval:answers      ask the real model
 *
 * Exits non-zero if too few answers are correct or any wrong answer is returned as answered.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT_DIR, loadConfig, loadEnvFile } from '../config';
import { createAnswerProvider } from '../answer/providers';
import { createEmbedder } from '../embeddings/embedder';
import { answersToMarkdown, runAnswerEval } from './answer-eval';

async function main() {
  loadEnvFile();
  const config = loadConfig();
  const summary = await runAnswerEval({
    repoRoot: REPO_ROOT_DIR,
    provider: createAnswerProvider(config),
    embedder: createEmbedder(config),
    fixturesDir: config.llmMode === 'live' ? undefined : config.fixturesDir,
  });
  const md = answersToMarkdown(summary);
  await fs.writeFile(path.join(REPO_ROOT_DIR, 'evals', 'answers-report.md'), md);
  console.log(md);
  process.exit(summary.passed ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
