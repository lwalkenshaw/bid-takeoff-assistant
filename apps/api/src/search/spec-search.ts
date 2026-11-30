/**
 * Spec search: the retrieval half of RAG, with no model involved.
 *
 * Pages are split into passages at spec headings ("SECTION 07 41 13", "PART 2", "2.4 ALTERNATES")
 * and at schedule rows ("R-1 ..."), and ranked with BM25. Matching reuses the fuzzy token match
 * from grounding, so OCR slips ("toamed" for "foamed") still match, and accepts abbreviations
 * ("galv" for "galvanized").
 *
 * Known limit, measured by the search eval: it matches words, not meaning, so a paraphrase
 * ("guarantee" for "warranty") is missed. hybrid-search.ts covers that by merging this ranking
 * with embedding search; this file stays the keyword half and the fallback when embeddings are off.
 */
import type { PageText, SearchHit } from '@bta/shared';
import { tokenMatches, tokens } from '../extraction/grounding';

export interface Passage {
  documentId: string;
  filename: string;
  page: number;
  section: string | null;
  heading: string;
  text: string;
  /** Character offsets of `text` in the page text. */
  start: number;
  end: number;
}

export interface SearchableDocument {
  id: string;
  filename: string;
  pages: PageText[];
}

const SECTION_NUMBER = /\b(\d{2})\s?(\d{2})\s?(\d{2})\b/;
// Case-sensitive on purpose: "SECTION 07 41 13" starts a section, but prose such as
// "Section 06 10 00 Rough Carpentry." under RELATED SECTIONS only mentions one.
const SECTION_HEADING = /^\s*SECTION\s+\d{2}\s?\d{2}\s?\d{2}\b/;
const SCHEDULE_ROW = /^\s*[A-Z]{1,3}[a-z]?[-.]{0,2}\d{1,2}[A-Z]?\s/; // R-1, ALT-2, F-1, OCR'd "Ww-1", "E1"
const STARTS_PASSAGE = [
  SECTION_HEADING,
  /^\s*PART\s+\d\b/, // PART 2 - PRODUCTS
  /^\s*\d{1,2}\.?\d{1,2}\s+[A-Z][A-Z ]{2,}/, // 2.4 ALTERNATES (OCR may drop the dot: "22 ACM")
  /^\s*[A-Z][A-Z0-9 ,:&-]{8,}$/, // any all-caps line: titles, "BID QUANTITY SCHEDULE"
  /^\s*Item\s{2,}Section\b/i, // schedule header row
  SCHEDULE_ROW,
];

/** Words that carry no meaning in a question about a spec. */
const STOPWORDS = new Set(
  'a an and are as at be by do does for how in is it its many much of on or our shall the there this to we what which with'.split(' '),
);

/** Splits a document into passages, keeping exact offsets so each one can be highlighted on its page. */
export function chunkDocument(doc: SearchableDocument): Passage[] {
  const passages: Passage[] = [];
  let section: string | null = null;

  for (const page of doc.pages) {
    const lines: { start: number; text: string }[] = [];
    let offset = 0;
    for (const text of page.text.split('\n')) {
      lines.push({ start: offset, text });
      offset += text.length + 1;
    }

    let current: { start: number; end: number; section: string | null } | null = null;
    const flush = () => {
      if (!current) return;
      const raw = page.text.slice(current.start, current.end);
      const lead = raw.length - raw.trimStart().length;
      const text = raw.trim();
      if (text) {
        passages.push({
          documentId: doc.id,
          filename: doc.filename,
          page: page.page,
          section: current.section,
          heading: text.split('\n')[0].replace(/\s+/g, ' ').slice(0, 80),
          text,
          start: current.start + lead,
          end: current.start + lead + text.length,
        });
      }
      current = null;
    };

    for (const line of lines) {
      if (!line.text.trim()) continue;
      if (STARTS_PASSAGE.some((re) => re.test(line.text))) {
        flush();
        const sectionLine = SECTION_HEADING.test(line.text) ? SECTION_NUMBER.exec(line.text) : null;
        if (sectionLine) section = sectionLine.slice(1).join(' ');
        // A schedule row names its own section ("F-1  07 62 00 ..."); prefer that over the page's.
        const rowSection = SCHEDULE_ROW.test(line.text) ? SECTION_NUMBER.exec(line.text) : null;
        current = { start: line.start, end: line.start + line.text.length, section: rowSection ? rowSection.slice(1).join(' ') : section };
      } else if (current) {
        current.end = line.start + line.text.length; // continuation line, such as a wrapped cell
      } else {
        current = { start: line.start, end: line.start + line.text.length, section };
      }
    }
    flush();
  }
  return passages;
}

