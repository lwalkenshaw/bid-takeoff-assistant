import {
  ExtractedItemSchema,
  FLAG_CODES,
  type ExtractedItem,
  type ExtractionResponse,
  type Flag,
  type FlagCode,
  type PageText,
  type RejectedItem,
  type TakeoffItem,
} from '@bta/shared';
import { jaccard, mentionsAlternate, quantityInText, quoteSupport, unitAfterQuantity } from './grounding';

export interface ValidationOptions {
  ocrLowConfidence: number;
  modelLowConfidence: number;
  /** Minimum quote support on pages with a real text layer. */
  textGroundingThreshold?: number;
  /** Minimum quote support on OCR'd pages, where some token noise is expected. */
  ocrGroundingThreshold?: number;
}

export interface ValidationResult {
  items: TakeoffItem[];
  rejected: RejectedItem[];
}

function flag(code: FlagCode, message: string): Flag {
  return { code, blocking: FLAG_CODES[code].blocking, message };
}

/**
 * Turns a raw model response into reviewable takeoff items.
 *
 * - Schema failures are rejected per item (one bad item never discards the rest).
 * - Every surviving item is checked against the source page; anything the code cannot
 *   verify is flagged, and blocking flags must be resolved by an estimator.
 */
export function validateExtraction(
  response: ExtractionResponse,
  pages: PageText[],
  options: ValidationOptions,
  idPrefix: string,
): ValidationResult {
  const textThreshold = options.textGroundingThreshold ?? 0.9;
  const ocrThreshold = options.ocrGroundingThreshold ?? 0.7;
  const items: TakeoffItem[] = [];
  const rejected: RejectedItem[] = [];

  response.items.forEach((raw) => {
    const parsed = ExtractedItemSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({
        raw,
        reasons: parsed.error.issues.map((i) => `${i.path.join('.') || 'item'}: ${i.message}`),
      });
      return;
    }
    const item: ExtractedItem = parsed.data;
    const page = pages.find((p) => p.page === item.source.page);
    if (!page) {
      rejected.push({ raw, reasons: [`source.page ${item.source.page} does not exist (document has ${pages.length})`] });
      return;
    }

    const flags: Flag[] = [];
    const isOcr = page.method === 'ocr';

    const support = quoteSupport(item.source.quote, page.text);
    if (support < (isOcr ? ocrThreshold : textThreshold)) {
      flags.push(flag('UNGROUNDED', `Only ${Math.round(support * 100)}% of the quoted text was found on page ${page.page}.`));
    }

    const qty = quantityInText(item.quantity, item.source.quote, isOcr);
    if (qty === 'missing') {
      flags.push(flag('QTY_NOT_IN_SOURCE', `Quantity ${item.quantity} does not appear in the quoted text.`));
    } else {
      if (qty === 'ocr_ambiguous') {
        flags.push(flag('QTY_OCR_AMBIGUOUS', `Read ${item.quantity} from a scanned number with an unclear separator.`));
      }
      // The number is in the quote, but is it the quantity? It must be followed by the item's unit.
      const unit = unitAfterQuantity(item.quantity, item.unit, item.source.quote, isOcr);
      if (unit.status === 'other_unit') {
        flags.push(flag('UNIT_NOT_IN_SOURCE', `The quote shows ${item.quantity} ${unit.found}, not ${item.quantity} ${item.unit}.`));
      } else if (unit.status === 'no_unit') {
        flags.push(
          flag(
            'UNIT_NOT_IN_SOURCE',
            `${item.quantity} is in the quote but not followed by ${item.unit}; it may be another number in the row, such as a gauge or size.`,
          ),
        );
      }
    }

    if (isOcr && page.ocrConfidence !== null && page.ocrConfidence < options.ocrLowConfidence) {
      flags.push(flag('LOW_OCR_CONFIDENCE', `Page ${page.page} OCR confidence is ${page.ocrConfidence}%.`));
    }

    if (item.modelConfidence < options.modelLowConfidence) {
      flags.push(flag('LOW_MODEL_CONFIDENCE', `Model confidence ${Math.round(item.modelConfidence * 100)}%.`));
    }

    if (item.isAlternate) {
      flags.push(flag('ALTERNATE', 'Marked as an alternate. It will be excluded from the base bid sync.'));
    } else if (mentionsAlternate(item.source.quote)) {
      // Deterministic override: the text says alternate even though the model did not.
      item.isAlternate = true;
      flags.push(flag('ALTERNATE', 'Source text mentions an alternate; marked as alternate for review.'));
    }

    const duplicate = items.find(
      (other) =>
        other.specSection === item.specSection &&
        other.unit === item.unit &&
        other.quantity === item.quantity &&
        jaccard(other.description, item.description) >= 0.6,
    );
    if (duplicate) {
      flags.push(flag('POSSIBLE_DUPLICATE', `Matches item ${duplicate.itemRef ?? duplicate.id}.`));
    }

    items.push({
      ...item,
      id: `${idPrefix}-i${items.length + 1}`,
      flags,
      status: flags.length === 0 ? 'ready' : 'needs_review',
      edits: [],
    });
  });

  return { items, rejected };
}
