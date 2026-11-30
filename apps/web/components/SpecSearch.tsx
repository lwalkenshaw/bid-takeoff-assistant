'use client';

import { useState, type FormEvent } from 'react';
import type { SearchHit, SearchResult, SpecAnswer } from '@bta/shared';
import { api } from '@/lib/api';

/** A place in the document to show in the source pane: a search hit, or a quote behind an answer. */
export interface SourceTarget {
  page: number;
  text: string;
}

interface Props {
  documentId: string;
  /** Opens a passage or quote in the source pane, highlighted. */
  onOpen: (target: SourceTarget) => void;
}

const STATUS_LABEL: Record<SpecAnswer['status'], string> = {
  answered: 'Answer, checked against the document',
  not_in_documents: 'Not found in this document',
  unverified: 'Answer could not be verified',
};

/** Says which search found a passage, so a result is never a black box. */
function why(hit: SearchHit): string {
  const r = hit.retrieval;
  if (!r) return `matched: ${hit.matched.join(', ')}`;
  const parts: string[] = [];
  if (r.keywordRank) parts.push(`words #${r.keywordRank} (${hit.matched.join(', ')})`);
  if (r.vectorRank) parts.push(`meaning #${r.vectorRank}${r.similarity !== null ? `, similarity ${r.similarity.toFixed(2)}` : ''}`);
  return parts.join(' · ');
}

/**
 * Search and question answering over this document's pages. Search is hybrid (words plus
 * meaning) when embeddings are available. An answer always comes with the quotes behind it,
 * and each quote opens in the source pane.
 */
export function SpecSearch({ documentId, onOpen }: Props) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [answer, setAnswer] = useState<SpecAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'search' | 'ask' | null>(null);

  async function run(kind: 'search' | 'ask') {
    if (!query.trim()) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'search') {
        setAnswer(null);
        setResult(await api.search(documentId, query));
      } else {
        const a = await api.ask(documentId, query);
        setAnswer(a);
        setResult({ mode: a.searchMode, fallbackReason: null, hits: a.hits });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const hits = result?.hits ?? null;

  return (
    <div className="panel">
      <h2>Search or ask about this document</h2>
      <form
        className="btn-row"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void run('search');
        }}
      >
        <input
          style={{ flex: 1, minWidth: 200 }}
          value={query}
          placeholder='For example "corner trim gauge" or "How long is the finish warranty?"'
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn" type="submit" disabled={busy !== null || !query.trim()}>
          {busy === 'search' ? 'Searching…' : 'Search'}
        </button>
        <button className="btn btn-primary" type="button" disabled={busy !== null || !query.trim()} onClick={() => void run('ask')}>
          {busy === 'ask' ? 'Reading…' : 'Ask'}
        </button>
      </form>

      {error && <div className="error" style={{ marginTop: 8 }}>{error}</div>}

      {answer && (
        <div className={`answer answer-${answer.status}`}>
          <strong>{STATUS_LABEL[answer.status]}</strong>
          {answer.answer && <p style={{ margin: '4px 0' }}>{answer.answer}</p>}
          {answer.status === 'not_in_documents' && (
            <p className="muted" style={{ margin: '4px 0' }}>
              The passages found do not answer this. Nothing was guessed.
            </p>
          )}
          {answer.problems.length > 0 && (
            <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
              {answer.problems.map((p, i) => <li key={i}>{p}</li>)}
            </ul>
          )}
          {answer.citations.map((c, i) => (
            <button key={i} className="search-hit" style={{ marginTop: 4 }} disabled={!c.verified} onClick={() => onOpen({ page: c.page, text: c.quote })}>
              <span className={`flag ${c.verified ? 'flag-ok' : 'flag-block'}`}>{c.verified ? 'quote found' : 'quote not found'}</span>
              <span className="mono muted">p{c.page}{c.section ? ` · ${c.section}` : ''}</span> “{c.quote}”
            </button>
          ))}
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            <span className="mono">{answer.model}</span> via <span className="mono">{answer.provider}</span> · prompt{' '}
            <span className="mono">{answer.promptVersion}</span>
          </div>
        </div>
      )}

      {result && (
        <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
          {result.mode === 'hybrid' ? 'Hybrid search: words and meaning.' : 'Keyword search: words only.'}
          {result.fallbackReason ? ` ${result.fallbackReason}` : ''}
        </p>
      )}
      {hits && hits.length === 0 && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Nothing found in this document.
          {result?.mode === 'keyword' ? ' Keyword search matches words, so try the spec\'s own wording (for example "warranty" rather than "guarantee").' : ''}
        </p>
      )}
      {hits && hits.length > 0 && (
        <ul className="search-hits">
          {hits.map((h, i) => (
            <li key={`${h.page}-${h.heading}-${i}`}>
              <button className="search-hit" onClick={() => onOpen(h)}>
                {answer && <span className="mono muted">[{i + 1}] </span>}
                <span className="mono muted">
                  p{h.page}
                  {h.section ? ` · ${h.section}` : ''}
                </span>{' '}
                <strong>{h.heading}</strong>
                <span className="muted" style={{ display: 'block', fontSize: 12 }}>{why(h)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
