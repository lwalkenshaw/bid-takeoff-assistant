import fs from 'node:fs/promises';
import path from 'node:path';
import type { AnswerStatus, SpecAnswer } from '@bta/shared';
import { answerQuestion } from '../answer/answer';
import { RecordedAnswerProvider, type AnswerProvider } from '../answer/providers';
import type { Embedder } from '../embeddings/embedder';
import { normalize } from '../extraction/grounding';
import { HybridSearch } from '../search/hybrid-search';
import { InMemoryVectorStore } from '../search/vector-store';
import { evalEmbedder, loadEvalDocuments } from './search-eval';

export interface AnswerCase {
  question: string;
  file: string;
  /** "hybrid" marks a case that only embeddings can retrieve; skipped under keyword search. */
  requires?: 'hybrid';
  expect: {
    status: 'answered' | 'not_in_documents';
    answerIncludes?: string[];
    cite?: { page: number; text: string }[];
  };
}

export interface AnswerGolden {
  minCorrect: number;
  maxWrongAnswers: number;
  cases: AnswerCase[];
}

export type AnswerVerdict =
  | 'correct'
  /** The pipeline declined or flagged the answer when it should have answered: costs time, not trust. */
  | 'missed'
  /** A wrong or unsupported answer that the checks caught and marked unverified. */
  | 'caught'
  /** A wrong answer returned as "answered". This is the one that must never happen. */
  | 'wrong'
  | 'skipped';

export interface AnswerCaseResult {
  question: string;
  file: string;
  expected: AnswerCase['expect']['status'];
  status: AnswerStatus | null;
  verdict: AnswerVerdict;
  answer: string | null;
  detail: string;
}

export interface AnswerEvalSummary {
  searchMode: 'keyword' | 'hybrid';
  hybridSkipped: string | null;
  provider: string;
  model: string;
  /** How many of the replayed answers were written by hand versus recorded from the model. */
  fixtures: { handWritten: number; recorded: number };
  results: AnswerCaseResult[];
  scored: number;
  correct: number;
  wrongAnswers: number;
  passed: boolean;
  thresholds: { minCorrect: number; maxWrongAnswers: number };
}

export async function loadAnswerGolden(repoRoot: string): Promise<AnswerGolden> {
  return JSON.parse(await fs.readFile(path.join(repoRoot, 'evals', 'answers', 'questions.json'), 'utf8'));
}

function judge(c: AnswerCase, a: SpecAnswer): { verdict: AnswerVerdict; detail: string } {
  if (c.expect.status === 'not_in_documents') {
    if (a.status === 'not_in_documents') return { verdict: 'correct', detail: 'Declined, as it should' };
    if (a.status === 'unverified') return { verdict: 'caught', detail: `Answered without support, flagged: ${a.problems.join(' ')}` };
    return { verdict: 'wrong', detail: 'Answered a question the document does not answer' };
  }
  if (a.status === 'not_in_documents') return { verdict: 'missed', detail: 'Declined although the document has the answer' };
  const text = normalize(a.answer ?? '');
  const missing = (c.expect.answerIncludes ?? []).filter((s) => !` ${text} `.includes(` ${normalize(s)} `));
  // A verified quote counts when it comes from a retrieved passage that holds the expected text.
  const expectedHits = a.hits.filter((h) =>
    (c.expect.cite ?? []).some((e) => e.page === h.page && normalize(h.text).includes(normalize(e.text))),
  );
  const cited = a.citations.some(
    (ci) => ci.verified && expectedHits.some((h) => h.page === ci.page && h.heading === ci.heading),
  );
  const valuesRight = missing.length === 0 && cited;
  if (a.status === 'unverified') {
    return { verdict: valuesRight ? 'missed' : 'caught', detail: `Flagged: ${a.problems.join(' ')}` };
  }
  if (!valuesRight) {
    const why = missing.length ? `answer lacks "${missing.join('", "')}"` : 'no verified quote from the expected passage';
    return { verdict: 'wrong', detail: `Returned as answered, but ${why}` };
  }
  return { verdict: 'correct', detail: `Cited p${a.citations.find((ci) => ci.verified)?.page}` };
}

