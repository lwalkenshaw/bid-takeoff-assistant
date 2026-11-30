import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { AnswerResponse, SearchHit, SearchResult } from '@bta/shared';
import { answerQuestion, verifyAnswer } from '../src/answer/answer';
import { buildAnswerMessage } from '../src/answer/prompt';
import { AnthropicAnswerProvider, RecordedAnswerProvider, type AnswerProvider } from '../src/answer/providers';
import { FixtureMissingError, type MessagesClient } from '../src/extraction/providers';

const hit = (page: number, heading: string, text: string): SearchHit => ({
  documentId: 'doc_1', filename: 'spec.pdf', page, section: '07 41 13', heading, text, score: 1, matched: [],
});

const hits = [
  hit(1, '1.3 SUBMITTALS', '1.3 SUBMITTALS. Submit shop drawings showing panel layout.'),
  hit(1, '1.4 WARRANTY', "1.4 WARRANTY. Manufacturer's 20 year finish warranty and installer's 2 year workmanship warranty."),
];

const found = (result: Partial<SearchResult> = {}) => async (): Promise<SearchResult> => ({ mode: 'hybrid', fallbackReason: null, hits, ...result });

const provider = (response: AnswerResponse, calls: unknown[] = []): AnswerProvider => ({
  name: 'test',
  model: 'm',
  answer: async (input) => {
    calls.push(input);
    return response;
  },
});

describe('verifyAnswer', () => {
  it('accepts a quote found in the cited passage', () => {
    const { citations, problems } = verifyAnswer(
      { answered: true, answer: 'The finish warranty is 20 years.', citations: [{ passage: 2, quote: "Manufacturer's 20 year finish warranty" }] },
      hits,
    );
    expect(problems).toEqual([]);
    expect(citations[0]).toMatchObject({ verified: true, page: 1, heading: '1.4 WARRANTY' });
  });

  it('finds the quote in another retrieved passage when the model cites the wrong number', () => {
    const { citations, problems } = verifyAnswer(
      { answered: true, answer: 'The finish warranty is 20 years.', citations: [{ passage: 1, quote: '20 year finish warranty' }] },
      hits,
    );
    expect(problems).toEqual([]);
    expect(citations[0]).toMatchObject({ verified: true, heading: '1.4 WARRANTY' });
  });

  it('flags a quote that is not in any retrieved passage', () => {
    const { citations, problems } = verifyAnswer(
      { answered: true, answer: 'Panels carry a lifetime warranty.', citations: [{ passage: 2, quote: 'lifetime transferable warranty on all panels' }] },
      hits,
    );
    expect(citations[0].verified).toBe(false);
    expect(problems[0]).toMatch(/Quote not found/);
  });

  it('flags a number in the answer that no verified quote contains', () => {
    const { problems } = verifyAnswer(
      { answered: true, answer: 'The finish warranty is 25 years.', citations: [{ passage: 2, quote: '20 year finish warranty' }] },
      hits,
    );
    expect(problems).toEqual(['Number(s) in the answer not found in a verified quote: 25']);
  });

  it('flags an answer with no citation at all', () => {
    const { problems } = verifyAnswer({ answered: true, answer: 'Shop drawings are required.', citations: [] }, hits);
    expect(problems).toEqual(['The answer cites no source.']);
  });

  it('ignores a citation number that points past the passages shown, if the quote is real', () => {
    const { citations } = verifyAnswer(
      { answered: true, answer: 'Submit shop drawings.', citations: [{ passage: 9, quote: 'Submit shop drawings showing panel layout' }] },
      hits,
    );
    expect(citations[0]).toMatchObject({ verified: true, heading: '1.3 SUBMITTALS' });
  });
});

describe('answerQuestion', () => {
  const scope = ['abc'];

  it('returns a verified answer with where it came from', async () => {
    const answer = await answerQuestion('How long is the finish warranty?', {
      search: found(),
      scope,
      provider: provider({ answered: true, answer: '20 years.', citations: [{ passage: 2, quote: '20 year finish warranty' }] }),
    });
    expect(answer).toMatchObject({ status: 'answered', answer: '20 years.', searchMode: 'hybrid', problems: [], promptVersion: 'spec-answer@1' });
    expect(answer.citations).toHaveLength(1);
    expect(answer.hits).toHaveLength(2);
  });

  it('does not call the model when search finds nothing', async () => {
    const calls: unknown[] = [];
    const answer = await answerQuestion('What is the fire rating?', {
      search: found({ hits: [] }),
      scope,
      provider: provider({ answered: true, answer: 'x', citations: [] }, calls),
    });
    expect(answer.status).toBe('not_in_documents');
    expect(calls).toHaveLength(0);
  });

  it('passes on the model saying the passages do not answer the question', async () => {
    const answer = await answerQuestion('What is the fire rating?', {
      search: found(),
      scope,
      provider: provider({ answered: false, answer: '', citations: [] }),
    });
    expect(answer).toMatchObject({ status: 'not_in_documents', answer: null, citations: [] });
  });

  it('marks an answer unverified, with reasons, when its quote is invented', async () => {
    const answer = await answerQuestion('How long is the finish warranty?', {
      search: found(),
      scope,
      provider: provider({ answered: true, answer: '30 years.', citations: [{ passage: 2, quote: '30 year finish warranty' }] }),
    });
    expect(answer.status).toBe('unverified');
    expect(answer.answer).toBe('30 years.');
    expect(answer.problems).toHaveLength(2);
  });
});

