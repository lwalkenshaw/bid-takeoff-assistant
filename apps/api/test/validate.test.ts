import { describe, expect, it } from 'vitest';
import type { PageText } from '@bta/shared';
import { validateExtraction } from '../src/extraction/validate';

const pages: PageText[] = [
  {
    page: 1,
    method: 'text',
    ocrConfidence: null,
    text: [
      ' R-1   07 41 13   Standing seam roof panels   Galvalume steel   24   PVDF   12,450   SF',
      ' R-2   07 41 13   Panel ridge cap             Galvalume steel   24   PVDF   310      LF',
      ' ALT-2 07 72 53   Snow guards, Alternate No. 2                Aluminum      85       EA',
    ].join('\n'),
  },
  { page: 2, method: 'ocr', ocrConfidence: 62, text: 'W-1 07 42 13 Insulated panels 22 8.200 SF' },
];

const opts = { ocrLowConfidence: 85, modelLowConfidence: 0.7 };

function item(overrides: Record<string, unknown> = {}) {
  return {
    itemRef: 'R-1',
    specSection: '07 41 13',
    description: 'Standing seam roof panels',
    material: 'galvalume_steel',
    gauge: 24,
    finish: 'PVDF',
    quantity: 12450,
    unit: 'SF',
    isAlternate: false,
    source: { page: 1, quote: 'R-1 07 41 13 Standing seam roof panels Galvalume steel 24 PVDF 12,450 SF' },
    modelConfidence: 0.95,
    ...overrides,
  };
}

const run = (items: unknown[]) => validateExtraction({ items, notes: [] }, pages, opts, 'doc');

describe('validateExtraction', () => {
  it('passes a clean, grounded item straight to ready', () => {
    const { items, rejected } = run([item()]);
    expect(rejected).toEqual([]);
    expect(items[0].flags).toEqual([]);
    expect(items[0].status).toBe('ready');
  });

  it('rejects schema failures item by item without losing the rest', () => {
    const { items, rejected } = run([item(), item({ specSection: '074113', quantity: 'lots' })]);
    expect(items).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reasons.join(' ')).toMatch(/specSection/);
    expect(rejected[0].reasons.join(' ')).toMatch(/quantity/);
  });

  it('rejects references to pages that do not exist', () => {
    const { rejected } = run([item({ source: { page: 9, quote: 'anything at all' } })]);
    expect(rejected[0].reasons[0]).toMatch(/page 9 does not exist/);
  });

  it('blocks a hallucinated item', () => {
    const { items } = run([item({ description: 'Box gutters', quantity: 280, unit: 'LF', source: { page: 1, quote: 'Box gutters 6 in. 280 LF' } })]);
    expect(items[0].flags.map((f) => f.code)).toContain('UNGROUNDED');
    expect(items[0].flags.find((f) => f.code === 'UNGROUNDED')!.blocking).toBe(true);
    expect(items[0].status).toBe('needs_review');
  });

  it('blocks a number taken from the wrong column (the gauge, not the quantity)', () => {
    const { items } = run([item({ quantity: 24, unit: 'SF' })]);
    expect(items[0].flags.map((f) => f.code)).toEqual(['UNIT_NOT_IN_SOURCE']);
    expect(items[0].flags[0].blocking).toBe(true);
    expect(items[0].flags[0].message).toMatch(/gauge/);
  });

  it('blocks a quantity with the wrong unit', () => {
    const { items } = run([item({ unit: 'LF' })]);
    expect(items[0].flags.map((f) => f.code)).toEqual(['UNIT_NOT_IN_SOURCE']);
    expect(items[0].flags[0].message).toBe('The quote shows 12450 SF, not 12450 LF.');
  });

  it('blocks a quantity the model changed', () => {
    const { items } = run([item({ itemRef: 'R-2', description: 'Panel ridge cap', quantity: 3100, unit: 'LF', source: { page: 1, quote: 'R-2 07 41 13 Panel ridge cap Galvalume steel 24 PVDF 310 LF' } })]);
    expect(items[0].flags.map((f) => f.code)).toEqual(['QTY_NOT_IN_SOURCE']);
  });

  it('marks alternates the model missed, from the source text', () => {
    const { items } = run([item({ itemRef: 'ALT-2', specSection: '07 72 53', description: 'Snow guards', material: 'aluminum', gauge: null, quantity: 85, unit: 'EA', source: { page: 1, quote: 'ALT-2 07 72 53 Snow guards, Alternate No. 2 Aluminum 85 EA' } })]);
    expect(items[0].isAlternate).toBe(true);
    expect(items[0].flags.map((f) => f.code)).toEqual(['ALTERNATE']);
  });

  it('flags scanned pages and unsure models without blocking', () => {
    const { items } = run([item({ itemRef: 'W-1', specSection: '07 42 13', description: 'Insulated panels', material: 'galvanized_steel', gauge: 22, quantity: 8200, source: { page: 2, quote: 'W-1 07 42 13 Insulated panels 22 8.200 SF' }, modelConfidence: 0.5 })]);
    const codes = items[0].flags.map((f) => f.code);
    expect(codes).toEqual(['QTY_OCR_AMBIGUOUS', 'LOW_OCR_CONFIDENCE', 'LOW_MODEL_CONFIDENCE']);
    expect(items[0].flags.every((f) => !f.blocking)).toBe(true);
  });

  it('flags duplicates', () => {
    const { items } = run([item(), item()]);
    expect(items[1].flags.map((f) => f.code)).toEqual(['POSSIBLE_DUPLICATE']);
  });
});
