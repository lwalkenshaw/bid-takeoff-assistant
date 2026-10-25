import { z } from 'zod';

/**
 * Bumped whenever the extraction prompt or tool schema changes. It is stored with every
 * extraction and is part of the recorded-fixture key, so a prompt change can never be
 * silently "tested" against responses recorded for an older prompt.
 */
export const PROMPT_VERSION = 'takeoff-extract@1';

export const UNITS = ['SF', 'LF', 'EA', 'SQ', 'LS'] as const;
export const MATERIALS = [
  'aluminum',
  'galvalume_steel',
  'galvanized_steel',
  'stainless_steel',
  'copper',
  'zinc',
  'acm',
  'other',
] as const;

export const UnitSchema = z.enum(UNITS);
export type Unit = z.infer<typeof UnitSchema>;
export const MaterialSchema = z.enum(MATERIALS);

export const SourceRefSchema = z.object({
  page: z.number().int().min(1),
  /** Verbatim text copied from the page. Used to ground the item and to highlight it in the UI. */
  quote: z.string().min(3).max(400),
});

/** One line item as the model is asked to return it. Validated strictly, item by item. */
export const ExtractedItemSchema = z.object({
  itemRef: z.string().nullable().describe('Item number from the schedule, e.g. "R-1", or null'),
  specSection: z
    .string()
    .regex(/^\d{2} \d{2} \d{2}$/, 'expected a CSI MasterFormat section like "07 41 13"'),
  description: z.string().min(3).max(200),
  material: MaterialSchema,
  gauge: z.number().int().min(10).max(30).nullable().describe('Sheet steel gauge, or null if not given'),
  finish: z.string().max(80).nullable(),
  quantity: z.number().positive(),
  unit: UnitSchema,
  isAlternate: z.boolean().describe('True if the item is an alternate or excluded from the base bid'),
  source: SourceRefSchema,
  modelConfidence: z.number().min(0).max(1),
});
export type ExtractedItem = z.infer<typeof ExtractedItemSchema>;

/** Top-level shape. Items stay `unknown` here so one bad item is rejected without losing the rest. */
export const ExtractionResponseSchema = z.object({
  items: z.array(z.unknown()),
  notes: z.array(z.string()).default([]),
});
export type ExtractionResponse = z.infer<typeof ExtractionResponseSchema>;

export const FLAG_CODES = {
  UNGROUNDED: { blocking: true, label: 'Quote not found in document' },
  QTY_NOT_IN_SOURCE: { blocking: true, label: 'Quantity not found in quoted text' },
  UNIT_NOT_IN_SOURCE: { blocking: true, label: 'Quantity not followed by its unit in quoted text' },
  QTY_OCR_AMBIGUOUS: { blocking: false, label: 'Quantity matched only after OCR correction' },
  LOW_OCR_CONFIDENCE: { blocking: false, label: 'Source page is a poor scan' },
  LOW_MODEL_CONFIDENCE: { blocking: false, label: 'Model was unsure' },
  POSSIBLE_DUPLICATE: { blocking: false, label: 'Looks like a duplicate of another item' },
  ALTERNATE: { blocking: false, label: 'Alternate, not in base bid' },
} as const;
export type FlagCode = keyof typeof FLAG_CODES;

export interface Flag {
  code: FlagCode;
  blocking: boolean;
  message: string;
}

export type ItemStatus = 'needs_review' | 'ready' | 'approved' | 'rejected';

export interface ItemEdit {
  at: string;
  by: string;
  field: string;
  from: unknown;
  to: unknown;
  note?: string;
}

export interface TakeoffItem extends ExtractedItem {
  id: string;
  flags: Flag[];
  status: ItemStatus;
  /** Full audit trail: what the model said versus what the estimator changed. */
  edits: ItemEdit[];
}

export interface PageText {
  page: number;
  text: string;
  method: 'text' | 'ocr';
  /** Mean Tesseract word confidence 0-100, null for pages with a native text layer. */
  ocrConfidence: number | null;
  /** Confidence before denoising, kept so the UI and evals can show what preprocessing bought us. */
  rawOcrConfidence?: number | null;
}

export interface RejectedItem {
  raw: unknown;
  reasons: string[];
}

export interface ExtractionRun {
  provider: string;
  model: string;
  promptVersion: string;
  createdAt: string;
  durationMs: number;
  notes: string[];
  rejected: RejectedItem[];
}

export type SyncStatus = 'pending' | 'sending' | 'accepted' | 'posted' | 'failed';

export interface SyncState {
  status: SyncStatus;
  idempotencyKey: string;
  attempts: number;
  lastError: string | null;
  sageEstimateId: string | null;
  history: { at: string; event: string }[];
}

export type DocumentStatus = 'ingesting' | 'extracting' | 'review' | 'approved' | 'synced' | 'failed';

export interface BidDocument {
  id: string;
  filename: string;
  sha256: string;
  uploadedAt: string;
  status: DocumentStatus;
  error: string | null;
  pages: PageText[];
  extraction: ExtractionRun | null;
  items: TakeoffItem[];
  sync: SyncState | null;
}

/* ---------- Accounting payload (shared with the Sage Intacct mock) ---------- */

export const EstimateLineSchema = z.object({
  lineNo: z.number().int().positive(),
  itemCode: z.string().min(1),
  description: z.string().min(1),
  quantity: z.number().positive(),
  unit: UnitSchema,
  memo: z.string().optional(),
});

export const EstimatePayloadSchema = z.object({
  externalId: z.string().min(1),
  projectName: z.string().min(1),
  lines: z.array(EstimateLineSchema).min(1),
});
export type EstimatePayload = z.infer<typeof EstimatePayloadSchema>;

export const WebhookEventSchema = z.object({
  id: z.string(),
  type: z.enum(['estimate.posted', 'estimate.failed']),
  createdAt: z.string(),
  data: z.object({
    estimateId: z.string(),
    externalId: z.string(),
    reason: z.string().optional(),
  }),
});
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;

export const WEBHOOK_SIGNATURE_HEADER = 'x-sage-signature';

/** A passage of a bid document returned by spec search: where it is, and why it matched. */
export interface SearchHit {
  documentId: string;
  filename: string;
  page: number;
  /** Spec section the passage sits in, for example "07 41 13", when the document says so. */
  section: string | null;
  heading: string;
  /** Exact text from the page, so the UI can highlight it in the source pane. */
  text: string;
  score: number;
  /** Query words that were found in the passage (after fuzzy OCR matching). */
  matched: string[];
}
