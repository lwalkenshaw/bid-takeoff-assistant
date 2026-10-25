/**
 * Scores spec search against evals/search/questions.json and writes evals/search-report.md.
 *
 *   npm run eval:search
 *
 * Exits non-zero if recall on keyword questions drops below the threshold, so it gates CI.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT_DIR } from '../config';
import { runSearchEval, searchToMarkdown } from './search-eval';

async function main() {
  const summary = await runSearchEval(REPO_ROOT_DIR);
  const md = searchToMarkdown(summary);
  await fs.writeFile(path.join(REPO_ROOT_DIR, 'evals', 'search-report.md'), md);
  console.log(md);
  process.exit(summary.passed ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
