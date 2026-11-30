/**
 * Records the embeddings the evals and the demo replay: every passage of the golden documents
 * and every eval question. Needs the embedding provider's API key (VOYAGE_API_KEY by default).
 *
 *   npm run record:embeddings
 *   npm run record:embeddings -- --dry-run   # count what would be embedded, no key needed
 *   npm run record:embeddings -- --fresh     # discard the existing recording first
 *
 * Only missing texts are sent, so re-running after adding a question is cheap. Commit the file
 * it writes: CI replays it and never calls the provider.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT_DIR, loadConfig, loadEnvFile } from '../config';
import { RecordedEmbedder, createEmbedder } from '../embeddings/embedder';
import { chunkDocument } from '../search/spec-search';
import { loadAnswerGolden } from './answer-eval';
import { loadEvalDocuments } from './search-eval';

async function main() {
  loadEnvFile();
  const args = new Set(process.argv.slice(2));
  const searchGolden = JSON.parse(await fs.readFile(path.join(REPO_ROOT_DIR, 'evals', 'search', 'questions.json'), 'utf8')) as {
    cases: { question: string; file: string; expect: { file?: string }[] }[];
  };
  const answerGolden = await loadAnswerGolden(REPO_ROOT_DIR);

  const files = [
    ...searchGolden.cases.flatMap((c) => [c.file, ...c.expect.map((e) => e.file ?? c.file)]),
    ...answerGolden.cases.map((c) => c.file),
  ];
  const docs = await loadEvalDocuments(REPO_ROOT_DIR, files);
  const passages = [...new Set(docs.flatMap(chunkDocument).map((p) => p.text))];
  const questions = [...new Set([...searchGolden.cases, ...answerGolden.cases].map((c) => c.question))];
  console.log(`${docs.length} document(s): ${passages.length} passage(s), ${questions.length} question(s)`);
  if (args.has('--dry-run')) return;

  const config = loadConfig({ ...process.env, EMBEDDINGS_MODE: 'record' });
  const file = RecordedEmbedder.fixtureFile(config.fixturesDir, config.embeddingsModel, config.embeddingsDimensions);
  if (args.has('--fresh')) await fs.rm(file, { force: true });

  const embedder = createEmbedder(config)!;
  await embedder.embed(passages, 'document');
  await embedder.embed(questions, 'query');
  console.log(
    `Recorded with ${config.embeddingsProvider} ${config.embeddingsModel} (${config.embeddingsDimensions}d) -> ${path.relative(REPO_ROOT_DIR, file)}`,
  );
  console.log('Next: `npm run eval:search` to measure hybrid search, then commit the fixture.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
