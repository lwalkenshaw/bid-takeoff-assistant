import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { describe, expect, it } from 'vitest';
import { InMemoryVectorStore, PgVectorStore, cosineSimilarity, type StoredPassage, type VectorStore } from '../src/search/vector-store';

const passage = (id: string, documentId: string, embedding: number[]): StoredPassage => ({
  id,
  documentId,
  page: 1,
  heading: id,
  content: `text of ${id}`,
  embedding,
});

/** Real Postgres with the real pgvector extension, running in-process, so the SQL itself is tested. */
async function pgStore(dimensions = 3) {
  const db = new PGlite({ extensions: { vector } });
  const store = new PgVectorStore(db, dimensions);
  await store.init();
  return { db, store };
}

const stores: [string, () => Promise<VectorStore>][] = [
  ['in-memory', async () => new InMemoryVectorStore()],
  ['pgvector', async () => (await pgStore()).store],
];

describe.each(stores)('%s vector store', (_name, make) => {
  it('returns the nearest passages first, with cosine similarity', async () => {
    const store = await make();
    await store.replaceDocument('doc_a', 'm1', [passage('a1', 'doc_a', [1, 0, 0]), passage('a2', 'doc_a', [0, 1, 0])]);
    const matches = await store.query('m1', { embedding: [0.9, 0.1, 0], limit: 5 });
    expect(matches.map((m) => m.id)).toEqual(['a1', 'a2']);
    expect(matches[0].similarity).toBeCloseTo(cosineSimilarity([0.9, 0.1, 0], [1, 0, 0]), 5);
  });

  it('can restrict a query to some documents, and respects the limit', async () => {
    const store = await make();
    await store.replaceDocument('doc_a', 'm1', [passage('a1', 'doc_a', [1, 0, 0])]);
    await store.replaceDocument('doc_b', 'm1', [passage('b1', 'doc_b', [1, 0, 0]), passage('b2', 'doc_b', [0.9, 0.1, 0])]);
    expect((await store.query('m1', { embedding: [1, 0, 0], documentIds: ['doc_b'], limit: 5 })).map((m) => m.id)).toEqual(['b1', 'b2']);
    expect(await store.query('m1', { embedding: [1, 0, 0], limit: 1 })).toHaveLength(1);
  });

  it('never compares vectors from different embedding models', async () => {
    const store = await make();
    await store.replaceDocument('doc_a', 'm1', [passage('a1', 'doc_a', [1, 0, 0])]);
    expect(await store.query('m2', { embedding: [1, 0, 0], limit: 5 })).toEqual([]);
    expect(await store.passageIds('doc_a', 'm2')).toEqual([]);
  });

  it('replacing a document drops passages that no longer exist', async () => {
    const store = await make();
    await store.replaceDocument('doc_a', 'm1', [passage('a1', 'doc_a', [1, 0, 0]), passage('a2', 'doc_a', [0, 1, 0])]);
    await store.replaceDocument('doc_a', 'm1', [passage('a2', 'doc_a', [0, 0, 1]), passage('a3', 'doc_a', [1, 0, 0])]);
    expect((await store.passageIds('doc_a', 'm1')).sort()).toEqual(['a2', 'a3']);
    const [top] = await store.query('m1', { embedding: [0, 0, 1], limit: 1 });
    expect(top.id).toBe('a2'); // updated in place, not duplicated
  });
});

describe('PgVectorStore', () => {
  it('init is safe to run twice and creates the HNSW cosine index', async () => {
    const { db, store } = await pgStore();
    await store.init();
    const { rows } = await db.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE tablename = 'passage_embeddings' AND indexname = 'passage_embeddings_hnsw_idx'",
    );
    expect(rows[0].indexdef).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
  });

  it('refuses to start when the configured vector size no longer matches the table', async () => {
    const { db } = await pgStore(3);
    await expect(new PgVectorStore(db, 4).init()).rejects.toThrow(/stores 3-dimension vectors but EMBEDDINGS_DIMENSIONS is 4/);
  });

  it('rejects a vector of the wrong size instead of storing it', async () => {
    const { store } = await pgStore(3);
    await expect(store.replaceDocument('doc_a', 'm1', [passage('a1', 'doc_a', [1, 0])])).rejects.toThrow();
    expect(await store.passageIds('doc_a', 'm1')).toEqual([]);
  });
});
