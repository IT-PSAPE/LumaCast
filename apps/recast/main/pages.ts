import { copyFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import type { PDFiumDocument, PDFiumLibrary, PDFiumPage } from '@hyzyla/pdfium';
import { runEngine } from '@lumacast/media-tools';
import sharp from 'sharp';
import type { PdfChoices } from '../shared/api';
import { ExportError, FileError } from './problems';
import { readBoundedFile } from './read-file';

const byteLimit = 128 * 1024 * 1024;
const textLimit = 20 * 1024 * 1024;
const picturePages = 100;
const pictureEdge = 1800;
const keepOpen = 30_000;
const textSearchTime = 250;

/** Holds the PDF used last, so turning pages does not load it again. One caller at a time. */
export class PdfReader {
  private turn: Promise<unknown> = Promise.resolve();
  private held?: { key: string; library: PDFiumLibrary; document: PDFiumDocument };
  private idle?: NodeJS.Timeout;

  use<T>(file: string, work: (document: PDFiumDocument) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    const result = this.turn.then(async () => {
      signal?.throwIfAborted();
      clearTimeout(this.idle);
      try { return await work(await this.open(file, signal)); }
      finally {
        this.idle = setTimeout(() => { this.turn = this.turn.then(() => this.close()); }, keepOpen);
        this.idle.unref();
      }
    });
    this.turn = result.catch(() => undefined);
    return result;
  }

  private async open(file: string, signal?: AbortSignal): Promise<PDFiumDocument> {
    const { size, mtimeMs } = await stat(file);
    const key = `${file}:${size}:${mtimeMs}`;
    if (this.held?.key === key) return this.held.document;
    this.close();
    const bytes = await readBoundedFile(file, byteLimit, signal);
    if (!bytes) throw new FileError({ code: 'pdf-too-large' });
    if (bytes.length === 0) throw new FileError({ code: 'locked-pdf' });
    const { PDFiumLibrary: Library } = await import('@hyzyla/pdfium');
    const library = await Library.init();
    try {
      const document = await library.loadDocument(bytes);
      this.held = { key, library, document };
      return document;
    } catch {
      library.destroy();
      throw new FileError({ code: 'locked-pdf' });
    }
  }

  close() {
    clearTimeout(this.idle);
    this.held?.document.destroy();
    this.held?.library.destroy();
    this.held = undefined;
  }
}

async function withPage<T>(document: PDFiumDocument, number: number, use: (page: PDFiumPage) => T | Promise<T>): Promise<T> {
  const page = document.getPage(number - 1);
  try { return await use(page); } finally { page.close(); }
}

/** `hasText` stays undefined when the first pages hold none and there was no time to look at all of them. */
export async function inspectPdf(document: PDFiumDocument): Promise<{ pages: number; hasText?: boolean }> {
  const pages = document.getPageCount();
  if (pages === 0) throw new FileError({ code: 'locked-pdf' });
  const started = performance.now();
  for (let number = 1; number <= pages; number++) {
    if (await withPage(document, number, (page) => /\S/.test(page.getText()))) return { pages, hasText: true };
    if (number < pages && performance.now() - started > textSearchTime) return { pages };
    await setImmediate();
  }
  return { pages, hasText: false };
}

export function pagePicture(document: PDFiumDocument, number: number, edge: number, format: 'jpeg' | 'png'): Promise<Buffer> {
  return withPage(document, number, async (page) => {
    const { originalWidth, originalHeight } = page.getOriginalSize();
    const scale = edge / Math.max(originalWidth, originalHeight);
    const { data } = await page.render({
      width: Math.max(1, Math.round(originalWidth * scale)),
      height: Math.max(1, Math.round(originalHeight * scale)),
      renderFormFields: false,
      render: ({ width, height, data: pixels }) => sharp(pixels, { raw: { width, height, channels: 4 } })
        .flatten({ background: '#ffffff' }).toFormat(format).toBuffer(),
    });
    return Buffer.from(data);
  });
}

export function keptPages(pages: number, pagesOut: readonly number[] = []): number[] {
  const out = new Set(pagesOut);
  return Array.from({ length: pages }, (_, index) => index + 1).filter((number) => !out.has(number));
}

/** 1,2,3,7 becomes "1-3,7", as Ghostscript takes it. */
export function pageList(kept: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const number of kept) {
    const last = ranges.at(-1);
    if (last && last[1] === number - 1) last[1] = number;
    else ranges.push([number, number]);
  }
  return ranges.map(([first, last]) => first === last ? `${first}` : `${first}-${last}`).join(',');
}

