/**
 * Runs the extraction pipeline over the golden documents and scores it.
 *
 *   npm run eval                      replay recorded LLM responses (default, free, deterministic)
 *   LLM_MODE=live npm run eval        call the real model
 *   npm run eval -- --live-ingest     re-run OCR instead of using page snapshots
 *   npm run eval -- --update-snapshots
 *
 * Exits non-zero if recall drops below the threshold or any wrong item slips through unflagged,
 * so it can gate CI or a prompt change.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT_DIR, loadConfig, loadEnvFile } from '../config';
import { createProvider } from '../extraction/providers';
import { runEval, toMarkdown } from './eval-lib';

async function main() {
  loadEnvFile();
  const args = new Set(process.argv.slice(2));
  const config = loadConfig();
  const summary = await runEval({
    repoRoot: REPO_ROOT_DIR,
    provider: createProvider(config),
    validation: { ocrLowConfidence: config.ocrLowConfidence, modelLowConfidence: config.modelLowConfidence },
    liveIngest: args.has('--live-ingest'),
    updateSnapshots: args.has('--update-snapshots'),
  });
  const md = toMarkdown(summary);
  const outDir = path.join(REPO_ROOT_DIR, 'evals');
  await fs.writeFile(path.join(outDir, 'report.md'), md);
  await fs.writeFile(path.join(outDir, 'report.json'), JSON.stringify(summary, null, 2));
  console.log(md);
  process.exit(summary.passed ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
