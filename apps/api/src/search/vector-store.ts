/**
 * Where passage vectors live.
 *
 * Two implementations behind one interface: Postgres with pgvector (set DATABASE_URL), and an
 * in-memory store so the demo still runs with no database. Keyword ranking stays in
 * spec-search.ts on purpose: its fuzzy OCR matching ("toamed" for "foamed") is not something
 * plain Postgres full-text search does.
 */

export interface StoredPassage {
  /** Stable id: document, page and character offset of the passage. */
  id: string;
  documentId: string;
  page: number;
  heading: string;
  content: string;
  embedding: number[];
}

export interface VectorMatch {
  id: string;
  /** Cosine similarity, 1 = same direction. */
  similarity: number;
}

export interface VectorQuery {
  embedding: number[];
  /** Restrict to these documents; all documents when omitted. */
  documentIds?: string[];
  limit: number;
}

export interface VectorStore {
  readonly name: string;
  /** Replaces everything stored for the document under this embedding model. */
  replaceDocument(documentId: string, embeddingModel: string, passages: StoredPassage[]): Promise<void>;
  /** Ids of the passages stored for a document, used to tell whether it needs (re)indexing. */
  passageIds(documentId: string, embeddingModel: string): Promise<string[]>;
  query(embeddingModel: string, query: VectorQuery): Promise<VectorMatch[]>;
}

export const VECTOR_STORE = Symbol('VECTOR_STORE');

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Brute-force cosine search. Fine for a few thousand passages; lost on restart and rebuilt on demand. */
export class InMemoryVectorStore implements VectorStore {
  readonly name = 'memory';
  private readonly byKey = new Map<string, StoredPassage[]>();

  private key(documentId: string, model: string) {
    return `${model}\n${documentId}`;
  }

  async replaceDocument(documentId: string, embeddingModel: string, passages: StoredPassage[]): Promise<void> {
    this.byKey.set(this.key(documentId, embeddingModel), passages);
  }

  async passageIds(documentId: string, embeddingModel: string): Promise<string[]> {
    return (this.byKey.get(this.key(documentId, embeddingModel)) ?? []).map((p) => p.id);
  }

  async query(embeddingModel: string, q: VectorQuery): Promise<VectorMatch[]> {
    const matches: VectorMatch[] = [];
    for (const [key, passages] of this.byKey) {
      if (!key.startsWith(`${embeddingModel}\n`)) continue;
      for (const p of passages) {
        if (q.documentIds && !q.documentIds.includes(p.documentId)) continue;
        matches.push({ id: p.id, similarity: cosineSimilarity(q.embedding, p.embedding) });
      }
    }
    return matches.sort((a, b) => b.similarity - a.similarity).slice(0, q.limit);
  }
}

/** The one method we need from a Postgres client. Both `pg.Pool` and PGlite (used in tests) fit. */
export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

const toVectorLiteral = (v: number[]) => `[${v.join(',')}]`;

/**
 * pgvector store. One table, an HNSW index for cosine distance, and the embedding model kept
 * per row so vectors from different models are never compared with each other.
 */
export class PgVectorStore implements VectorStore {
  readonly name = 'pgvector';

  constructor(private readonly db: SqlClient, private readonly dimensions: number) {
    if (!Number.isInteger(dimensions) || dimensions < 1) throw new Error('dimensions must be a positive whole number');
  }

  /** Creates the extension, table and indexes if they are missing. Safe to call on every start. */
  async init(): Promise<void> {
    await this.db.query('CREATE EXTENSION IF NOT EXISTS vector');
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS passage_embeddings (
        id              text PRIMARY KEY,
        document_id     text NOT NULL,
        page            integer NOT NULL,
        heading         text NOT NULL,
        content         text NOT NULL,
        embedding_model text NOT NULL,
        embedding       vector(${this.dimensions}) NOT NULL
      )`);
    // The column size is fixed when the table is created, so a changed setting must fail loudly
    // here instead of as a confusing insert error later.
    const { rows } = await this.db.query(
      `SELECT atttypmod AS dims FROM pg_attribute
       WHERE attrelid = 'passage_embeddings'::regclass AND attname = 'embedding'`,
    );
    const existing = Number(rows[0]?.dims);
    if (existing !== this.dimensions) {
      throw new Error(
        `passage_embeddings stores ${existing}-dimension vectors but EMBEDDINGS_DIMENSIONS is ${this.dimensions}. ` +
          'Drop the table to re-index with the new size: DROP TABLE passage_embeddings;',
      );
    }
    await this.db.query(
      'CREATE INDEX IF NOT EXISTS passage_embeddings_document_idx ON passage_embeddings (document_id, embedding_model)',
    );
    await this.db.query(
      'CREATE INDEX IF NOT EXISTS passage_embeddings_hnsw_idx ON passage_embeddings USING hnsw (embedding vector_cosine_ops)',
    );
  }

  async replaceDocument(documentId: string, embeddingModel: string, passages: StoredPassage[]): Promise<void> {
    // Two single statements instead of a transaction: a pool hands out a different connection per
    // query, so BEGIN/COMMIT through it would not be one transaction. Upsert first, then remove
    // passages that no longer exist, so a failure in between leaves extra rows, never missing ones.
    if (passages.length) {
      await this.db.query(
        `INSERT INTO passage_embeddings (id, document_id, page, heading, content, embedding_model, embedding)
         SELECT t.id, $1, t.page, t.heading, t.content, $2, t.embedding::vector
         FROM unnest($3::text[], $4::integer[], $5::text[], $6::text[], $7::text[])
           AS t(id, page, heading, content, embedding)
         ON CONFLICT (id) DO UPDATE SET
           page = EXCLUDED.page, heading = EXCLUDED.heading, content = EXCLUDED.content,
           embedding_model = EXCLUDED.embedding_model, embedding = EXCLUDED.embedding`,
        [
          documentId,
          embeddingModel,
          passages.map((p) => p.id),
          passages.map((p) => p.page),
          passages.map((p) => p.heading),
          passages.map((p) => p.content),
          passages.map((p) => toVectorLiteral(p.embedding)),
        ],
      );
    }
    await this.db.query('DELETE FROM passage_embeddings WHERE document_id = $1 AND NOT (id = ANY($2::text[]))', [
      documentId,
      passages.map((p) => p.id),
    ]);
  }

  async passageIds(documentId: string, embeddingModel: string): Promise<string[]> {
    const { rows } = await this.db.query(
      'SELECT id FROM passage_embeddings WHERE document_id = $1 AND embedding_model = $2',
      [documentId, embeddingModel],
    );
    return rows.map((r) => r.id as string);
  }

  async query(embeddingModel: string, q: VectorQuery): Promise<VectorMatch[]> {
    // <=> is cosine distance, so similarity is 1 - distance and the nearest rows sort first.
    const { rows } = await this.db.query(
      `SELECT id, 1 - (embedding <=> $1::vector) AS similarity
       FROM passage_embeddings
       WHERE embedding_model = $2 AND ($3::text[] IS NULL OR document_id = ANY($3))
       ORDER BY embedding <=> $1::vector
       LIMIT $4`,
      [toVectorLiteral(q.embedding), embeddingModel, q.documentIds ?? null, q.limit],
    );
    return rows.map((r) => ({ id: r.id as string, similarity: Number(r.similarity) }));
  }
}
