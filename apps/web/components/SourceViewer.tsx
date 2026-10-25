'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PageText, TakeoffItem } from '@bta/shared';

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Finds the quote in the page text, ignoring whitespace differences (layout spacing, line wraps). */
export function locateQuote(text: string, quote: string): [number, number] | null {
  const parts = quote.split(/\s+/).filter(Boolean).map(escapeRegex);
  if (!parts.length) return null;
  const match = new RegExp(parts.join('\\s+'), 'i').exec(text);
  return match ? [match.index, match.index + match[0].length] : null;
}

interface Props {
  pages: PageText[];
  page: number;
  onPageChange: (page: number) => void;
  item: TakeoffItem | null;
  /** A search result to highlight instead of the selected item's quote. */
  highlight?: { page: number; text: string } | null;
  pdfUrl: string;
  pageImageUrl: (page: number) => string;
}

export function SourceViewer({ pages, page, onPageChange, item, highlight, pdfUrl, pageImageUrl }: Props) {
  const current = pages.find((p) => p.page === page) ?? pages[0];
  const markRef = useRef<HTMLElement>(null);
  const [view, setView] = useState<'text' | 'image'>('text');

  const target = highlight ?? (item ? { page: item.source.page, text: item.source.quote } : null);
  const span = useMemo(() => {
    if (!target || !current || target.page !== current.page) return null;
    return locateQuote(current.text, target.text);
  }, [target?.page, target?.text, current]);

  useEffect(() => {
    markRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [span, item?.id, highlight?.text]);

  if (!current) return <div className="panel muted">No pages yet.</div>;

  const showsItem = !highlight && item && item.source.page === current.page;

  return (
    <div className="panel source">
      <div className="summary-bar" style={{ marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>Source</h2>
        <a href={pdfUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
          Open original PDF ↗
        </a>
      </div>
      <div className="page-tabs">
        {pages.map((p) => (
          <button key={p.page} className={`page-tab ${p.page === current.page ? 'active' : ''}`} onClick={() => onPageChange(p.page)}>
            p{p.page}
            {p.method === 'ocr' ? ' · scan' : ''}
          </button>
        ))}
      </div>
      <div className="meta" style={{ marginBottom: 8, alignItems: 'center' }}>
        <span className="view-toggle">
          <button className={view === 'text' ? 'active' : ''} onClick={() => setView('text')}>Extracted text</button>
          <button className={view === 'image' ? 'active' : ''} onClick={() => setView('image')}>Page image</button>
        </span>
        {current.method === 'text' ? (
          <span>Native text layer</span>
        ) : (
          <span>
            OCR confidence <strong className="mono">{current.ocrConfidence}%</strong>
            {current.rawOcrConfidence != null && (
              <> (raw scan {current.rawOcrConfidence}%, improved by denoising)</>
            )}
          </span>
        )}
      </div>
      {showsItem && !span && (
        <div className="error" style={{ marginBottom: 8 }}>
          The model's quote for this item does not appear verbatim on page {current.page}:
          <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>"{item!.source.quote}"</div>
        </div>
      )}
      {view === 'image' ? (
        <div className="page-image">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={pageImageUrl(current.page)} alt={`Page ${current.page}`} />
        </div>
      ) : (
        <pre className="page-text">
          {span ? (
            <>
              {current.text.slice(0, span[0])}
              <mark ref={markRef}>{current.text.slice(span[0], span[1])}</mark>
              {current.text.slice(span[1])}
            </>
          ) : (
            current.text
          )}
        </pre>
      )}
    </div>
  );
}
