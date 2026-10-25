'use client';

import { useState, type FormEvent } from 'react';
import type { SearchHit } from '@bta/shared';
import { api } from '@/lib/api';

interface Props {
  documentId: string;
  /** Opens a hit in the source pane, highlighted. */
  onOpen: (hit: SearchHit) => void;
}

/** Keyword search over this document's pages. Every result links to the exact passage it came from. */
export function SpecSearch({ documentId, onOpen }: Props) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setHits(await api.search(documentId, query));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel">
      <h2>Search this document</h2>
      <form className="btn-row" onSubmit={submit}>
        <input
          style={{ flex: 1, minWidth: 200 }}
          value={query}
          placeholder='For example "corner trim gauge" or "warranty"'
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn" type="submit" disabled={busy || !query.trim()}>
          {busy ? 'Searching…' : 'Search'}
        </button>
      </form>
      {error && <div className="error" style={{ marginTop: 8 }}>{error}</div>}
      {hits && hits.length === 0 && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Not found in this document. Search matches words, so try the spec's own wording (for example "warranty" rather than
          "guarantee").
        </p>
      )}
      {hits && hits.length > 0 && (
        <ul className="search-hits">
          {hits.map((h) => (
            <li key={`${h.page}-${h.heading}-${h.score}`}>
              <button className="search-hit" onClick={() => onOpen(h)}>
                <span className="mono muted">
                  p{h.page}
                  {h.section ? ` · ${h.section}` : ''}
                </span>{' '}
                <strong>{h.heading}</strong>
                <span className="muted" style={{ display: 'block', fontSize: 12 }}>
                  matched: {h.matched.join(', ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
