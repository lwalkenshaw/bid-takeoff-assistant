import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ExtractedItemSchema,
  PROMPT_VERSION,
  type BidDocument,
  type PageText,
  type SearchResult,
  type SpecAnswer,
  type EstimatePayload,
  type TakeoffItem,
  type WebhookEvent,
} from '@bta/shared';
import { CONFIG, type AppConfig } from '../config';
import { ToolMissingError, ingestPdf, renderPagePng } from '../ingestion/ingest';
import { EXTRACTION_PROVIDER, FixtureMissingError, type ExtractionProvider } from '../extraction/providers';
import { validateExtraction } from '../extraction/validate';
import { answerQuestion } from '../answer/answer';
import { ANSWER_PROVIDER, type AnswerProvider } from '../answer/providers';
import { HYBRID_SEARCH, HybridSearch } from '../search/hybrid-search';
import { DOCUMENT_STORE, DocumentStore } from '../store/document-store';
import { SAGE_CLIENT, SageApiError, SageClient } from '../sync/sage-client';

/** Fields an estimator may correct. Everything else (source, confidence) is the model's record. */
export const ItemPatchSchema = ExtractedItemSchema.pick({
  specSection: true,
  description: true,
  material: true,
  gauge: true,
  finish: true,
  quantity: true,
  unit: true,
  isAlternate: true,
})
  .partial()
  .strict();

const now = () => new Date().toISOString();

