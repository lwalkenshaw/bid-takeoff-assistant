import fs from 'node:fs/promises';
import path from 'node:path';
import type { SearchHit } from '@bta/shared';
import { RecordedEmbedder, type Embedder } from '../embeddings/embedder';
import { normalize } from '../extraction/grounding';
import { HybridSearch } from '../search/hybrid-search';
import { searchDocuments, type SearchableDocument } from '../search/spec-search';
import { InMemoryVectorStore } from '../search/vector-store';
import { loadPages, sha256File } from './eval-lib';

interface Expectation {
  file?: string;
  page: number;
  text: string;
}

interface SearchCase {
  question: string;
  kind?: 'keyword' | 'paraphrase';
  file: string;
  /** Any of these counts as a hit. `file` defaults to the case's file. */
  expect: Expectation[];
}

interface SearchGolden {
  k: number;
  minRecall: number;
  /** Paraphrase recall that hybrid search must reach. Only applied when embeddings are recorded. */
  minParaphraseRecall: number;
  cases: SearchCase[];
}

export interface SearchCaseResult {
  question: string;
  kind: 'keyword' | 'paraphrase';
  /** 1-based rank of the first correct hit from keyword search, or null if none in the top k. */
  rank: number | null;
  /** Same, from hybrid search. Null when hybrid was not measured or missed. */
  hybridRank: number | null;
  /** Cosine similarity of the correct passage, when hybrid search found it through the vector list. */
  similarity: number | null;
  top: string[];
  hybridTop: string[];
}

export interface ModeScore {
  keywordRecall: number;
  paraphraseRecall: number;
  /** Mean reciprocal rank over keyword cases: 1 when the right passage is always first. */
  mrr: number;
}

export interface SearchEvalSummary extends ModeScore {
  k: number;
  results: SearchCaseResult[];
  /** Scores for hybrid search, or null when no embeddings were available to measure it. */
  hybrid: (ModeScore & { model: string; lowestCorrectSimilarity: number | null }) | null;
  /** Why hybrid was not measured, in plain words. */
  hybridSkipped: string | null;
  passed: boolean;
  minRecall: number;
  minParaphraseRecall: number;
}

/** Loads the page text of every document the eval questions refer to, from snapshots. */
export async function loadEvalDocuments(repoRoot: string, files: string[]): Promise<(SearchableDocument & { sha256: string })[]> {
  const snapshotDir = path.join(repoRoot, 'fixtures', 'pages');
  const docs: (SearchableDocument & { sha256: string })[] = [];
  for (const file of [...new Set(files)]) {
    const pdf = path.join(repoRoot, file);
    const sha256 = await sha256File(pdf);
    const pages = await loadPages(pdf, sha256, snapshotDir, { liveIngest: false, updateSnapshots: false });
    docs.push({ id: file, filename: path.basename(file), pages, sha256 });
  }
  return docs;
}

/**
 * The embedder an eval should use, or the reason there is none. In replay mode with nothing
 * recorded for the configured model, hybrid search is reported as not measured instead of
 * failing: a fresh clone must still pass CI on keyword search alone.
 */
export async function evalEmbedder(embedder: Embedder | null): Promise<{ embedder: Embedder | null; skipped: string | null }> {
  if (!embedder) return { embedder: null, skipped: 'EMBEDDINGS_MODE=off' };
  if (embedder instanceof RecordedEmbedder && embedder.name.startsWith('replay') && !(await embedder.hasRecordings())) {
    return {
      embedder: null,
      skipped: `no recorded embeddings for ${embedder.model} (${embedder.dimensions}d). Record them with \`npm run record:embeddings\``,
    };
  }
  return { embedder, skipped: null };
}

const recall = (ranks: (number | null)[]) => (ranks.length ? ranks.filter((r) => r !== null).length / ranks.length : 1);
const mrr = (ranks: (number | null)[]) => (ranks.length ? ranks.reduce<number>((a, r) => a + (r ? 1 / r : 0), 0) / ranks.length : 1);

/**
 * Scores spec search against evals/search/questions.json, twice: keyword only, and hybrid
 * (keyword plus embeddings) when an embedder is given. Uses page snapshots and, in replay mode,
 * recorded vectors, so it is deterministic and offline.
 *
 * Gates: keyword recall must hold in both modes (adding embeddings must not cost exact matches),
 * and hybrid must reach the paraphrase threshold.
 */
