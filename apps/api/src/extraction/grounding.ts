/**
 * Deterministic checks that tie every extracted value back to the source text.
 * No LLM is involved here: this is the layer that catches hallucinations.
 */
import type { Unit } from '@bta/shared';

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[^a-z0-9.,]+/g, ' ')
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, ' ') // keep separators only inside numbers
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(text: string): string[] {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Fuzzy token equality, tolerant of OCR slips ("panels" vs "panets"). Also used by search. */
export function tokenMatches(a: string, b: string): boolean {
  if (a === b) return true;
  const longest = Math.max(a.length, b.length);
  if (longest <= 2) return false;
  return 1 - levenshtein(a, b) / longest >= 0.75;
}

/**
 * How well a quote is supported by the page: 1 for an exact (normalised) match, otherwise the
 * best fraction of quote tokens that fuzzily match an aligned window of page tokens. The fuzzy
 * path exists for OCR'd pages, where "panels" may come out as "panets".
 */
export function quoteSupport(quote: string, pageText: string): number {
  const q = tokens(quote);
  if (q.length === 0) return 0;
  if (` ${normalize(pageText)} `.includes(` ${q.join(' ')} `)) return 1;

  const page = tokens(pageText);
  let best = 0;
  const slack = Math.max(2, Math.ceil(q.length * 0.2));
  for (let start = 0; start < page.length; start++) {
    if (!tokenMatches(q[0], page[start]) && !tokenMatches(q[1] ?? '', page[start + 1] ?? '')) continue;
    // Greedy in-order alignment within a window that allows a few inserted OCR junk tokens.
    let matched = 0;
    let p = start;
    const end = Math.min(page.length, start + q.length + slack);
    for (const qt of q) {
      for (let k = p; k < end; k++) {
        if (tokenMatches(qt, page[k])) {
          matched++;
          p = k + 1;
          break;
        }
      }
    }
    best = Math.max(best, matched / q.length);
    if (best === 1) break;
  }
  return best;
}

export type QuantityMatch = 'exact' | 'ocr_ambiguous' | 'missing';

/**
 * Checks that the claimed quantity literally appears in the quoted text. On OCR'd pages a
 * thousands separator often comes out as "." ("8.200"), so we accept that reading but report
 * it as ambiguous so a human confirms it.
 */
export function quantityInText(quantity: number, text: string, isOcr: boolean): QuantityMatch {
  const numbers = text.match(/\d[\d.,]*\d|\d/g) ?? [];
  let ambiguous = false;
  for (const token of numbers) {
    const standard = Number(token.replace(/,/g, ''));
    if (!Number.isNaN(standard) && standard === quantity) return 'exact';
    if (isOcr) {
      const digitsOnly = Number(token.replace(/[.,]/g, ''));
      if (!Number.isNaN(digitsOnly) && digitsOnly === quantity) ambiguous = true;
    }
  }
  return ambiguous ? 'ocr_ambiguous' : 'missing';
}

/**
 * How each unit is written in specs and schedules. Anchored at the text right after the number.
 * "SQ FT" must read as SF, never as SQ (roofing squares), hence the lookahead on SQ.
 */
const UNIT_PATTERNS: Record<Unit, RegExp> = {
  SF: /^(s\.?\s?f\.?|sq\.?\s?(ft|feet|foot)\.?|square\s+(feet|foot))(?![a-z])/i,
  LF: /^(l\.?\s?f\.?|lin\.?\s?(ft|feet|foot)\.?|linear\s+(feet|foot)|ft\.?|feet|foot)(?![a-z])/i,
  EA: /^(ea\.?|each)(?![a-z])/i,
  SQ: /^(sqs?|squares?)(?!\.?\s?(ft|feet|foot))(?![a-z])/i,
  LS: /^(l\.?\s?s\.?|lump\s+sum)(?![a-z])/i,
};

/** Table pipes, OCR underscores, brackets and spacing that can sit between a number and its unit. */
const SEPARATORS = /^[\s|_[\]():;*-]+/;

export type UnitMatch = { status: 'match' } | { status: 'other_unit'; found: Unit } | { status: 'no_unit' };

/**
 * Checks that the quantity in the quote is followed by the item's unit. quantityInText only
 * proves the number is printed somewhere in the quote, so without this a gauge ("24") or an item
 * number from the same table row, or 640 SF for a 640 LF line, would pass as grounded.
 */
export function unitAfterQuantity(quantity: number, unit: Unit, text: string, isOcr: boolean): UnitMatch {
  let found: Unit | null = null;
  for (const m of text.matchAll(/\d[\d.,]*\d|\d/g)) {
    const token = m[0];
    const sameNumber =
      Number(token.replace(/,/g, '')) === quantity || (isOcr && Number(token.replace(/[.,]/g, '')) === quantity);
    if (!sameNumber) continue;
    const after = text.slice(m.index! + token.length).replace(SEPARATORS, '');
    if (UNIT_PATTERNS[unit].test(after)) return { status: 'match' };
    found ??= (Object.keys(UNIT_PATTERNS) as Unit[]).find((u) => UNIT_PATTERNS[u].test(after)) ?? null;
  }
  return found ? { status: 'other_unit', found } : { status: 'no_unit' };
}

export function jaccard(a: string, b: string): number {
  const sa = new Set(tokens(a));
  const sb = new Set(tokens(b));
  if (sa.size === 0 && sb.size === 0) return 1;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

const ALTERNATE_PATTERN = /\balternate\b|not in (the )?base bid|\bby others\b|\bN\.?I\.?C\.?\b/i;

export function mentionsAlternate(text: string): boolean {
  return ALTERNATE_PATTERN.test(text);
}
