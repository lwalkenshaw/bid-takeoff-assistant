import type { EmbedKind, Embedder } from '../../src/embeddings/embedder';
import { tokens } from '../../src/extraction/grounding';

/**
 * A tiny stand-in for an embedding model, for tests only. Words that mean the same thing are
 * mapped to one concept and each concept to one dimension, so "guarantee" lands next to
 * "warranty" the way a real model would put them, deterministically and with no network.
 * It tests the plumbing (indexing, fusion, storage), not retrieval quality: that is what the
 * search eval measures with recorded vectors from the real model.
 */
const SYNONYMS: Record<string, string> = {
  guarantee: 'warranty',
  guaranteed: 'warranty',
  checks: 'verify',
  check: 'verify',
  amounts: 'quantities',
  amount: 'quantities',
  colour: 'color',
};

export class FakeEmbedder implements Embedder {
  readonly name = 'fake';
  readonly model = 'fake-embed-1';
  calls: { texts: string[]; kind: EmbedKind }[] = [];

  constructor(readonly dimensions = 64) {}

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const raw of tokens(text)) {
      const word = SYNONYMS[raw] ?? raw;
      let h = 0;
      for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % this.dimensions] += 1;
    }
    return v;
  }

  async embed(texts: string[], kind: EmbedKind): Promise<number[][]> {
    this.calls.push({ texts, kind });
    return texts.map((t) => this.vector(t));
  }
}