describe('answer prompt', () => {
  it('numbers the passages and keeps the question apart from document text', () => {
    const message = buildAnswerMessage('How long is the warranty?', hits);
    expect(message).toContain('<question>How long is the warranty?</question>');
    expect(message).toContain('<passage number="2" file="spec.pdf" page="1" section="07 41 13">');
  });
});

describe('AnthropicAnswerProvider', () => {
  const input = { question: 'q', scope: ['abc'], hits };
  const client = (reply: Partial<Anthropic.Message>) => {
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const c: MessagesClient = {
      messages: {
        create: async (params) => {
          calls.push(params);
          return { stop_reason: 'tool_use', content: [], ...reply } as Anthropic.Message;
        },
      },
    };
    return { c, calls };
  };

  it('asks with the record_answer tool and returns the validated tool input', async () => {
    const response = { answered: true, answer: '20 years.', citations: [{ passage: 2, quote: '20 year finish warranty' }] };
    const { c, calls } = client({ content: [{ type: 'tool_use', id: 't', name: 'record_answer', input: response }] as Anthropic.ContentBlock[] });
    expect(await new AnthropicAnswerProvider('k', 'claude-sonnet-5-5', c).answer(input)).toEqual(response);
    expect(calls[0].tools?.[0]).toMatchObject({ name: 'record_answer' });
    expect(calls[0].tool_choice).toEqual({ type: 'auto' });
    expect(calls[0]).not.toHaveProperty('temperature');
  });

  it('fails loudly on a text reply or a malformed tool call', async () => {
    const text = client({ stop_reason: 'end_turn', content: [{ type: 'text', text: '20 years' }] as Anthropic.ContentBlock[] });
    await expect(new AnthropicAnswerProvider('k', 'm', text.c).answer(input)).rejects.toThrow(/record_answer/);
    const bad = client({ content: [{ type: 'tool_use', id: 't', name: 'record_answer', input: { answer: 'x' } }] as Anthropic.ContentBlock[] });
    await expect(new AnthropicAnswerProvider('k', 'm', bad.c).answer(input)).rejects.toThrow();
  });
});

describe('RecordedAnswerProvider', () => {
  const response: AnswerResponse = { answered: true, answer: '20 years.', citations: [{ passage: 2, quote: '20 year finish warranty' }] };
  const input = { question: 'How long is the finish warranty?', scope: ['bbb', 'aaa'], hits };

  it('records an answer, then replays it without the live provider', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-ans-'));
    const calls: unknown[] = [];
    await new RecordedAnswerProvider('record', dir, 'claude-sonnet-5-5', provider(response, calls)).answer(input);
    expect(calls).toHaveLength(1);

    const replay = new RecordedAnswerProvider('replay', dir, 'claude-sonnet-5-5');
    // Same question with different spacing, case and document order is the same fixture.
    expect(await replay.answer({ ...input, question: '  how long is the finish WARRANTY', scope: ['aaa', 'bbb'] })).toEqual(response);
  });

  it('keys on question, documents, prompt version and model', () => {
    const key = (q: string, s: string[], m: string) => RecordedAnswerProvider.fixtureKey(q, s, m);
    const base = key('How long?', ['a'], 'claude-sonnet-5-5');
    expect(base).toMatch(/^[0-9a-f]{16}\.spec-answer@1\.claude-sonnet-5-5$/);
    expect(key('How wide?', ['a'], 'claude-sonnet-5-5')).not.toBe(base);
    expect(key('How long?', ['b'], 'claude-sonnet-5-5')).not.toBe(base);
    expect(key('How long?', ['a'], 'claude-opus-5-5')).not.toBe(base);
  });

  it('in replay mode, an unrecorded question is an error that says what to do', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-ans-'));
    const replay = new RecordedAnswerProvider('replay', dir, 'claude-sonnet-5-5');
    await expect(replay.answer(input)).rejects.toBeInstanceOf(FixtureMissingError);
    await expect(replay.answer(input)).rejects.toThrow(/LLM_MODE=live/);
  });
});
