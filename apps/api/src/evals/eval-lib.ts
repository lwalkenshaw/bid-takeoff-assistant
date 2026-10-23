import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PageText, TakeoffItem } from '@bta/shared';
import { ingestPdf } from '../ingestion/ingest';
import type { ExtractionProvider } from '../extraction/providers';
import { jaccard } from '../extraction/grounding';
import { validateExtraction, type ValidationOptions } from '../extraction/validate';

export interface GoldenItem {
  itemRef: string | null;
  specSection: string;
  description: string;
  material: string;
  gauge: number | null;
  quantity: number;
  unit: string;
  isAlternate: boolean;
}

export interface GoldenCase {
  name: string;
  file: string;
  notes?: string;
  expected: GoldenItem[];
}

export interface CaseResult {
  name: string;
  golden: number;
  predicted: number;
  rejectedBySchema: number;
  truePositives: number;
  /** Items that matched the golden set but carry a blocking flag (cost: estimator time). */
  falseAlarms: number;
  /** Wrong items (hallucinated or wrong values) that the guardrails flagged as blocking. */
  caughtErrors: number;
  /** Wrong items with no blocking flag. These could reach accounting unnoticed. Must be 0. */
  silentErrors: number;
  missed: string[];
  fieldAccuracy: number;
  details: { item: string; verdict: string; flags: string[] }[];
}

export interface EvalSummary {
  cases: CaseResult[];
  totals: {
    golden: number;
    truePositives: number;
    recall: number;
    rawPrecision: number;
    caughtErrors: number;
    silentErrors: number;
    falseAlarms: number;
    fieldAccuracy: number;
  };
  passed: boolean;
  thresholds: { minRecall: number; maxSilentErrors: number };
}

function matches(item: TakeoffItem, g: GoldenItem): boolean {
  return (
    item.specSection === g.specSection &&
    item.unit === g.unit &&
    item.quantity === g.quantity &&
    jaccard(item.description, g.description) >= 0.4
  );
}

export async function loadGolden(goldenDir: string): Promise<GoldenCase[]> {
  const files = (await fs.readdir(goldenDir)).filter((f) => f.endsWith('.json')).sort();
  return Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(goldenDir, f), 'utf8'))));
}

