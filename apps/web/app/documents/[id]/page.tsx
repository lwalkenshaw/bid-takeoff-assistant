'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { BidDocument, TakeoffItem } from '@bta/shared';
import { ItemEditor } from '@/components/ItemEditor';
import { SourceViewer } from '@/components/SourceViewer';
import { SpecSearch, type SourceTarget } from '@/components/SpecSearch';
import { api, BUSY_STATUSES } from '@/lib/api';

function FlagChips({ item }: { item: TakeoffItem }) {
  if (!item.flags.length) return <span className="muted">–</span>;
  return (
    <>
      {item.flags.map((f) => (
        <span key={f.code} className={`flag ${f.blocking ? 'flag-block' : 'flag-warn'}`} title={f.message}>
          {f.code.replace(/_/g, ' ').toLowerCase()}
        </span>
      ))}
    </>
  );
}

export default function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const [doc, setDoc] = useState<BidDocument | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [searchHit, setSearchHit] = useState<SourceTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.get(id).then(setDoc).catch((e) => setError(e.message));
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const syncInFlight = doc?.sync && ['sending', 'accepted'].includes(doc.sync.status);
  useEffect(() => {
    if (!doc || !(BUSY_STATUSES.has(doc.status) || syncInFlight)) return;
    const t = setTimeout(load, 1000);
    return () => clearTimeout(t);
  }, [doc, syncInFlight, load]);

  // Default to the first item that needs attention.
  useEffect(() => {
    if (!doc || selectedId) return;
    const first = doc.items.find((i) => i.status === 'needs_review') ?? doc.items[0];
    if (first) {
      setSelectedId(first.id);
      setPage(first.source.page);
    }
  }, [doc, selectedId]);

  async function run(fn: () => Promise<BidDocument>) {
    setError(null);
    try {
      setDoc(await fn());
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  }

  if (!doc) return <div className="muted">{error ?? 'Loading…'}</div>;

  const selected = doc.items.find((i) => i.id === selectedId) ?? null;
  const editable = doc.status === 'review';
  const decided = doc.items.filter((i) => i.status === 'approved' || i.status === 'rejected').length;
  const blocking = doc.items.filter((i) => i.status !== 'rejected' && i.flags.some((f) => f.blocking) && i.edits.length === 0).length;
  const select = (item: TakeoffItem) => {
    setSelectedId(item.id);
    setSearchHit(null);
    setPage(item.source.page);
  };
  const openHit = (hit: SourceTarget) => {
    setSearchHit(hit);
    setPage(hit.page);
  };

  return (
    <div className="stack">
      <div>
        <Link href="/" style={{ fontSize: 12 }}>← All documents</Link>
        <div className="summary-bar">
          <h1>
            {doc.filename} <span className={`pill pill-${doc.status}`}>{doc.status}</span>
          </h1>
          {(doc.status === 'review' || doc.status === 'failed') && (
            <button className="btn" onClick={() => run(() => api.reextract(doc.id)).catch(() => {})}>
              Re-run extraction
            </button>
          )}
        </div>
        {doc.extraction && (
          <div className="meta">
            <span>Extractor <span className="mono">{doc.extraction.provider}</span></span>
            <span>Model <span className="mono">{doc.extraction.model}</span></span>
            <span>Prompt <span className="mono">{doc.extraction.promptVersion}</span></span>
            <span>{doc.pages.length} page(s), {doc.pages.filter((p) => p.method === 'ocr').length} scanned</span>
          </div>
        )}
      </div>

      {error && <div className="error">{error}</div>}
      {doc.status === 'failed' && <div className="error">Processing failed: {doc.error}</div>}
      {BUSY_STATUSES.has(doc.status) && <div className="callout">{doc.status === 'ingesting' ? 'Reading pages and running OCR on scans…' : 'Extracting line items…'}</div>}

      {doc.extraction && (doc.extraction.notes.length > 0 || doc.extraction.rejected.length > 0) && (
        <div className="callout">
          {doc.extraction.notes.length > 0 && (
            <>
              <strong>Notes from extraction</strong>
              <ul>{doc.extraction.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </>
          )}
          {doc.extraction.rejected.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary>{doc.extraction.rejected.length} item(s) rejected by schema validation and never shown for approval</summary>
              {doc.extraction.rejected.map((r, i) => (
                <div key={i} style={{ marginTop: 6 }}>
                  <div className="mono" style={{ fontSize: 11 }}>{JSON.stringify(r.raw)}</div>
                  <ul>{r.reasons.map((reason, j) => <li key={j}>{reason}</li>)}</ul>
                </div>
              ))}
            </details>
          )}
        </div>
      )}

      {doc.pages.length > 0 && (
        <div className="review">
          <SourceViewer pages={doc.pages} page={page} onPageChange={setPage} item={selected}
            highlight={searchHit ? { page: searchHit.page, text: searchHit.text } : null}
            pdfUrl={api.pdfUrl(doc.id)}
            pageImageUrl={(n) => api.pageImageUrl(doc.id, n)}
          />

          <div className="stack">
            <SpecSearch documentId={doc.id} onOpen={openHit} />

            <div className="panel">
              <div className="summary-bar" style={{ marginBottom: 8 }}>
                <h2 style={{ margin: 0 }}>Takeoff</h2>
                <div className="counts">
                  <span>{decided}/{doc.items.length} decided</span>
                  {blocking > 0 && <span className="flag flag-block">{blocking} blocking</span>}
                </div>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Ref</th>
                    <th>Description</th>
                    <th>Section</th>
                    <th className="num">Qty</th>
                    <th>Unit</th>
                    <th>Checks</th>
                    <th>Conf.</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.items.map((item) => (
                    <tr
                      key={item.id}
                      className={`clickable ${item.id === selectedId ? 'selected' : ''} ${item.status === 'rejected' ? 'row-rejected' : ''}`}
                      onClick={() => select(item)}
                    >
                      <td className="mono">{item.itemRef ?? '–'}</td>
                      <td>
                        {item.description}
                        {item.isAlternate && <span className="muted"> (alt)</span>}
                      </td>
                      <td className="mono">{item.specSection}</td>
                      <td className="num">{item.quantity.toLocaleString()}</td>
                      <td className="mono">{item.unit}</td>
                      <td><FlagChips item={item} /></td>
                      <td>
                        <span className="confidence" title={`${Math.round(item.modelConfidence * 100)}%`}>
                          <span style={{ width: `${item.modelConfidence * 100}%` }} />
                        </span>
                      </td>
                      <td><span className={`pill pill-${item.status}`}>{item.status.replace('_', ' ')}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {selected && (
                <ItemEditor
                  key={`${selected.id}-${selected.edits.length}-${selected.status}`}
                  item={selected}
                  editable={editable}
                  onSave={(patch) => run(() => api.updateItem(doc.id, selected.id, patch))}
                  onApprove={(note) => run(() => api.approveItem(doc.id, selected.id, note))}
                  onReject={(note) => run(() => api.rejectItem(doc.id, selected.id, note))}
                />
              )}
            </div>

            <div className="panel">
              <h2>Send to accounting</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                Approved base-bid items are posted as one estimate. Alternates and rejected items are left out. Retries reuse the
                same idempotency key, so a timeout can never create a duplicate.
              </p>
              <div className="btn-row">
                <button
                  className="btn"
                  disabled={doc.status !== 'review' || decided < doc.items.length}
                  onClick={() => run(() => api.approveTakeoff(doc.id)).catch(() => {})}
                >
                  Approve takeoff
                </button>
                <button
                  className="btn btn-primary"
                  disabled={doc.status !== 'approved' || !!syncInFlight}
                  onClick={() => run(() => api.sync(doc.id)).catch(() => {})}
                >
                  {doc.sync?.status === 'failed' ? 'Retry send' : 'Send to Sage Intacct'}
                </button>
                {doc.sync && <span className={`pill pill-${doc.sync.status}`}>{doc.sync.status}</span>}
                {doc.sync?.sageEstimateId && <span className="mono">{doc.sync.sageEstimateId}</span>}
              </div>
              {doc.sync && (
                <ul className="timeline" style={{ marginTop: 12 }}>
                  {doc.sync.history.map((h, i) => (
                    <li key={i}>
                      <span className="muted mono">{new Date(h.at).toLocaleTimeString()}</span> {h.event}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
