/**
 * Retrieval-augmented answering: search, ask the model, then verify in code.
 *
 * The same rule as the takeoff extraction: the model proposes, code verifies. An answer is only
 * returned as "answered" when every quote it cites is found in a passage that was retrieved, and
 * every number in the answer appears in one of those quotes. Anything else is "unverified", and
 * the estimator sees why. No second model judges the first.
 */
import {
  ANSWER_PROMPT_VERSION,
  type AnswerResponse,
  type SearchHit,
  type SearchResult,
  type SpecAnswer,
  type VerifiedCitation,
} from '@bta/shared';
import { quoteSupport } from '../extraction/grounding';
import type { AnswerProvider } from './providers';

/** Share of a quote's words that must be found, in order, in the passage. Same bar as takeoff grounding. */
const QUOTE_SUPPORT_THRESHOLD = 0.9;

const numbersIn = (text: string) => (text.match(/\d[\d.,]*\d|\d/g) ?? []).map((n) => n.replace(/,/g, ''));

/** Checks the model's citations against the passages it was shown. Pure, so it is easy to test. */
export function verifyAnswer(
  response: AnswerResponse,
  hits: SearchHit[],
): { citations: VerifiedCitation[]; problems: string[] } {
  const problems: string[] = [];
  const citations = response.citations.map((c): VerifiedCitation => {
    const cited = hits[c.passage - 1];
    // Prefer the passage the model named, but accept the quote from any retrieved passage: the
    // numbering is the model's bookkeeping, the quote being real is what matters.
    const source =
      cited && quoteSupport(c.quote, cited.text) >= QUOTE_SUPPORT_THRESHOLD
        ? cited
        : hits.find((h) => quoteSupport(c.quote, h.text) >= QUOTE_SUPPORT_THRESHOLD);
    if (!source) problems.push(`Quote not found in the retrieved passages: "${c.quote}"`);
    const shown = source ?? cited ?? hits[0];
    return {
      documentId: shown?.documentId ?? '',
      filename: shown?.filename ?? '',
      page: shown?.page ?? 0,
      section: shown?.section ?? null,
      heading: shown?.heading ?? '',
      quote: c.quote,
      verified: Boolean(source),
    };
  });

  if (!response.citations.length) problems.push('The answer cites no source.');
  const supported = new Set(citations.filter((c) => c.verified).flatMap((c) => numbersIn(c.quote)));
  const unsupported = [...new Set(numbersIn(response.answer))].filter((n) => !supported.has(n));
  if (unsupported.length) {
    problems.push(`Number(s) in the answer not found in a verified quote: ${unsupported.join(', ')}`);
  }
  return { citations, problems };
}

export interface AnswerDeps {
  search: (question: string) => Promise<SearchResult>;
  provider: AnswerProvider;
  /** Identifies the documents searched (their hashes), for the recorded-fixture key. */
  scope: string[];
}

export async function answerQuestion(question: string, deps: AnswerDeps): Promise<SpecAnswer> {
  const result = await deps.search(question);
  const base = {
    question,
    hits: result.hits,
    searchMode: result.mode,
    provider: deps.provider.name,
    model: deps.provider.model,
    promptVersion: ANSWER_PROMPT_VERSION,
  };
  // Nothing retrieved: answer "not in the documents" without spending a model call.
  if (result.hits.length === 0) {
    return { ...base, status: 'not_in_documents', answer: null, citations: [], problems: [] };
  }

  const response = await deps.provider.answer({ question, scope: deps.scope, hits: result.hits });
  if (!response.answered || !response.answer.trim()) {
    return { ...base, status: 'not_in_documents', answer: null, citations: [], problems: [] };
  }
  const { citations, problems } = verifyAnswer(response, result.hits);
  return {
    ...base,
    status: problems.length ? 'unverified' : 'answered',
    answer: response.answer.trim(),
    citations,
    problems,
  };
}