export async function runSearchEval(repoRoot: string, options: { embedder?: Embedder | null } = {}): Promise<SearchEvalSummary> {
  const golden: SearchGolden = JSON.parse(await fs.readFile(path.join(repoRoot, 'evals', 'search', 'questions.json'), 'utf8'));
  const docs = await loadEvalDocuments(
    repoRoot,
    golden.cases.flatMap((c) => [c.file, ...c.expect.map((e) => e.file ?? c.file)]),
  );
  const { embedder, skipped } = await evalEmbedder(options.embedder ?? null);
  const hybridSearch = embedder ? new HybridSearch(embedder, new InMemoryVectorStore()) : null;

  const results: SearchCaseResult[] = [];
  for (const c of golden.cases) {
    const isRight = (h: SearchHit) =>
      c.expect.some(
        (e) => h.documentId === (e.file ?? c.file) && e.page === h.page && normalize(h.text).includes(normalize(e.text)),
      );
    const describe = (hits: SearchHit[]) => hits.map((h) => `${h.filename} p${h.page}: ${h.heading}`);
    const hits = searchDocuments(docs, c.question, golden.k);
    const index = hits.findIndex(isRight);

    let hybridHits: SearchHit[] = [];
    if (hybridSearch) {
      const result = await hybridSearch.search(docs, c.question, golden.k);
      // A fallback here means the recordings are stale (text changed since recording). Fail loudly.
      if (result.mode !== 'hybrid') throw new Error(`Hybrid search fell back for "${c.question}": ${result.fallbackReason}`);
      hybridHits = result.hits;
    }
    const hybridIndex = hybridHits.findIndex(isRight);
    results.push({
      question: c.question,
      kind: c.kind ?? 'keyword',
      rank: index >= 0 ? index + 1 : null,
      hybridRank: hybridIndex >= 0 ? hybridIndex + 1 : null,
      similarity: hybridIndex >= 0 ? hybridHits[hybridIndex].retrieval?.similarity ?? null : null,
      top: describe(hits),
      hybridTop: describe(hybridHits),
    });
  }

  const keyword = results.filter((r) => r.kind === 'keyword');
  const paraphrase = results.filter((r) => r.kind === 'paraphrase');
  const keywordScore: ModeScore = {
    keywordRecall: recall(keyword.map((r) => r.rank)),
    paraphraseRecall: recall(paraphrase.map((r) => r.rank)),
    mrr: mrr(keyword.map((r) => r.rank)),
  };
  const similarities = results.map((r) => r.similarity).filter((s): s is number => s !== null);
  const hybrid = embedder
    ? {
        model: embedder.model,
        keywordRecall: recall(keyword.map((r) => r.hybridRank)),
        paraphraseRecall: recall(paraphrase.map((r) => r.hybridRank)),
        mrr: mrr(keyword.map((r) => r.hybridRank)),
        lowestCorrectSimilarity: similarities.length ? Math.min(...similarities) : null,
      }
    : null;

  return {
    k: golden.k,
    results,
    ...keywordScore,
    hybrid,
    hybridSkipped: skipped,
    passed:
      keywordScore.keywordRecall >= golden.minRecall &&
      (!hybrid || (hybrid.keywordRecall >= golden.minRecall && hybrid.paraphraseRecall >= golden.minParaphraseRecall)),
    minRecall: golden.minRecall,
    minParaphraseRecall: golden.minParaphraseRecall,
  };
}

export function searchToMarkdown(s: SearchEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = [
    `# Spec search eval: ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `| Search | Keyword questions recall@${s.k} | MRR | Paraphrase questions recall@${s.k} |`,
    '|---|---|---|---|',
    `| Keyword only (BM25) | ${pct(s.keywordRecall)} (min ${pct(s.minRecall)}) | ${s.mrr.toFixed(2)} | ${pct(s.paraphraseRecall)} (not gated) |`,
  ];
  if (s.hybrid) {
    lines.push(
      `| Hybrid (BM25 + ${s.hybrid.model}) | ${pct(s.hybrid.keywordRecall)} (min ${pct(s.minRecall)}) | ${s.hybrid.mrr.toFixed(2)} | ${pct(s.hybrid.paraphraseRecall)} (min ${pct(s.minParaphraseRecall)}) |`,
    );
  } else {
    lines.push(`| Hybrid | not measured | - | not measured |`);
  }
  lines.push('');
  if (!s.hybrid) lines.push(`Hybrid search was not measured: ${s.hybridSkipped}.`, '');

  lines.push('| Question | Kind | Keyword rank | Hybrid rank | Similarity | Top keyword hit |', '|---|---|---|---|---|---|');
  for (const r of s.results) {
    const hybridRank = s.hybrid ? r.hybridRank ?? 'not found' : '-';
    lines.push(
      `| ${r.question} | ${r.kind} | ${r.rank ?? 'not found'} | ${hybridRank} | ${r.similarity ?? '-'} | ${r.top[0] ?? '-'} |`,
    );
  }
  lines.push(
    '',
    'Keyword search matches words, not meaning, so it misses paraphrases ("guarantee" for "warranty"). ' +
      'Hybrid search adds embeddings and merges the two rankings by reciprocal rank fusion.',
  );
  if (s.hybrid?.lowestCorrectSimilarity != null) {
    lines.push(
      '',
      `Lowest similarity of a correct passage: ${s.hybrid.lowestCorrectSimilarity}. ` +
        'Keep VECTOR_MIN_SIMILARITY below this, or the floor will cut correct results.',
    );
  }
  lines.push('');
  return lines.join('\n');
}
