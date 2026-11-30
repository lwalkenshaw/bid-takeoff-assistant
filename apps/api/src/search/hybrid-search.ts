/**
 * Hybrid retrieval: keyword (BM25) and vector (embedding) search, merged by rank.
 *
 * Why both: keyword search finds exact terms, part numbers and OCR-damaged words; vector search
 * finds paraphrases ("guarantee" for "warranty"). Neither list's scores are comparable with the
 * other's, so the two are merged by position with reciprocal rank fusion, not by score.
 *
 * If embeddings are unavailable (switched off, no key, or no recorded vector in replay mode) the
 * result is the keyword list, with the reason attached, so search never fails because of them.
 */
import type { SearchHit, SearchResult } from '@bta/shared';
import { EmbeddingFixtureMissingError, type Embedder } from '../embeddings/embedder';
import { chunkDocument, rankPassages, type Passage, type SearchableDocument } from './spec-search';
import type { VectorStore } from './vector-store';

export const HYBRID_SEARCH = Symbol('HYBRID_SEARCH');

/** How many candidates each list contributes before fusion. */
const CANDIDATE_POOL = 20;
/** Standard RRF constant: damps the gap between rank 1 and rank 2 so one list cannot dominate. */
const RRF_K = 60;

export function passageId(p: Pick<Passage, 'documentId' | 'page' | 'start'>): string {
  return `${p.documentId}:${p.page}:${p.start}`;
}

/** Reciprocal rank fusion. Each list is ids in rank order; returns ids by fused score, best first. */
export function fuseRanks(lists: string[][], k = RRF_K): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
  }
  return [...scores.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}

export interface HybridSearchOptions {
  /** Vector hits below this cosine similarity are ignored. */
  minSimilarity?: number;
  log?: (message: string) => void;
}

export class HybridSearch {
  /** Documents known to be indexed in this process, keyed by id, with a fingerprint of their passages. */
  private readonly indexed = new Map<string, string>();

  constructor(
    private readonly embedder: Embedder | null,
    private readonly store: VectorStore,
    private readonly options: HybridSearchOptions = {},
  ) {}

  get enabled(): boolean {
    return this.embedder !== null;
  }

  /** Embeds a document's passages and stores them. Skips the work when the store is already current. */
  async index(doc: SearchableDocument): Promise<number> {
    if (!this.embedder) return 0;
    const passages = chunkDocument(doc);
    const ids = passages.map(passageId);
    const fingerprint = `${this.embedder.model}|${ids.join(',')}`;
    if (this.indexed.get(doc.id) === fingerprint) return 0;

    const stored = new Set(await this.store.passageIds(doc.id, this.embedder.model));
    const current = stored.size === ids.length && ids.every((id) => stored.has(id));
    if (!current) {
      const vectors = await this.embedder.embed(passages.map((p) => p.text), 'document');
      await this.store.replaceDocument(
        doc.id,
        this.embedder.model,
        passages.map((p, i) => ({
          id: ids[i],
          documentId: doc.id,
          page: p.page,
          heading: p.heading,
          content: p.text,
          embedding: vectors[i],
        })),
      );
    }
    this.indexed.set(doc.id, fingerprint);
    return current ? 0 : passages.length;
  }

  async search(docs: SearchableDocument[], query: string, limit = 5): Promise<SearchResult> {
    const passages = docs.flatMap(chunkDocument);
    const ranked = rankPassages(passages, query, CANDIDATE_POOL);
    const keywordHits = ranked.map((r) => r.hit);
    const keywordOnly = (fallbackReason: string | null): SearchResult => ({
      mode: 'keyword',
      fallbackReason,
      hits: keywordHits.slice(0, limit),
    });
    if (!this.embedder) return keywordOnly(null);
    if (!passages.length) return keywordOnly(null);

    let vectorMatches;
    try {
      for (const doc of docs) await this.index(doc);
      const [queryVector] = await this.embedder.embed([query], 'query');
      vectorMatches = await this.store.query(this.embedder.model, {
        embedding: queryVector,
        documentIds: docs.map((d) => d.id),
        limit: CANDIDATE_POOL,
      });
    } catch (err) {
      const reason =
        err instanceof EmbeddingFixtureMissingError
          ? 'Semantic search needs an embedding that has not been recorded (set EMBEDDINGS_MODE=live with an API key to search by meaning). Showing keyword matches only.'
          : `Semantic search is unavailable (${(err as Error).message}). Showing keyword matches only.`;
      this.options.log?.(reason);
      return keywordOnly(reason);
    }

    const byId = new Map(passages.map((p) => [passageId(p), p]));
    const minSimilarity = this.options.minSimilarity ?? 0;
    const vectorList = vectorMatches.filter((m) => byId.has(m.id) && m.similarity >= minSimilarity);
    const keywordIds = ranked.map((r) => passageId(passages[r.index]));

    const fused = fuseRanks([keywordIds, vectorList.map((m) => m.id)]).slice(0, limit);
    const hits = fused.map(({ id, score }): SearchHit => {
      const p = byId.get(id)!;
      const keywordIndex = keywordIds.indexOf(id);
      const vectorIndex = vectorList.findIndex((m) => m.id === id);
      return {
        documentId: p.documentId,
        filename: p.filename,
        page: p.page,
        section: p.section,
        heading: p.heading,
        text: p.text,
        score: Math.round(score * 100000) / 100000,
        matched: keywordIndex >= 0 ? keywordHits[keywordIndex].matched : [],
        retrieval: {
          keywordRank: keywordIndex >= 0 ? keywordIndex + 1 : null,
          vectorRank: vectorIndex >= 0 ? vectorIndex + 1 : null,
          similarity: vectorIndex >= 0 ? Math.round(vectorList[vectorIndex].similarity * 1000) / 1000 : null,
        },
      };
    });
    return { mode: 'hybrid', fallbackReason: null, hits };
  }
}