/**
 * Runs the whole retrieval-and-answer pipeline over evals/answers/questions.json: search each
 * document, replay (or call) the model, verify its quotes in code, then compare with what was
 * expected. Fails if too few answers are correct, or if a single wrong answer comes back as "answered".
 */
export async function runAnswerEval(params: {
  repoRoot: string;
  provider: AnswerProvider;
  embedder?: Embedder | null;
  fixturesDir?: string;
}): Promise<AnswerEvalSummary> {
  const golden = await loadAnswerGolden(params.repoRoot);
  const docs = await loadEvalDocuments(params.repoRoot, golden.cases.map((c) => c.file));
  const { embedder, skipped } = await evalEmbedder(params.embedder ?? null);
  const search = new HybridSearch(embedder, new InMemoryVectorStore());
  const fixtures = { handWritten: 0, recorded: 0 };

  const results: AnswerCaseResult[] = [];
  for (const c of golden.cases) {
    const base = { question: c.question, file: path.basename(c.file), expected: c.expect.status };
    if (c.requires === 'hybrid' && !embedder) {
      results.push({ ...base, status: null, verdict: 'skipped', answer: null, detail: 'Needs embeddings to retrieve the passage' });
      continue;
    }
    const doc = docs.find((d) => d.id === c.file)!;
    const scope = [doc.sha256.slice(0, 16)];
    const answer = await answerQuestion(c.question, {
      search: async (q) => {
        const result = await search.search([doc], q, 5);
        if (embedder && result.mode !== 'hybrid') throw new Error(`Hybrid search fell back for "${q}": ${result.fallbackReason}`);
        return result;
      },
      provider: params.provider,
      scope,
    });
    if (params.fixturesDir && answer.hits.length) {
      const file = RecordedAnswerProvider.fixturePath(params.fixturesDir, c.question, scope, params.provider.model);
      const fixture = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
      if (fixture) fixtures[fixture.handWritten ? 'handWritten' : 'recorded']++;
    }
    results.push({ ...base, status: answer.status, answer: answer.answer, ...judge(c, answer) });
  }

  const scoredResults = results.filter((r) => r.verdict !== 'skipped');
  const correct = scoredResults.filter((r) => r.verdict === 'correct').length;
  const wrongAnswers = scoredResults.filter((r) => r.verdict === 'wrong').length;
  return {
    searchMode: embedder ? 'hybrid' : 'keyword',
    hybridSkipped: skipped,
    provider: params.provider.name,
    model: params.provider.model,
    fixtures,
    results,
    scored: scoredResults.length,
    correct,
    wrongAnswers,
    passed: scoredResults.length > 0 && correct / scoredResults.length >= golden.minCorrect && wrongAnswers <= golden.maxWrongAnswers,
    thresholds: { minCorrect: golden.minCorrect, maxWrongAnswers: golden.maxWrongAnswers },
  };
}

export function answersToMarkdown(s: AnswerEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = [
    `# Answer eval: ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Correct: ${s.correct}/${s.scored} (${pct(s.scored ? s.correct / s.scored : 0)}, min ${pct(s.thresholds.minCorrect)}) · ` +
      `Wrong answers returned as answered: ${s.wrongAnswers} (max ${s.thresholds.maxWrongAnswers})`,
    `Retrieval: ${s.searchMode}${s.hybridSkipped ? ` (hybrid not available: ${s.hybridSkipped})` : ''} · Model: ${s.model} via ${s.provider}`,
  ];
  if (s.fixtures.handWritten) {
    lines.push(
      '',
      `**${s.fixtures.handWritten} of the replayed answers are hand-written seeds, not model output.** They prove the ` +
        'pipeline and its checks, not the model. Record real answers with `npm run record:cc` (or LLM_MODE=record) and run this again.',
    );
  }
  lines.push('', '| Question | Document | Expected | Got | Verdict | Detail |', '|---|---|---|---|---|---|');
  for (const r of s.results) {
    lines.push(`| ${r.question} | ${r.file} | ${r.expected} | ${r.status ?? '-'} | ${r.verdict} | ${r.detail} |`);
  }
  lines.push(
    '',
    'Verdicts: correct; missed (declined or flagged a good answer: costs time); caught (a bad answer, flagged as unverified); ' +
      'wrong (a bad answer returned as answered: must be 0); skipped (needs embeddings).',
    '',
  );
  return lines.join('\n');
}
