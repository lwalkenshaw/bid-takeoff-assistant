'use client';

import { useState } from 'react';
import { MATERIALS, UNITS, type TakeoffItem } from '@bta/shared';

type Draft = Pick<
  TakeoffItem,
  'specSection' | 'description' | 'material' | 'gauge' | 'finish' | 'quantity' | 'unit' | 'isAlternate'
>;

const FIELDS: (keyof Draft)[] = ['specSection', 'description', 'material', 'gauge', 'finish', 'quantity', 'unit', 'isAlternate'];

function toDraft(item: TakeoffItem): Draft {
  return Object.fromEntries(FIELDS.map((f) => [f, item[f]])) as Draft;
}

interface Props {
  item: TakeoffItem;
  editable: boolean;
  onSave: (patch: Partial<Draft> & { note?: string }) => Promise<void>;
  onApprove: (note?: string) => Promise<void>;
  onReject: (note?: string) => Promise<void>;
}

export function ItemEditor({ item, editable, onSave, onApprove, onReject }: Props) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(item));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const original = toDraft(item);
  const changed = FIELDS.filter((f) => JSON.stringify(draft[f]) !== JSON.stringify(original[f]));
  const blocking = item.flags.filter((f) => f.blocking);
  const needsJustification = blocking.length > 0 && item.edits.length === 0 && changed.length === 0;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const cls = (f: keyof Draft) => (changed.includes(f) ? 'changed' : '');

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
      setNote('');
    } finally {
      setBusy(false);
    }
  }

  async function saveThen(next?: () => Promise<void>) {
    if (changed.length) {
      const patch = Object.fromEntries(changed.map((f) => [f, draft[f]])) as Partial<Draft>;
      await onSave({ ...patch, note: note || undefined });
    }
    if (next) await next();
  }

  return (
    <div className="editor">
      <div className="summary-bar" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>
          Item {item.itemRef ?? '(no ref)'} <span className={`pill pill-${item.status}`}>{item.status.replace('_', ' ')}</span>
        </h2>
        <span className="muted" style={{ fontSize: 12 }}>
          Model confidence {Math.round(item.modelConfidence * 100)}%
        </span>
      </div>

      {item.flags.length > 0 && (
        <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>
          {item.flags.map((f) => (
            <li key={f.code}>
              <span className={`flag ${f.blocking ? 'flag-block' : 'flag-warn'}`}>{f.code.replace(/_/g, ' ').toLowerCase()}</span>{' '}
              {f.message}
            </li>
          ))}
        </ul>
      )}

      <fieldset disabled={!editable || busy} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="form-grid">
          <label className="wide">
            Description
            <input className={cls('description')} value={draft.description} onChange={(e) => set('description', e.target.value)} />
          </label>
          <label>
            Spec section
            <input className={`mono ${cls('specSection')}`} value={draft.specSection} onChange={(e) => set('specSection', e.target.value)} />
          </label>
          <label>
            Material
            <select className={cls('material')} value={draft.material} onChange={(e) => set('material', e.target.value as Draft['material'])}>
              {MATERIALS.map((m) => (
                <option key={m} value={m}>{m.replace(/_/g, ' ')}</option>
              ))}
            </select>
          </label>
          <label>
            Quantity
            <input
              className={`mono ${cls('quantity')}`}
              type="number"
              min={0}
              step="any"
              value={draft.quantity}
              onChange={(e) => set('quantity', Number(e.target.value))}
            />
          </label>
          <label>
            Unit
            <select className={cls('unit')} value={draft.unit} onChange={(e) => set('unit', e.target.value as Draft['unit'])}>
              {UNITS.map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
          </label>
          <label>
            Gauge
            <input
              className={`mono ${cls('gauge')}`}
              type="number"
              value={draft.gauge ?? ''}
              placeholder="n/a"
              onChange={(e) => set('gauge', e.target.value === '' ? null : Number(e.target.value))}
            />
          </label>
          <label>
            Finish
            <input className={cls('finish')} value={draft.finish ?? ''} onChange={(e) => set('finish', e.target.value || null)} />
          </label>
          <label className="checkbox full">
            <input type="checkbox" checked={draft.isAlternate} onChange={(e) => set('isAlternate', e.target.checked)} />
            Alternate (excluded from the base bid sent to accounting)
          </label>
          <label className="full">
            Note {needsJustification ? '(required to approve without changes)' : '(optional, kept in the audit trail)'}
            <input value={note} placeholder="e.g. Checked against drawing A-201" onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>

        <div className="btn-row" style={{ marginTop: 12 }}>
          <button className="btn btn-ok" onClick={() => act(() => saveThen(() => onApprove(note || undefined)))} disabled={needsJustification && !note.trim()}>
            {changed.length ? 'Save and approve' : 'Approve'}
          </button>
          {changed.length > 0 && (
            <button className="btn" onClick={() => act(() => saveThen())}>
              Save changes
            </button>
          )}
          <button className="btn btn-danger" onClick={() => act(() => onReject(note || undefined))}>
            Reject
          </button>
          {changed.length > 0 && (
            <button className="btn" onClick={() => setDraft(original)}>
              Undo
            </button>
          )}
        </div>
      </fieldset>

      {item.edits.length > 0 && (
        <details style={{ marginTop: 12 }} open>
          <summary>Audit trail ({item.edits.length})</summary>
          <ul className="timeline" style={{ marginTop: 6 }}>
            {item.edits.map((e, i) => (
              <li key={i}>
                <span className="mono">{e.field}</span>: {JSON.stringify(e.from)} → {JSON.stringify(e.to)}
                {e.note && <span className="muted"> · "{e.note}"</span>}
                <span className="muted"> · {e.by}, {new Date(e.at).toLocaleTimeString()}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
