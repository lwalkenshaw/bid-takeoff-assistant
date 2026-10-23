'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, BUSY_STATUSES, type DocumentSummary } from '@/lib/api';

export default function HomePage() {
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    api.list().then(setDocs).catch((e) => setError(`Cannot reach the API: ${e.message}`));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Poll while anything is still being processed.
  useEffect(() => {
    if (!docs.some((d) => BUSY_STATUSES.has(d.status))) return;
    const t = setTimeout(refresh, 1000);
    return () => clearTimeout(t);
  }, [docs, refresh]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) await api.upload(file);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="stack">
      <div>
        <h1>Bid documents</h1>
        <p className="muted" style={{ margin: 0 }}>
          Upload a spec, bid schedule or scanned drawing set. Line items are extracted, checked against the source,
          and queued for estimator review.
        </p>
      </div>

      <div
        className={`dropzone ${dragging ? 'active' : ''}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
      >
        <strong>{uploading ? 'Uploading…' : 'Drop PDFs here or click to choose'}</strong>
        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          Vector PDFs use the text layer; scans are denoised and OCR'd automatically.
        </div>
        <input ref={input} type="file" accept="application/pdf" multiple hidden onChange={(e) => void upload(e.target.files)} />
      </div>

      {error && <div className="error">{error}</div>}

      <div className="panel">
        <h2>Documents</h2>
        {docs.length === 0 ? (
          <p className="muted">Nothing yet. Try the two files in the samples folder.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th className="num">Pages</th>
                <th className="num">Items</th>
                <th className="num">Blocking issues</th>
                <th>Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td>
                    <Link href={`/documents/${d.id}`}>{d.filename}</Link>
                    {d.error && <div className="muted" style={{ fontSize: 12 }}>{d.error}</div>}
                  </td>
                  <td><span className={`pill pill-${d.status}`}>{d.status}</span></td>
                  <td className="num">{d.pageCount || '–'}</td>
                  <td className="num">{d.itemCount || '–'}</td>
                  <td className="num">{d.flaggedCount ? <span className="flag flag-block">{d.flaggedCount}</span> : '–'}</td>
                  <td className="muted">{new Date(d.uploadedAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