export async function sha256File(file: string): Promise<string> {
  return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

/**
 * Page text is snapshotted so evals are deterministic across machines (Tesseract versions
 * differ). Use liveIngest to re-run OCR, and updateSnapshots to refresh the stored text.
 */
export async function loadPages(
  pdfPath: string,
  sha: string,
  snapshotDir: string,
  opts: { liveIngest: boolean; updateSnapshots: boolean },
): Promise<PageText[]> {
  const snapshot = path.join(snapshotDir, `${sha.slice(0, 16)}.json`);
  if (!opts.liveIngest && !opts.updateSnapshots) {
    try {
      return JSON.parse(await fs.readFile(snapshot, 'utf8'));
    } catch {
      // fall through to live ingestion when no snapshot exists yet
    }
  }
  const pages = await ingestPdf(pdfPath);
  if (opts.updateSnapshots) {
    await fs.mkdir(snapshotDir, { recursive: true });
    await fs.writeFile(snapshot, JSON.stringify(pages, null, 2));
  }
  return pages;
}

export async function runEval(params: {
  repoRoot: string;
  provider: ExtractionProvider;
  validation: ValidationOptions;
  liveIngest?: boolean;
  updateSnapshots?: boolean;
  minRecall?: number;
}): Promise<EvalSummary> {
  const goldenDir = path.join(params.repoRoot, 'evals', 'golden');
  const snapshotDir = path.join(params.repoRoot, 'fixtures', 'pages');
  const cases = await loadGolden(goldenDir);
  const results: CaseResult[] = [];

  for (const c of cases) {
    const pdf = path.join(params.repoRoot, c.file);
    const sha = await sha256File(pdf);
    const pages = await loadPages(pdf, sha, snapshotDir, {
      liveIngest: !!params.liveIngest,
      updateSnapshots: !!params.updateSnapshots,
    });
    const response = await params.provider.extract({ documentSha256: sha, pages });
    const { items, rejected } = validateExtraction(response, pages, params.validation, 'eval');

    const unmatched = [...c.expected];
    let tp = 0;
    let falseAlarms = 0;
    let caught = 0;
    let silent = 0;
    let fieldsRight = 0;
    let fieldsTotal = 0;
    const details: CaseResult['details'] = [];

    for (const item of items) {
      const label = `${item.itemRef ?? '?'} ${item.description} (${item.quantity} ${item.unit})`;
      const flags = item.flags.map((f) => f.code);
      const blocking = item.flags.some((f) => f.blocking);
      const idx = unmatched.findIndex((g) => matches(item, g));
      if (idx >= 0) {
        const g = unmatched.splice(idx, 1)[0];
        tp++;
        if (blocking) falseAlarms++;
        for (const field of ['material', 'gauge', 'isAlternate'] as const) {
          fieldsTotal++;
          if (item[field] === g[field]) fieldsRight++;
        }
        details.push({ item: label, verdict: blocking ? 'correct, but flagged' : 'correct', flags });
      } else if (blocking) {
        caught++;
        details.push({ item: label, verdict: 'WRONG, caught by guardrails', flags });
      } else {
        silent++;
        details.push({ item: label, verdict: 'WRONG, NOT CAUGHT', flags });
      }
    }

    results.push({
      name: c.name,
      golden: c.expected.length,
      predicted: items.length,
      rejectedBySchema: rejected.length,
      truePositives: tp,
      falseAlarms,
      caughtErrors: caught,
      silentErrors: silent,
      missed: unmatched.map((g) => `${g.itemRef ?? '?'} ${g.description}`),
      fieldAccuracy: fieldsTotal ? fieldsRight / fieldsTotal : 1,
      details,
    });
  }

  const sum = (k: keyof CaseResult) => results.reduce((a, r) => a + (r[k] as number), 0);
  const golden = sum('golden');
  const predicted = sum('predicted');
  const tp = sum('truePositives');
  const minRecall = params.minRecall ?? 0.75;
  const fieldAcc = results.reduce((a, r) => a + r.fieldAccuracy * r.truePositives, 0) / Math.max(tp, 1);
  const totals = {
    golden,
    truePositives: tp,
    recall: golden ? tp / golden : 1,
    rawPrecision: predicted ? tp / predicted : 1,
    caughtErrors: sum('caughtErrors'),
    silentErrors: sum('silentErrors'),
    falseAlarms: sum('falseAlarms'),
    fieldAccuracy: fieldAcc,
  };
  return {
    cases: results,
    totals,
    passed: totals.recall >= minRecall && totals.silentErrors === 0,
    thresholds: { minRecall, maxSilentErrors: 0 },
  };
}

export function toMarkdown(s: EvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = [
    `# Extraction eval: ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Recall ${pct(s.totals.recall)} (min ${pct(s.thresholds.minRecall)}) · raw precision ${pct(s.totals.rawPrecision)} · ` +
      `field accuracy ${pct(s.totals.fieldAccuracy)}`,
    `Wrong items caught by guardrails: ${s.totals.caughtErrors} · silent errors: ${s.totals.silentErrors} (must be 0) · ` +
      `false alarms: ${s.totals.falseAlarms}`,
    '',
  ];
  for (const c of s.cases) {
    lines.push(`## ${c.name}`, '', '| Item | Verdict | Flags |', '|---|---|---|');
    for (const d of c.details) lines.push(`| ${d.item} | ${d.verdict} | ${d.flags.join(', ') || '-'} |`);
    if (c.missed.length) lines.push('', `Missed: ${c.missed.join('; ')}`);
    if (c.rejectedBySchema) lines.push('', `Rejected by schema validation: ${c.rejectedBySchema}`);
    lines.push('');
  }
  return lines.join('\n');
}
