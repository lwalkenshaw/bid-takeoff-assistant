import fs from 'node:fs/promises';
import path from 'node:path';
import { normalize } from '../extraction/grounding';
import { searchDocuments, type SearchableDocument } from '../search/spec-search';
import { loadPages, sha256File } from './eval-lib';

interface SearchCase {
  question: string;
  kind?: 'keyword' | 'paraphrase';
  file: string;
  /** Any of these counts as a hit. `file` defaults to the case's file. */
  expect: { file?: string; page: number; text: string }[];
}

interface SearchGolden {
  k: number;
  minRecall: number;
  cases: SearchCase[];
}

export interface SearchCaseResult {
  question: string;
  kind: 'keyword' | 'paraphrase';
  /** 1-based rank of the first correct hit, or null if none in the top k. */
  rank: number | null;
  top: string[];
}

export interface SearchEvalSummary {
  k: number;
  results: SearchCaseResult[];
  keywordRecall: number;
  paraphraseRecall: number;
  /** Mean reciprocal rank over keyword cases: 1 when the right passage is always first. */
  mrr: number;
  passed: boolean;
  minRecall: number;
}

/**
 * Scores spec search against evals/search/questions.json. Uses the same page snapshots as the
 * extraction eval, so it is deterministic and offline. Only keyword cases gate the result.
 */
export async function runSearchEval(repoRoot: string): Promise<SearchEvalSummary> {
  const golden: SearchGolden = JSON.parse(await fs.readFile(path.join(repoRoot, 'evals', 'search', 'questions.json'), 'utf8'));
  const snapshotDir = path.join(repoRoot, 'fixtures', 'pages');

  const docs: SearchableDocument[] = [];
  const files = golden.cases.flatMap((c) => [c.file, ...c.expect.map((e) => e.file ?? c.file)]);
  for (const file of [...new Set(files)]) {
    const pdf = path.join(repoRoot, file);
    const pages = await loadPages(pdf, await sha256File(pdf), snapshotDir, { liveIngest: false, updateSnapshots: false });
    docs.push({ id: file, filename: path.basename(file), pages });
  }

  const results = golden.cases.map((c): SearchCaseResult => {
    const hits = searchDocuments(docs, c.question, golden.k);
    const index = hits.findIndex((h) =>
      c.expect.some(
        (e) => h.documentId === (e.file ?? c.file) && e.page === h.page && normalize(h.text).includes(normalize(e.text)),
      ),
    );
    return {
      question: c.question,
      kind: c.kind ?? 'keyword',
      rank: index >= 0 ? index + 1 : null,
      top: hits.map((h) => `${h.filename} p${h.page}: ${h.heading}`),
    };
  });

  const keyword = results.filter((r) => r.kind === 'keyword');
  const paraphrase = results.filter((r) => r.kind === 'paraphrase');
  const recall = (rs: SearchCaseResult[]) => (rs.length ? rs.filter((r) => r.rank !== null).length / rs.length : 1);
  const keywordRecall = recall(keyword);
  return {
    k: golden.k,
    results,
    keywordRecall,
    paraphraseRecall: recall(paraphrase),
    mrr: keyword.length ? keyword.reduce((a, r) => a + (r.rank ? 1 / r.rank : 0), 0) / keyword.length : 1,
    passed: keywordRecall >= golden.minRecall,
    minRecall: golden.minRecall,
  };
}

export function searchToMarkdown(s: SearchEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = [
    `# Spec search eval: ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Keyword questions: recall@${s.k} ${pct(s.keywordRecall)} (min ${pct(s.minRecall)}) · MRR ${s.mrr.toFixed(2)}`,
    `Paraphrase questions (reported, not gated): recall@${s.k} ${pct(s.paraphraseRecall)}`,
    '',
    '| Question | Kind | Rank of right passage | Top hit |',
    '|---|---|---|---|',
  ];
  for (const r of s.results) {
    lines.push(`| ${r.question} | ${r.kind} | ${r.rank ?? 'not found'} | ${r.top[0] ?? '-'} |`);
  }
  lines.push(
    '',
    'Search matches words, not meaning. Paraphrase misses are the measured case for adding embeddings (hybrid search).',
    '',
  );
  return lines.join('\n');
}
