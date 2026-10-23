import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ingestPdf } from '../src/ingestion/ingest';

const samples = path.resolve(__dirname, '..', '..', '..', 'samples');

function has(cmd: string): boolean {
  try {
    execFileSync(cmd, ['-v'], { stdio: 'ignore' });
    return true;
  } catch (e: any) {
    return e?.code !== 'ENOENT';
  }
}

const toolsPresent = has('pdftotext') && has('tesseract');

/** Integration tests against real binaries. Skipped when poppler/tesseract are not installed. */
describe.skipIf(!toolsPresent)('ingestPdf', () => {
  it('uses the text layer for a vector PDF', async () => {
    const pages = await ingestPdf(path.join(samples, 'spec-07-41-13-roof-panels.pdf'));
    expect(pages).toHaveLength(3);
    expect(pages.every((p) => p.method === 'text')).toBe(true);
    expect(pages[2].text).toMatch(/12,450/);
  });

  it('falls back to OCR for an image-only scan, and preprocessing beats the raw scan', async () => {
    const [page] = await ingestPdf(path.join(samples, 'scan-07-42-13-wall-panels.pdf'));
    expect(page.method).toBe('ocr');
    expect(page.ocrConfidence!).toBeGreaterThan(page.rawOcrConfidence!);
    expect(page.text).toMatch(/METAL WALL PANELS/);
  });
});
