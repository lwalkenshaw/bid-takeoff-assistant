import { describe, expect, it } from 'vitest';
import { mentionsAlternate, normalize, quantityInText, quoteSupport, unitAfterQuantity } from '../src/extraction/grounding';

describe('normalize', () => {
  it('keeps separators inside numbers only', () => {
    expect(normalize('Qty: 12,450 SF. Thickness 0.063 in.')).toBe('qty 12,450 sf thickness 0.063 in');
  });
});

describe('quoteSupport', () => {
  const layoutRow = ' R-2     07 41 13    Panel ridge cap      Galvalume steel    24   PVDF Zinc Gray   310   LF';

  it('treats layout whitespace as irrelevant', () => {
    expect(quoteSupport('R-2 07 41 13 Panel ridge cap Galvalume steel 24 PVDF Zinc Gray 310 LF', layoutRow)).toBe(1);
  });

  it('scores an invented quote low', () => {
    expect(quoteSupport('Box gutters 6 in. with downspouts 280 LF', layoutRow)).toBeLessThan(0.5);
  });

  it('tolerates OCR noise in a quote paraphrased from the clean reading', () => {
    const ocr = 'Ww-1 07 42 13 Insulated metat wall panels. 3 in Galvanized steel 22 SMP Slate Bive 8.200 SF';
    const score = quoteSupport('W-1 07 42 13 Insulated metal wall panels 3 in Galvanized steel 22 SMP Slate Blue 8.200 SF', ocr);
    expect(score).toBeGreaterThanOrEqual(0.7);
    expect(score).toBeLessThan(1);
  });
});

describe('quantityInText', () => {
  it('finds formatted numbers', () => {
    expect(quantityInText(12450, 'Standing seam 12,450 SF', false)).toBe('exact');
    expect(quantityInText(0.063, 'fascia, 0.063 in.', false)).toBe('exact');
  });

  it('never accepts a quantity that is not printed', () => {
    expect(quantityInText(3100, 'Panel ridge cap 310 LF', false)).toBe('missing');
    expect(quantityInText(400, 'Matenpaneis __| A00__|', true)).toBe('missing');
  });

  it('accepts OCR period-for-comma only on scanned pages, and says so', () => {
    expect(quantityInText(8200, 'Slate Bive 8.200 SF', true)).toBe('ocr_ambiguous');
    expect(quantityInText(8200, 'Slate Blue 8.200 SF', false)).toBe('missing');
  });
});

describe('unitAfterQuantity', () => {
  const row = 'R-3     07 41 13    Eave trim with continuous cleat   Galvalume steel    24      PVDF Zinc Gray   640      LF';

  it('accepts the quantity followed by its unit, across table spacing and pipes', () => {
    expect(unitAfterQuantity(640, 'LF', row, false)).toEqual({ status: 'match' });
    expect(unitAfterQuantity(12450, 'SF', 'Zinc Gray | 12,450 | SF |', false)).toEqual({ status: 'match' });
    expect(unitAfterQuantity(8200, 'SF', 'Slate Bive 8.200 SF', true)).toEqual({ status: 'match' });
  });

  it('accepts the ways units are written out', () => {
    expect(unitAfterQuantity(120, 'LF', 'provide 120 linear feet of coping', false).status).toBe('match');
    expect(unitAfterQuantity(300, 'SF', 'approx. 300 sq. ft. of soffit', false).status).toBe('match');
    expect(unitAfterQuantity(85, 'EA', 'snow guards, 85 each', false).status).toBe('match');
    expect(unitAfterQuantity(42, 'SQ', 'roofing, 42 squares', false).status).toBe('match');
  });

  it('rejects a number from another column of the same row, like the gauge', () => {
    expect(unitAfterQuantity(24, 'LF', row, false)).toEqual({ status: 'no_unit' });
  });

  it('reports the unit the source actually uses', () => {
    expect(unitAfterQuantity(640, 'SF', row, false)).toEqual({ status: 'other_unit', found: 'LF' });
  });

  it('never reads square feet as roofing squares', () => {
    expect(unitAfterQuantity(300, 'SQ', '300 sq ft', false)).toEqual({ status: 'other_unit', found: 'SF' });
  });
});

describe('mentionsAlternate', () => {
  it.each([
    ['Alternate No. 2: snow guards', true],
    ['NOT IN BASE BID', true],
    ['Gutters by others', true],
    ['Standing seam roof panels', false],
  ])('%s -> %s', (text, expected) => {
    expect(mentionsAlternate(text)).toBe(expected);
  });
});
