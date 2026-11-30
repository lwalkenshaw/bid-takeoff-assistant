import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageText } from '@bta/shared';
import { runSearchEval } from '../src/evals/search-eval';
import { chunkDocument, prefixMatches, queryTerms, searchPassages } from '../src/search/spec-search';
import { FakeEmbedder } from './helpers/fake-embedder';

const pages: PageText[] = [
  {
    page: 1,
    method: 'text',
    ocrConfidence: null,
    text: [
      'SECTION 07 41 13 - METAL ROOF PANELS',
      'PART 1 - GENERAL',
      '1.2 RELATED SECTIONS. Section 07 62 00 Sheet Metal Flashing and Trim.',
      'Section 06 10 00 Rough Carpentry.',
      '1.4 WARRANTY. Manufacturer\'s 20 year finish warranty and installer\'s 2',
      'year workmanship warranty.',
    ].join('\n'),
  },
  {
    page: 2,
    method: 'text',
    ocrConfidence: null,
    text: [
      ' Item    Section     Description         Qty   Unit',
      ' R-2     07 41 13    Panel ridge cap     310   LF',
      ' F-1     07 62 00    Parapet counterflashing, 16 oz',
      '                     copper              420   LF',
    ].join('\n'),
  },
];

const doc = { id: 'doc_1', filename: 'spec.pdf', pages };

describe('chunkDocument', () => {
  const passages = chunkDocument(doc);

  it('splits at headings and schedule rows, keeping wrapped lines with their passage', () => {
    expect(passages.map((p) => p.heading.slice(0, 12))).toEqual([
      'SECTION 07 4',
      'PART 1 - GEN',
      '1.2 RELATED ',
      '1.4 WARRANTY',
      'Item Section',
      'R-2 07 41 13',
      'F-1 07 62 00',
    ]);
    expect(passages.find((p) => p.heading.startsWith('1.4'))!.text).toMatch(/workmanship warranty\.$/);
    expect(passages.find((p) => p.heading.startsWith('F-1'))!.text).toMatch(/copper\s+420\s+LF$/);
  });

  it('keeps exact offsets so the UI can highlight the passage on its page', () => {
    for (const p of passages) {
      expect(pages.find((pg) => pg.page === p.page)!.text.slice(p.start, p.end)).toBe(p.text);
    }
  });

  it('tracks the spec section, and does not mistake a mention of another section for a heading', () => {
    expect(passages.find((p) => p.heading.startsWith('1.4'))!.section).toBe('07 41 13');
    expect(passages.find((p) => p.heading.startsWith('F-1'))!.section).toBe('07 62 00');
  });
});

describe('searchPassages', () => {
  const passages = chunkDocument(doc);

  it('ranks the passage that answers the question first', () => {
    const [top] = searchPassages(passages, 'How long is the warranty?');
    expect(top.heading).toMatch(/^1\.4 WARRANTY/);
    expect(top.matched).toContain('warranty');
    expect(top.page).toBe(1);
  });

  it('matches OCR slips fuzzily', () => {
    const scan = chunkDocument({
      id: 'scan',
      filename: 'scan.pdf',
      pages: [{ page: 1, method: 'ocr', ocrConfidence: 70, text: '2.1 INSULATED METAL WALL PANELS. 3 in. thick toamed-insulation-core panels' }],
    });
    expect(searchPassages(scan, 'foamed insulation')[0]?.matched).toEqual(['foamed', 'insulation']);
  });

  it('matches abbreviations in both directions, but never ranks them above the exact word', () => {
    const abbrev = chunkDocument({
      id: 'abbr',
      filename: 'abbr.pdf',
      pages: [{ page: 1, method: 'text', ocrConfidence: null, text: '2.1 COPING. Galvanized steel coping.\n2.2 TRIM. GALV. steel trim.' }],
    });
    expect(searchPassages(abbrev, 'Gal').map((h) => h.heading.slice(0, 10))).toEqual(['2.1 COPING', '2.2 TRIM. ']);
    // The estimator types the full word; the document abbreviates it.
    expect(searchPassages(abbrev, 'galvanized trim')[0].heading).toMatch(/^2\.2 TRIM/);
    // An exact "galv" beats a prefix match on "galvanized".
    expect(searchPassages(abbrev, 'galv')[0].heading).toMatch(/^2\.2 TRIM/);
  });

  it('keeps abbreviation matching away from short words and numbers', () => {
    expect(prefixMatches('ga', 'gauge')).toBe(false);
    expect(prefixMatches('124', '12450')).toBe(false);
    expect(prefixMatches('alum', 'aluminum')).toBe(true);
  });

  it('returns nothing rather than guessing when no word matches', () => {
    expect(searchPassages(passages, 'guarantee')).toEqual([]);
    expect(searchPassages(passages, 'what is the')).toEqual([]);
  });

  it('ignores words that carry no meaning', () => {
    expect(queryTerms('What is the gauge of the trim?')).toEqual(['gauge', 'trim']);
  });
});

describe('search eval (golden questions)', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');

  it('finds the right passage for keyword questions', async () => {
    const summary = await runSearchEval(repoRoot);
    expect(summary.keywordRecall).toBeGreaterThanOrEqual(summary.minRecall);
    expect(summary.passed).toBe(true);
  });

  it('measures the gap embeddings are there to close: keyword search misses every paraphrase', async () => {
    const summary = await runSearchEval(repoRoot);
    expect(summary.results.filter((r) => r.kind === 'paraphrase').length).toBeGreaterThanOrEqual(8);
    expect(summary.paraphraseRecall).toBe(0);
  });

  it('without an embedder, reports hybrid as not measured instead of failing', async () => {
    const summary = await runSearchEval(repoRoot, { embedder: null });
    expect(summary.hybrid).toBeNull();
    expect(summary.hybridSkipped).toBe('EMBEDDINGS_MODE=off');
    expect(summary.passed).toBe(true);
  });

  it('with an embedder, scores hybrid too, and fusion does not cost keyword questions their rank', async () => {
    // The fake embedder only knows a handful of synonyms, so this checks the wiring and that
    // adding a vector list keeps exact matches on top. Real paraphrase recall needs the real model.
    const summary = await runSearchEval(repoRoot, { embedder: new FakeEmbedder(256) });
    expect(summary.hybrid).not.toBeNull();
    expect(summary.hybrid!.model).toBe('fake-embed-1');
    expect(summary.hybrid!.keywordRecall).toBeGreaterThanOrEqual(summary.minRecall);
    expect(summary.hybrid!.paraphraseRecall).toBeGreaterThan(summary.paraphraseRecall);
    expect(summary.results.every((r) => r.hybridTop.length > 0)).toBe(true);
  });
});
