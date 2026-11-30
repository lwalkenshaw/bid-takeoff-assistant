import { describe, expect, it } from 'vitest';
import type { PageText } from '@bta/shared';
import { EmbeddingFixtureMissingError, type Embedder } from '../src/embeddings/embedder';
import { HybridSearch, fuseRanks } from '../src/search/hybrid-search';
import { InMemoryVectorStore } from '../src/search/vector-store';
import { FakeEmbedder } from './helpers/fake-embedder';

const page = (n: number, text: string): PageText => ({ page: n, text, method: 'text', ocrConfidence: null });

const doc = {
  id: 'doc_1',
  filename: 'spec.pdf',
  pages: [
    page(1, ['1.3 SUBMITTALS. Submit shop drawings showing panel layout.', "1.4 WARRANTY. Manufacturer's 20 year finish warranty."].join('\n')),
    page(2, ['2.1 ROOF PANELS. 24 gauge Galvalume coated steel.', '2.3 TRIM. Corner trim, 24 gauge galvanized steel.'].join('\n')),
  ],
};

describe('fuseRanks', () => {
  it('puts a passage found by both lists above one that tops a single list', () => {
    const fused = fuseRanks([['a', 'b', 'c'], ['b', 'd']]);
    expect(fused[0].id).toBe('b');
    expect(fused.map((f) => f.id)).toEqual(['b', 'a', 'd', 'c']);
  });

  it('is a plain reciprocal rank sum', () => {
    const [only] = fuseRanks([['a'], ['a']], 60);
    expect(only.score).toBeCloseTo(2 / 61);
  });
});

describe('HybridSearch', () => {
  it('finds a paraphrase that keyword search misses, and shows which list found it', async () => {
    const search = new HybridSearch(new FakeEmbedder(), new InMemoryVectorStore());
    const { mode, hits } = await search.search([doc], 'How long is the guarantee?');

    expect(mode).toBe('hybrid');
    expect(hits[0].heading).toMatch(/^1\.4 WARRANTY/);
    expect(hits[0].retrieval).toMatchObject({ keywordRank: null, vectorRank: 1 });
    expect(hits[0].matched).toEqual([]);
  });

  it('keeps exact keyword matches on top and reports both ranks', async () => {
    const search = new HybridSearch(new FakeEmbedder(), new InMemoryVectorStore());
    const { hits } = await search.search([doc], 'corner trim gauge');
    expect(hits[0].heading).toMatch(/^2\.3 TRIM/);
    expect(hits[0].retrieval?.keywordRank).toBe(1);
    expect(hits[0].retrieval?.vectorRank).toBe(1);
    expect(hits[0].matched).toEqual(['corner', 'trim', 'gauge']);
  });

  it('embeds a document once and reuses the stored vectors on later searches', async () => {
    const embedder = new FakeEmbedder();
    const search = new HybridSearch(embedder, new InMemoryVectorStore());
    await search.search([doc], 'warranty');
    await search.search([doc], 'gauge');
    const documentCalls = embedder.calls.filter((c) => c.kind === 'document');
    expect(documentCalls).toHaveLength(1);
    expect(documentCalls[0].texts).toHaveLength(4);
    expect(embedder.calls.filter((c) => c.kind === 'query')).toHaveLength(2);
  });

  it('skips embedding when another process already indexed the document in the shared store', async () => {
    const store = new InMemoryVectorStore();
    await new HybridSearch(new FakeEmbedder(), store).index(doc);
    const second = new FakeEmbedder();
    expect(await new HybridSearch(second, store).index(doc)).toBe(0);
    expect(second.calls).toHaveLength(0);
  });

  it('re-indexes when the page text changes', async () => {
    const embedder = new FakeEmbedder();
    const search = new HybridSearch(embedder, new InMemoryVectorStore());
    await search.index(doc);
    const changed = { ...doc, pages: [doc.pages[0], page(2, 'INTRO\n2.1 ROOF PANELS. 22 gauge steel.')] };
    expect(await search.index(changed)).toBe(4);
  });

  it('drops vector hits below the similarity floor', async () => {
    const search = new HybridSearch(new FakeEmbedder(), new InMemoryVectorStore(), { minSimilarity: 0.99 });
    const { mode, hits } = await search.search([doc], 'How long is the guarantee?');
    expect(mode).toBe('hybrid');
    expect(hits).toEqual([]);
  });

  it('with embeddings off, it is plain keyword search', async () => {
    const search = new HybridSearch(null, new InMemoryVectorStore());
    expect(search.enabled).toBe(false);
    const result = await search.search([doc], 'warranty');
    expect(result).toMatchObject({ mode: 'keyword', fallbackReason: null });
    expect(result.hits[0].retrieval).toBeUndefined();
    expect((await search.search([doc], 'guarantee')).hits).toEqual([]);
  });

  it('falls back to keyword results, with the reason, when an embedding is not recorded', async () => {
    const failing: Embedder = {
      name: 'replay:fixtures',
      model: 'voyage-4',
      dimensions: 8,
      embed: async () => {
        throw new EmbeddingFixtureMissingError('No recorded voyage-4 embedding');
      },
    };
    const logged: string[] = [];
    const search = new HybridSearch(failing, new InMemoryVectorStore(), { log: (m) => logged.push(m) });
    const result = await search.search([doc], 'warranty');
    expect(result.mode).toBe('keyword');
    expect(result.fallbackReason).toMatch(/not been recorded.*EMBEDDINGS_MODE=live/);
    expect(result.hits[0].heading).toMatch(/^1\.4 WARRANTY/);
    expect(logged).toHaveLength(1);
  });

  it('falls back when the embedding API is down, instead of failing the search', async () => {
    const down: Embedder = { name: 'voyage', model: 'voyage-4', dimensions: 8, embed: async () => { throw new Error('Embedding API returned 503'); } };
    const result = await new HybridSearch(down, new InMemoryVectorStore()).search([doc], 'warranty');
    expect(result.mode).toBe('keyword');
    expect(result.fallbackReason).toMatch(/503/);
    expect(result.hits).not.toHaveLength(0);
  });
});
