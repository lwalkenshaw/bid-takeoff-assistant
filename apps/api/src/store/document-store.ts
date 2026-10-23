import fs from 'node:fs/promises';
import path from 'node:path';
import type { BidDocument } from '@bta/shared';

interface DbShape {
  documents: Record<string, BidDocument>;
  processedWebhookEvents: string[];
}

export const DOCUMENT_STORE = Symbol('DOCUMENT_STORE');

/**
 * Small JSON-file store so the demo runs with zero infrastructure. Writes are serialised and
 * atomic (temp file + rename), so a crash mid-write never corrupts the database.
 * Swap for Postgres by implementing the same methods; nothing else depends on the file format.
 */
export class DocumentStore {
  private db: DbShape = { documents: {}, processedWebhookEvents: [] };
  private writeChain: Promise<void> = Promise.resolve();
  private loaded = false;

  constructor(private readonly dataDir: string) {}

  get uploadsDir(): string {
    return path.join(this.dataDir, 'uploads');
  }

  private get dbPath(): string {
    return path.join(this.dataDir, 'db.json');
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    await fs.mkdir(this.uploadsDir, { recursive: true });
    try {
      this.db = JSON.parse(await fs.readFile(this.dbPath, 'utf8'));
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    this.loaded = true;
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.db, null, 2);
    this.writeChain = this.writeChain.then(async () => {
      const tmp = `${this.dbPath}.${process.pid}.tmp`;
      await fs.writeFile(tmp, snapshot);
      await fs.rename(tmp, this.dbPath);
    });
    return this.writeChain;
  }

  list(): BidDocument[] {
    return Object.values(this.db.documents).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  get(id: string): BidDocument | undefined {
    return this.db.documents[id];
  }

  findBySha(sha256: string): BidDocument | undefined {
    return Object.values(this.db.documents).find((d) => d.sha256 === sha256);
  }

  async save(doc: BidDocument): Promise<BidDocument> {
    this.db.documents[doc.id] = doc;
    await this.persist();
    return doc;
  }

  /** Records a webhook event id. Returns false if it was already processed (duplicate delivery). */
  async markEventProcessed(eventId: string): Promise<boolean> {
    if (this.db.processedWebhookEvents.includes(eventId)) return false;
    this.db.processedWebhookEvents.push(eventId);
    if (this.db.processedWebhookEvents.length > 5000) this.db.processedWebhookEvents.shift();
    await this.persist();
    return true;
  }

  pdfPath(id: string): string {
    return path.join(this.uploadsDir, `${id}.pdf`);
  }
}