const sizeSettings: Record<PdfChoices['size'], readonly string[]> = {
  // Pictures are stored again without loss; JPEGs pass through untouched.
  original: ['Color', 'Gray'].flatMap((colour) => [`-dDownsample${colour}Images=false`, `-dAutoFilter${colour}Images=false`, `-d${colour}ImageFilter=/FlateEncode`])
    .concat('-dDownsampleMonoImages=false'),
  smaller: ['-dPDFSETTINGS=/ebook', '-dDetectDuplicateImages=true'],
  smallest: ['-dPDFSETTINGS=/screen', '-dDetectDuplicateImages=true'],
};

interface Work { signal?: AbortSignal; onProgress?: (fraction: number) => void }

/** Writes `output.pdf` in `folder` with the kept pages. */
export async function writePdf(
  ghostscript: string | undefined, source: string, folder: string, pages: number, kept: readonly number[], size: PdfChoices['size'],
  { signal, onProgress }: Work = {},
): Promise<string> {
  if (kept.length === 0) throw new ExportError('empty-result');
  const destination = path.join(folder, 'output.pdf');
  const whole = kept.length === pages;
  if (whole && size === 'original') {
    await copyFile(source, destination);
    signal?.throwIfAborted();
    return destination;
  }
  if (!ghostscript) throw new ExportError('needs-ghostscript');
  let heard = '';
  await runEngine(ghostscript, [
    '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', '-sOutputFile=output.pdf', ...sizeSettings[size],
    ...(whole ? [] : [`-sPageList=${pageList(kept)}`]), '-f', source,
  ], {
    cwd: folder, signal,
    // Without -q it names each page as it goes.
    stdout(chunk) {
      heard = (heard + chunk.toString()).slice(-4000);
      const page = [...heard.matchAll(/^Page (\d+)\s*$/gm)].at(-1)?.[1];
      const position = page ? kept.indexOf(Number(page)) : -1;
      if (position >= 0) onProgress?.(position / kept.length);
    },
  });
  // Some PDFs are already smaller than Ghostscript can make them.
  if (whole && (await stat(destination)).size >= (await stat(source)).size) {
    await rm(destination);
    await copyFile(source, destination);
  }
  return destination;
}

export async function writePagePictures(document: PDFiumDocument, folder: string, kept: readonly number[], { signal, onProgress }: Work = {}) {
  if (kept.length === 0) throw new ExportError('empty-result');
  if (kept.length > picturePages) throw new ExportError('other', `Up to ${picturePages} pages can be saved as pictures.`);
  const files: { file: string; page: number }[] = [];
  for (const page of kept) {
    signal?.throwIfAborted();
    const file = path.join(folder, `page-${page}.png`);
    await writeFile(file, await pagePicture(document, page, pictureEdge, 'png'), { signal });
    files.push({ file, page });
    onProgress?.(files.length / kept.length);
  }
  return files;
}

export async function writePdfText(document: PDFiumDocument, destination: string, kept: readonly number[], { signal, onProgress }: Work = {}) {
  const pages: string[] = [];
  let bytes = 0;
  for (const number of kept) {
    const text = await withPage(document, number, (page) => page.getText().replaceAll('\r\n', '\n'));
    bytes += Buffer.byteLength(text) + 2;
    if (bytes > textLimit) throw new ExportError('too-much-text');
    pages.push(text);
    onProgress?.(pages.length / kept.length);
    await setImmediate();
    signal?.throwIfAborted();
  }
  if (!pages.some((page) => page.trim())) throw new ExportError('empty-result');
  await writeFile(destination, pages.join('\n\n'), { signal });
}
