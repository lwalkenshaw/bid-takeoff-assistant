import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnswerResponse } from '@bta/shared';
import { RecordedAnswerProvider, type AnswerInput, type AnswerProvider } from '../src/answer/providers';
import { answersToMarkdown, runAnswerEval } from '../src/evals/answer-eval';
import { FakeEmbedder } from './helpers/fake-embedder';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const fixtures = (dir: string) => path.join(repoRoot, dir);
const replay = (dir: string) => new RecordedAnswerProvider('replay', fixtures(dir), 'claude-sonnet-5-5');

/**
 * Regression gates for the retrieve, answer, verify pipeline. Replay only: deterministic,
 * offline and free.
 */
describe('answer eval (replay)', () => {
  it('answers the golden questions with verified quotes and declines the unanswerable ones', async () => {
    const summary = await runAnswerEval({ repoRoot, provider: replay('fixtures'), fixturesDir: fixtures('fixtures') });
    expect(summary.wrongAnswers).toBe(0);
    expect(summary.passed).toBe(true);
    expect(summary.results.filter((r) => r.expected === 'not_in_documents').every((r) => r.status === 'not_in_documents')).toBe(true);
  });

  it('skips the case only embeddings can retrieve, and says so', async () => {
    const summary = await runAnswerEval({ repoRoot, provider: replay('fixtures') });
    expect(summary.searchMode).toBe('keyword');
    expect(summary.results.find((r) => r.question === 'How long is the guarantee?')).toMatchObject({ verdict: 'skipped' });
    expect(answersToMarkdown(summary)).toContain('Needs embeddings to retrieve the passage');
  });

  it('catches every seeded model mistake: none comes back as answered', async () => {
    // fixtures/seeded holds deliberate mistakes: a wrong number, an invented quote, and an
    // answer to a question the document does not cover. This pins what the checks do with them.
    const summary = await runAnswerEval({ repoRoot, provider: replay('fixtures/seeded'), fixturesDir: fixtures('fixtures/seeded') });
    const verdict = (q: string) => summary.results.find((r) => r.question === q)!;

    expect(summary.wrongAnswers).toBe(0);
    expect(verdict('How long is the finish warranty?')).toMatchObject({ status: 'unverified', verdict: 'caught' });
    expect(verdict('How long is the finish warranty?').detail).toMatch(/25/);
    expect(verdict('What gauge are the standing seam roof panels?')).toMatchObject({ status: 'unverified', verdict: 'caught' });
    expect(verdict('What is the fire rating of the roof panels?')).toMatchObject({ status: 'unverified', verdict: 'caught' });
    expect(summary.results.filter((r) => r.verdict === 'caught')).toHaveLength(3);
  });

  it('fails when a wrong answer is returned as answered', async () => {
    // A model that answers everything with a real quote from the first passage it was shown.
    const confident: AnswerProvider = {
      name: 'test',
      model: 'm',
      answer: async (input: AnswerInput): Promise<AnswerResponse> => ({
        answered: true,
        answer: 'Yes.',
        citations: [{ passage: 1, quote: input.hits[0].text.split('\n')[0].slice(0, 60) }],
      }),
    };
    const summary = await runAnswerEval({ repoRoot, provider: confident });
    expect(summary.wrongAnswers).toBeGreaterThan(0);
    expect(summary.passed).toBe(false);
  });

  it('with embeddings, runs the paraphrase case end to end', async () => {
    const warranty: AnswerProvider = {
      name: 'test',
      model: 'm',
      answer: async (input) => {
        const i = input.hits.findIndex((h) => h.text.includes('20 year finish warranty'));
        return i < 0
          ? { answered: false, answer: '', citations: [] }
          : { answered: true, answer: 'The finish warranty is 20 years.', citations: [{ passage: i + 1, quote: "Manufacturer's 20 year finish warranty" }] };
      },
    };
    const summary = await runAnswerEval({ repoRoot, provider: warranty, embedder: new FakeEmbedder(256) });
    expect(summary.searchMode).toBe('hybrid');
    expect(summary.results.find((r) => r.question === 'How long is the guarantee?')).toMatchObject({ status: 'answered', verdict: 'correct' });
  });
});