/** Query words worth searching for. */
export function queryTerms(query: string): string[] {
  return [...new Set(tokens(query).filter((t) => !STOPWORDS.has(t)))];
}

/**
 * Abbreviation match, in either direction: "galv" finds "galvanized", and "galvanized" finds a
 * document's "GALV.". Words only (never numbers) and at least 3 letters, so "ga" stays unmatched;
 * two-letter trade abbreviations (ga, SS) would need a dictionary instead.
 */
export function prefixMatches(term: string, token: string): boolean {
  if (/\d/.test(term) || /\d/.test(token)) return false;
  return (term.length >= 3 && token.startsWith(term)) || (token.length >= 3 && term.startsWith(token));
}

/**
 * How often a query word occurs in a passage. Exact hits count 1, fuzzy (OCR slip) hits 0.8,
 * abbreviation hits 0.6, so a passage that uses the exact word still ranks first.
 */
function termFrequency(term: string, passageTokens: string[]): number {
  let tf = 0;
  for (const t of passageTokens) {
    if (t === term) tf += 1;
    else if (term.length >= 4 && tokenMatches(term, t)) tf += 0.8;
    else if (prefixMatches(term, t)) tf += 0.6;
  }
  return tf;
}

export interface RankedPassage {
  /** Position of the passage in the list that was searched. */
  index: number;
  hit: SearchHit;
}

/** Ranks passages with BM25 (k1 1.2, b 0.75). Returns at most `limit` passages that match at least one word. */
export function rankPassages(passages: Passage[], query: string, limit = 5): RankedPassage[] {
  const terms = queryTerms(query);
  if (!terms.length || !passages.length) return [];

  const docTokens = passages.map((p) => tokens(p.text));
  const avgLength = docTokens.reduce((a, t) => a + t.length, 0) / passages.length;
  const tf = terms.map((term) => docTokens.map((toks) => termFrequency(term, toks)));
  const idf = tf.map((row) => {
    const df = row.filter((f) => f > 0).length;
    return Math.log(1 + (passages.length - df + 0.5) / (df + 0.5));
  });

  const k1 = 1.2;
  const b = 0.75;
  return passages
    .map((p, i): RankedPassage => {
      const lengthNorm = 1 - b + (b * docTokens[i].length) / avgLength;
      let score = 0;
      const matched: string[] = [];
      terms.forEach((term, j) => {
        const f = tf[j][i];
        if (f === 0) return;
        matched.push(term);
        score += (idf[j] * f * (k1 + 1)) / (f + k1 * lengthNorm);
      });
      const hit: SearchHit = {
        documentId: p.documentId,
        filename: p.filename,
        page: p.page,
        section: p.section,
        heading: p.heading,
        text: p.text,
        score: Math.round(score * 1000) / 1000,
        matched,
      };
      return { index: i, hit };
    })
    .filter((r) => r.hit.score > 0)
    .sort((x, y) => y.hit.score - x.hit.score)
    .slice(0, limit);
}

export function searchPassages(passages: Passage[], query: string, limit = 5): SearchHit[] {
  return rankPassages(passages, query, limit).map((r) => r.hit);
}

export function searchDocuments(docs: SearchableDocument[], query: string, limit = 5): SearchHit[] {
  return searchPassages(docs.flatMap(chunkDocument), query, limit);
}