@Injectable()
export class DocumentsService {
  private readonly log = new Logger(DocumentsService.name);

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(DOCUMENT_STORE) private readonly store: DocumentStore,
    @Inject(EXTRACTION_PROVIDER) private readonly provider: ExtractionProvider,
    @Inject(SAGE_CLIENT) private readonly sage: SageClient,
    @Inject(HYBRID_SEARCH) private readonly hybrid: HybridSearch,
    @Inject(ANSWER_PROVIDER) private readonly answers: AnswerProvider,
  ) {}

  list(): BidDocument[] {
    return this.store.list();
  }

  get(id: string): BidDocument {
    const doc = this.store.get(id);
    if (!doc) throw new NotFoundException(`Document ${id} not found`);
    return doc;
  }

  private searchable(documentId?: string): BidDocument[] {
    return (documentId ? [this.get(documentId)] : this.list()).filter((d) => d.pages.length > 0);
  }

  private cleanQuery(query: string | undefined, what: string): string {
    const q = query?.trim() ?? '';
    if (!q) throw new BadRequestException(`Add a ${what}`);
    if (q.length > 200) throw new BadRequestException(`The ${what} is too long (200 characters max)`);
    return q;
  }

  /**
   * Hybrid search (keyword plus embeddings) over page text: one document, or every document when
   * no id is given. Falls back to keyword only, with the reason, when embeddings are unavailable.
   */
  search(query: string | undefined, documentId?: string, limit = 5): Promise<SearchResult> {
    const q = this.cleanQuery(query, 'search query: ?q=...');
    return this.hybrid.search(this.searchable(documentId), q, Math.min(Math.max(limit, 1), 20));
  }

  /** Answers a question from the retrieved passages, with quotes that code has checked. */
  async ask(question: string | undefined, documentId?: string): Promise<SpecAnswer> {
    const q = this.cleanQuery(question, 'question');
    const docs = this.searchable(documentId);
    try {
      return await answerQuestion(q, {
        search: (text) => this.hybrid.search(docs, text, 5),
        provider: this.answers,
        scope: docs.map((d) => d.sha256.slice(0, 16)),
      });
    } catch (err) {
      if (err instanceof FixtureMissingError) throw new ConflictException(err.message);
      throw err;
    }
  }

  pdfPath(id: string): string {
    this.get(id);
    return this.store.pdfPath(id);
  }

  async pageImage(id: string, page: number): Promise<string> {
    const doc = this.get(id);
    if (!Number.isInteger(page) || page < 1 || page > doc.pages.length) {
      throw new NotFoundException(`Page ${page} not found`);
    }
    try {
      return await renderPagePng(this.store.pdfPath(id), page, path.join(this.config.dataDir, 'page-cache'));
    } catch (err) {
      if (!(err instanceof ToolMissingError)) throw err;
      const snapshot = path.join(this.config.pagesDir, `${doc.sha256.slice(0, 16)}-p${page}.png`);
      await fs.access(snapshot).catch(() => {
        throw new NotFoundException(`${err.message} (no pre-rendered image for this page either)`);
      });
      return snapshot;
    }
  }

  /**
   * Reads pages with poppler/tesseract. If those tools aren't installed (e.g. plain Windows) and
   * this exact file has a stored page snapshot, use that instead and say so in the extraction notes.
   */
  private async readPages(doc: BidDocument): Promise<{ pages: PageText[]; fromSnapshot: boolean }> {
    try {
      return { pages: await ingestPdf(this.store.pdfPath(doc.id)), fromSnapshot: false };
    } catch (err) {
      if (!(err instanceof ToolMissingError)) throw err;
      const snapshot = path.join(this.config.pagesDir, `${doc.sha256.slice(0, 16)}.json`);
      try {
        const pages = JSON.parse(await fs.readFile(snapshot, 'utf8')) as PageText[];
        this.log.warn(`${doc.id}: ${err.message} Using stored page snapshot instead.`);
        return { pages, fromSnapshot: true };
      } catch {
        throw err;
      }
    }
  }

  /** Stores the upload and starts processing in the background. Re-uploading the same file is a no-op. */
  async upload(filename: string, buffer: Buffer): Promise<BidDocument> {
    if (buffer.length === 0) throw new BadRequestException('Empty file');
    if (buffer.length > this.config.maxUploadBytes) throw new BadRequestException('File too large');
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new BadRequestException('Only PDF files are supported');
    }
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = this.store.findBySha(sha256);
    if (existing) return existing;

    const id = `doc_${sha256.slice(0, 10)}`;
    await fs.writeFile(this.store.pdfPath(id), buffer);
    const doc: BidDocument = {
      id,
      filename,
      sha256,
      uploadedAt: now(),
      status: 'ingesting',
      error: null,
      pages: [],
      extraction: null,
      items: [],
      sync: null,
    };
    await this.store.save(doc);
    void this.process(doc);
    return doc;
  }

  async reextract(id: string): Promise<BidDocument> {
    const doc = this.get(id);
    if (doc.status === 'ingesting' || doc.status === 'extracting') {
      throw new ConflictException('Document is already being processed');
    }
    if (doc.sync && doc.sync.status !== 'failed') {
      throw new ConflictException('Takeoff has already been sent to accounting');
    }
    doc.status = doc.pages.length ? 'extracting' : 'ingesting';
    await this.store.save(doc);
    void this.process(doc);
    return doc;
  }

  private async process(doc: BidDocument): Promise<void> {
    try {
      let fromSnapshot = false;
      if (doc.pages.length === 0) {
        ({ pages: doc.pages, fromSnapshot } = await this.readPages(doc));
        doc.status = 'extracting';
        await this.store.save(doc);
      }
      // Index for semantic search alongside extraction. Best effort: search re-checks before each
      // query and falls back to keywords, so a failed embedding call never fails the document.
      void this.hybrid.index(doc).catch((err) => this.log.warn(`${doc.id}: not indexed for semantic search: ${err.message}`));
      const started = Date.now();
      const response = await this.provider.extract({ documentSha256: doc.sha256, pages: doc.pages });
      const { items, rejected } = validateExtraction(
        response,
        doc.pages,
        { ocrLowConfidence: this.config.ocrLowConfidence, modelLowConfidence: this.config.modelLowConfidence },
        doc.id,
      );
      doc.items = items;
      doc.extraction = {
        provider: this.provider.name,
        model: this.provider.model,
        promptVersion: PROMPT_VERSION,
        createdAt: now(),
        durationMs: Date.now() - started,
        notes: fromSnapshot
          ? ['OCR tools are not installed on this machine, so stored page text for this file was used.', ...response.notes]
          : response.notes,
        rejected,
      };
      doc.status = 'review';
      doc.error = null;
      this.log.log(`${doc.id}: ${items.length} items, ${rejected.length} rejected`);
    } catch (err) {
      doc.status = 'failed';
      doc.error = (err as Error).message;
      this.log.error(`${doc.id} failed: ${doc.error}`);
    }
    await this.store.save(doc);
  }

  private item(doc: BidDocument, itemId: string): TakeoffItem {
    const item = doc.items.find((i) => i.id === itemId);
    if (!item) throw new NotFoundException(`Item ${itemId} not found`);
    return item;
  }

  private assertEditable(doc: BidDocument) {
    if (doc.status !== 'review') {
      throw new ConflictException(`Document is ${doc.status}; items can only be changed during review`);
    }
  }

  async updateItem(id: string, itemId: string, body: unknown, by = 'estimator'): Promise<BidDocument> {
    const doc = this.get(id);
    this.assertEditable(doc);
    const item = this.item(doc, itemId);
    const { note, ...fields } = (body ?? {}) as Record<string, unknown>;
    const parsed = ItemPatchSchema.safeParse(fields);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    }
    const record = item as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(parsed.data)) {
      if (JSON.stringify(record[field]) === JSON.stringify(value)) continue;
      item.edits.push({ at: now(), by, field, from: record[field], to: value, note: typeof note === 'string' ? note : undefined });
      record[field] = value;
    }
    if (item.status === 'approved' || item.status === 'ready') item.status = 'needs_review';
    await this.store.save(doc);
    return doc;
  }

  /**
   * Items with blocking flags (ungrounded, quantity not in source) can only be approved once the
   * estimator has corrected them or written down why the value is right anyway.
   */
  async approveItem(id: string, itemId: string, note?: string, by = 'estimator'): Promise<BidDocument> {
    const doc = this.get(id);
    this.assertEditable(doc);
    const item = this.item(doc, itemId);
    const blocking = item.flags.filter((f) => f.blocking);
    if (blocking.length && item.edits.length === 0 && !note?.trim()) {
      throw new BadRequestException(
        `Item has unresolved issues (${blocking.map((f) => f.code).join(', ')}). Correct it or add an override note.`,
      );
    }
    if (note?.trim()) item.edits.push({ at: now(), by, field: 'status', from: item.status, to: 'approved', note });
    item.status = 'approved';
    await this.store.save(doc);
    return doc;
  }

  async rejectItem(id: string, itemId: string, note?: string, by = 'estimator'): Promise<BidDocument> {
    const doc = this.get(id);
    this.assertEditable(doc);
    const item = this.item(doc, itemId);
    item.edits.push({ at: now(), by, field: 'status', from: item.status, to: 'rejected', note });
    item.status = 'rejected';
    await this.store.save(doc);
    return doc;
  }

  async approveTakeoff(id: string): Promise<BidDocument> {
    const doc = this.get(id);
    this.assertEditable(doc);
    const open = doc.items.filter((i) => i.status !== 'approved' && i.status !== 'rejected');
    if (open.length) throw new BadRequestException(`${open.length} item(s) still need a decision`);
    if (!doc.items.some((i) => i.status === 'approved')) throw new BadRequestException('No approved items');
    doc.status = 'approved';
    await this.store.save(doc);
    return doc;
  }

  buildPayload(doc: BidDocument): EstimatePayload {
    const lines = doc.items
      .filter((i) => i.status === 'approved' && !i.isAlternate)
      .map((i, idx) => ({
        lineNo: idx + 1,
        itemCode: i.specSection,
        description: i.description,
        quantity: i.quantity,
        unit: i.unit,
        memo: [i.itemRef, i.material.replace(/_/g, ' '), i.gauge ? `${i.gauge} ga` : null, i.finish]
          .filter(Boolean)
          .join(' | '),
      }));
    if (lines.length === 0) throw new BadRequestException('No approved base-bid items to send');
    return { externalId: doc.id, projectName: doc.filename.replace(/\.pdf$/i, ''), lines };
  }

  /** Kicks off the accounting sync in the background; the UI polls the document for progress. */
  async sync(id: string): Promise<BidDocument> {
    const doc = this.get(id);
    if (doc.status !== 'approved' && !(doc.status === 'synced' && doc.sync?.status === 'failed')) {
      throw new ConflictException('Approve the takeoff before sending it to accounting');
    }
    if (doc.sync && ['sending', 'accepted', 'posted'].includes(doc.sync.status)) {
      return doc; // already in flight or done; idempotent
    }
    const payload = this.buildPayload(doc);
    const contentHash = crypto.createHash('sha256').update(JSON.stringify(payload.lines)).digest('hex');
    doc.sync = {
      status: 'sending',
      idempotencyKey: `takeoff-${doc.id}-${contentHash.slice(0, 12)}`,
      attempts: doc.sync?.attempts ?? 0,
      lastError: null,
      sageEstimateId: null,
      history: [...(doc.sync?.history ?? []), { at: now(), event: `Sending ${payload.lines.length} lines` }],
    };
    await this.store.save(doc);
    void this.runSync(doc, payload);
    return doc;
  }

  private async runSync(doc: BidDocument, payload: EstimatePayload): Promise<void> {
    const sync = doc.sync!;
    const client = this.sage.withAttemptListener((info) => {
      sync.attempts++;
      const wait = info.delayMs ? `, retrying in ${(info.delayMs / 1000).toFixed(1)}s` : '';
      sync.history.push({ at: now(), event: `Attempt ${info.attempt}: ${info.message}${wait}` });
      void this.store.save(doc);
    });
    try {
      const result = await client.createEstimate(payload, sync.idempotencyKey);
      sync.sageEstimateId = result.estimateId;
      // The estimate is accepted; posting to the ledger is confirmed later by webhook.
      if (sync.status === 'sending') sync.status = 'accepted';
      sync.history.push({
        at: now(),
        event: `Accepted as ${result.estimateId}${result.replayed ? ' (idempotent replay)' : ''}; waiting for posted webhook`,
      });
    } catch (err) {
      sync.status = 'failed';
      sync.lastError = err instanceof SageApiError ? err.message : String(err);
      sync.history.push({ at: now(), event: `Failed: ${sync.lastError}` });
    }
    await this.store.save(doc);
  }

  /** Applies a verified webhook. Duplicate deliveries are acknowledged and ignored. */
  async applyWebhook(event: WebhookEvent): Promise<'applied' | 'duplicate' | 'unknown_document'> {
    if (!(await this.store.markEventProcessed(event.id))) return 'duplicate';
    const doc = this.store.get(event.data.externalId);
    if (!doc?.sync) return 'unknown_document';
    if (event.type === 'estimate.posted') {
      doc.sync.status = 'posted';
      doc.sync.sageEstimateId = event.data.estimateId;
      doc.status = 'synced';
      doc.sync.history.push({ at: now(), event: `Posted in accounting (${event.data.estimateId})` });
    } else {
      doc.sync.status = 'failed';
      doc.sync.lastError = event.data.reason ?? 'Posting failed in accounting';
      doc.sync.history.push({ at: now(), event: `Accounting rejected posting: ${doc.sync.lastError}` });
    }
    await this.store.save(doc);
    return 'applied';
  }
}
