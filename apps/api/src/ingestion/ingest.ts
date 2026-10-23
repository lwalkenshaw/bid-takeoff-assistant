import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { PageText } from '@bta/shared';

const run = promisify(execFile);

/** Pages with fewer non-whitespace characters than this are treated as scans and OCR'd. */
const MIN_TEXT_CHARS = 40;

export class ToolMissingError extends Error {}

async function exec(cmd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run(cmd, args, { maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      throw new ToolMissingError(
        `"${cmd}" is not installed. Install poppler-utils and tesseract-ocr, or run the stack with docker compose.`,
      );
    }
    throw err;
  }
}

export async function pageCount(pdfPath: string): Promise<number> {
  const info = await exec('pdfinfo', [pdfPath]);
  const match = info.match(/^Pages:\s+(\d+)/m);
  if (!match) throw new Error('Could not read page count; the file may not be a valid PDF');
  return Number(match[1]);
}

interface OcrResult {
  text: string;
  confidence: number;
}

/** Runs Tesseract once, producing both plain text and per-word confidences (TSV). */
async function tesseract(imagePath: string): Promise<OcrResult> {
  const base = imagePath.replace(/\.png$/, '');
  // psm 6 = assume a uniform block of text; works far better on spec tables than auto layout.
  await exec('tesseract', [imagePath, base, '--psm', '6', 'txt', 'tsv']);
  const [text, tsv] = await Promise.all([
    fs.readFile(`${base}.txt`, 'utf8'),
    fs.readFile(`${base}.tsv`, 'utf8'),
  ]);
  const confidences = tsv
    .split('\n')
    .slice(1)
    .map((line) => line.split('\t'))
    .filter((cols) => cols.length >= 12 && cols[11].trim() !== '' && Number(cols[10]) >= 0)
    .map((cols) => Number(cols[10]));
  const confidence = confidences.length
    ? confidences.reduce((a, b) => a + b, 0) / confidences.length
    : 0;
  return { text: text.trim(), confidence };
}

/**
 * OCRs one page twice: as rendered, and after denoising (median filter) and binarising.
 * Salt-and-pepper noise from cheap scanners wrecks table detection, and the cleaned
 * version usually wins by a wide margin, but we keep whichever scored higher.
 */
async function ocrPage(pdfPath: string, page: number, workDir: string): Promise<PageText> {
  const prefix = path.join(workDir, `p${page}`);
  await exec('pdftoppm', ['-r', '300', '-gray', '-png', '-singlefile', '-f', String(page), '-l', String(page), pdfPath, prefix]);
  const rendered = `${prefix}.png`;
  const cleaned = `${prefix}-clean.png`;
  await sharp(rendered).median(5).threshold(170).toFile(cleaned);

  const [raw, clean] = await Promise.all([tesseract(rendered), tesseract(cleaned)]);
  const best = clean.confidence >= raw.confidence ? clean : raw;
  return {
    page,
    text: best.text,
    method: 'ocr',
    ocrConfidence: Math.round(best.confidence * 10) / 10,
    rawOcrConfidence: Math.round(raw.confidence * 10) / 10,
  };
}

/** Renders one page to a PNG (cached), so reviewers can compare against the real scan. */
export async function renderPagePng(pdfPath: string, page: number, cacheDir: string, dpi = 110): Promise<string> {
  const prefix = path.join(cacheDir, `${path.basename(pdfPath, '.pdf')}-p${page}-${dpi}`);
  const file = `${prefix}.png`;
  try {
    await fs.access(file);
    return file;
  } catch {
    await fs.mkdir(cacheDir, { recursive: true });
    await exec('pdftoppm', ['-r', String(dpi), '-png', '-singlefile', '-f', String(page), '-l', String(page), pdfPath, prefix]);
    return file;
  }
}

/** Extracts text per page, falling back to OCR for pages without a usable text layer. */
export async function ingestPdf(pdfPath: string): Promise<PageText[]> {
  const total = await pageCount(pdfPath);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bta-ocr-'));
  try {
    const pages: PageText[] = [];
    for (let page = 1; page <= total; page++) {
      const text = await exec('pdftotext', ['-layout', '-f', String(page), '-l', String(page), pdfPath, '-']);
      if (text.replace(/\s/g, '').length >= MIN_TEXT_CHARS) {
        pages.push({ page, text: text.trimEnd(), method: 'text', ocrConfidence: null });
      } else {
        pages.push(await ocrPage(pdfPath, page, workDir));
      }
    }
    return pages;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
