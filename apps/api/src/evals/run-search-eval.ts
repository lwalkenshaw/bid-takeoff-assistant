/**
 * Scores spec search against evals/search/questions.json and writes evals/search-report.md.
 *
 *   npm run eval:search                          keyword, plus hybrid from recorded vectors
 *   EMBEDDINGS_MODE=live npm run eval:search     hybrid with live embedding calls (needs a key)
 *
 * Exits non-zero if keyword recall drops below its threshold in either mode, or hybrid misses
 * its paraphrase threshold, so it gates CI.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT_DIR, loadConfig, loadEnvFile } from '../config';
import { createEmbedder } from '../embeddings/embedder';
import { runSearchEval, searchToMarkdown } from './search-eval';

async function main() {
  loadEnvFile();
  const summary = await runSearchEval(REPO_ROOT_DIR, { embedder: createEmbedder(loadConfig()) });
  const md = searchToMarkdown(summary);
  await fs.writeFile(path.join(REPO_ROOT_DIR, 'evals', 'search-report.md'), md);
  console.log(md);
  process.exit(summary.passed ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
