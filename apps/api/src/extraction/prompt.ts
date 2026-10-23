import { z } from 'zod';
import { ExtractedItemSchema, type PageText } from '@bta/shared';

export const SYSTEM_PROMPT = `You extract quantity takeoff line items for an architectural sheet metal contractor
from construction bid documents (specifications, bid schedules, drawing notes).

Rules:
1. Only extract items where the document states an explicit quantity. Never calculate, estimate
   or infer a quantity. If a product is described but no quantity is given, do not extract it.
2. source.quote must be copied verbatim from the page text, including the quantity and unit.
   Copy OCR mistakes exactly as they appear; do not correct them inside the quote.
3. In the structured fields, give your best corrected reading (e.g. specSection "07 42 13" even if
   the scan reads "074213") and lower modelConfidence when the text was garbled.
4. Use CSI MasterFormat section numbers in the form "07 41 13".
5. Mark alternates, add-alternates, "not in base bid", "by others" and "N.I.C." items with
   isAlternate = true. Still extract them.
6. gauge is the sheet gauge number only (e.g. 24). Use null for copper (ounce weight), aluminium
   thickness in inches or mm, or when no gauge is stated.
7. material must be one of the allowed values; use "other" rather than guessing.
8. modelConfidence is your honest probability that every field of the item is correct.
9. Add short notes for anything an estimator should know (e.g. "quantities are reference only").

Record the result with the record_takeoff tool.`;

const ToolInputSchema = z.object({
  items: z.array(ExtractedItemSchema),
  notes: z.array(z.string()),
});

export function toolDefinition() {
  const schema = z.toJSONSchema(ToolInputSchema) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: 'record_takeoff',
    description: 'Record every takeoff line item found in the document.',
    input_schema: schema as { type: 'object'; [k: string]: unknown },
  };
}

export function buildUserMessage(pages: PageText[]): string {
  const body = pages
    .map((p) => {
      const conf = p.method === 'ocr' ? ` ocr_confidence="${p.ocrConfidence}"` : '';
      return `<page number="${p.page}" source="${p.method}"${conf}>\n${p.text}\n</page>`;
    })
    .join('\n\n');
  return `Extract the takeoff line items from this bid document.\n\n${body}`;
}
