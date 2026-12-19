import { writeFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import type { PDFiumDocument, PDFiumPage } from '@hyzyla/pdfium';
import sharp from 'sharp';
import { readBoundedFile } from './data';
import { runTool } from './media';

export async function withPdf<T>(source: string, use: (document: PDFiumDocument) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
  const bytes = await readBoundedFile(source, 128 * 1024 * 1024, 'PDF processing supports files up to 128 MB.', signal);
  signal?.throwIfAborted();
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  const library = await PDFiumLibrary.init();
  try {
    signal?.throwIfAborted();
    let document: PDFiumDocument;
    try { document = await library.loadDocument(bytes); }
    catch { throw new Error('The PDF is invalid or password-protected.'); }
    try { return await use(document); } finally { document.destroy(); }
  } finally {
    library.destroy();
  }
}

export async function rasterPage(page: PDFiumPage, maxEdge: number, format: 'jpeg' | 'png'): Promise<Buffer> {
  const { originalWidth, originalHeight } = page.getOriginalSize();
  const scale = maxEdge / Math.max(originalWidth, originalHeight);
  const rendered = await page.render({
    width: Math.max(1, Math.round(originalWidth * scale)),
    height: Math.max(1, Math.round(originalHeight * scale)),
    renderFormFields: false,
    render: async ({ width, height, data }) => {
      const image = sharp(data, { raw: { width, height, channels: 4 } }).flatten({ background: '#ffffff' });
      return image.toFormat(format).toBuffer();
    },
  });
  return Buffer.from(rendered.data);
}

export async function rewritePdf(
  executable: string, source: string, destinationFolder: string, settings: { first?: number; last?: number; quality?: number },
  signal?: AbortSignal,
) {
  const args = ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-q', '-sDEVICE=pdfwrite', '-sOutputFile=output.pdf'];
  if (settings.first !== undefined) args.push(`-dFirstPage=${settings.first}`, `-dLastPage=${settings.last}`);
  if (settings.quality !== undefined) {
    const preset = settings.quality < 45 ? 'screen' : settings.quality < 80 ? 'ebook' : 'printer';
    args.push(`-dPDFSETTINGS=/${preset}`, '-dDetectDuplicateImages=true', '-dCompressFonts=true');
  }
  await runTool(executable, [...args, '-f', source], { cwd: destinationFolder, timeout: 15 * 60_000, signal });
}

export async function extractText(document: PDFiumDocument, destination: string, signal?: AbortSignal) {
  const pages: string[] = [];
  let length = 0;
  for (const page of document.pages()) {
    try {
      const text = page.getText().replaceAll('\r\n', '\n');
      length += text.length;
      if (length > 20 * 1024 * 1024) throw new Error('The extracted text exceeds the 20 MB character limit.');
      pages.push(text);
    } finally {
      page.close();
    }
    if (signal) await setImmediate(undefined, { signal });
  }
  if (!pages.some((page) => page.trim())) throw new Error('This PDF has no selectable text.');
  await writeFile(destination, pages.join('\n\n'), { signal });
}
