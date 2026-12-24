import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_PRESENTATION_BYTES = 50 * 1024 * 1024;
export const MAX_PRESENTATION_SLIDES = 100;
export const MAX_PRESENTATION_RENDER_DIMENSION = 1920;
export const PRESENTATION_EXTENSIONS = ['pptx', 'pdf'] as const;

export interface PresentationRenderRequest {
  sourcePath: string;
  outputDirectory: string;
  /** Extra-resource font directory in packaged builds; the package fonts work in development. */
  fontDirectory?: string;
  /** The share of one of several workers: every `count`th slide, starting at `index`. */
  part?: { index: number; count: number };
}

export interface RenderedPresentationSlide {
  path: string;
  name: string;
  /** Position in the presentation, from 0. */
  index: number;
  /** Something on the slide could not be drawn and was left out. */
  incomplete?: boolean;
}

/** Called after each finished slide with the number of slides in the whole presentation. */
export type ReportPresentationSlide = (total: number) => void;

export class PresentationRenderError extends Error {}

export async function validatePresentationFile(sourcePath: string): Promise<'pptx' | 'pdf'> {
  const extension = path.extname(sourcePath).slice(1).toLowerCase();
  if (!(PRESENTATION_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new PresentationRenderError('Choose a PowerPoint (.pptx) or PDF presentation. Export Google Slides as either format first.');
  }
  const info = await lstat(sourcePath).catch(() => null);
  if (!info?.isFile() || info.size < 1) throw new PresentationRenderError('The selected presentation is empty or unavailable.');
  if (info.size > MAX_PRESENTATION_BYTES) throw new PresentationRenderError('Presentations must be 50 MB or smaller.');
  return extension as typeof PRESENTATION_EXTENSIONS[number];
}

function checkSlideCount(count: number): void {
  if (count < 1) throw new PresentationRenderError('The presentation has no slides.');
  if (count > MAX_PRESENTATION_SLIDES) throw new PresentationRenderError('Presentations can contain up to 100 slides.');
}

/** Fits the authored page inside a bounded raster without changing its aspect ratio. */
export function presentationRasterSize(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new PresentationRenderError('The presentation contains an invalid slide size.');
  }
  const scale = MAX_PRESENTATION_RENDER_DIMENSION / Math.max(width, height);
  const result = { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
  if (Math.min(result.width, result.height) < 16) throw new PresentationRenderError('The presentation contains an unsupported slide size.');
  return result;
}

function isInPart(index: number, { part }: PresentationRenderRequest): boolean {
  return !part || index % part.count === part.index;
}

/** Photos are several times smaller as JPEG. Slides without pictures stay exact as PNG. */
async function saveSlide(
  request: PresentationRenderRequest,
  index: number,
  image: { width: number; height: number; data: Uint8Array },
  { hasPicture, incomplete = false }: { hasPicture: boolean; incomplete?: boolean },
): Promise<RenderedPresentationSlide> {
  const { default: sharp } = await import('sharp');
  const picture = sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } });
  const encoded = hasPicture
    ? picture.flatten({ background: '#ffffff' }).jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
    : picture.png();
  const output = path.join(request.outputDirectory, `slide-${String(index + 1).padStart(3, '0')}.${hasPicture ? 'jpg' : 'png'}`);
  await writeFile(output, await encoded.toBuffer(), { flag: 'wx' });
  return { path: output, name: `Slide ${index + 1}`, index, ...(incomplete ? { incomplete } : {}) };
}

/** Rewrites pictures in formats the rasterizer skips, such as the TIFF ones Mac apps paste, as PNG. */
async function convertPictures(svg: string): Promise<{ svg: string; failed: boolean }> {
  const pictures = new Set(svg.match(/data:image\/(?!png|jpeg|gif|webp|svg)[^"]+/g));
  if (pictures.size === 0) return { svg, failed: false };
  const { default: sharp } = await import('sharp');
  let failed = false;
  for (const picture of pictures) {
    const png = await sharp(Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64')).png().toBuffer().catch(() => null);
    if (png) svg = svg.replaceAll(picture, `data:image/png;base64,${png.toString('base64')}`);
    else failed = true;
  }
  return { svg, failed };
}

/** The converter marks what it cannot draw with a labelled box, which must not reach Program. */
const HIDE_UNSUPPORTED = '<style>[data-pptx-fallback="image"],[data-pptx-fallback="chart"],[data-pptx-fallback="graphicFrame"]{display:none}</style></svg>';

async function renderPowerPoint(bytes: Buffer, request: PresentationRenderRequest, onSlide: ReportPresentationSlide): Promise<RenderedPresentationSlide[]> {
  const [pptx, preview, { Resvg }] = await Promise.all([import('@office-kit/pptx'), import('@office-kit/pptx-preview/node'), import('@resvg/resvg-js')]);
  let presentation: Awaited<ReturnType<typeof pptx.loadPresentation>>;
  try {
    presentation = await pptx.loadPresentation(bytes, {
      limits: {
        maxEntries: 10_000,
        maxTotalUncompressedBytes: 200 * 1024 * 1024,
        maxXmlPartBytes: 10 * 1024 * 1024,
        maxTotalXmlBytes: 50 * 1024 * 1024,
      },
    });
  } catch {
    throw new PresentationRenderError('The PowerPoint file is invalid, protected, or exceeds the import limits. Try exporting it as a PDF.');
  }
  const slides = pptx.getSlides(presentation);
  checkSlideCount(slides.length);
  const authoredSize = pptx.getSlideSize(presentation);
  if (!authoredSize) throw new PresentationRenderError('The PowerPoint slide size is missing. Try exporting it as a PDF.');
  const size = presentationRasterSize(authoredSize.width, authoredSize.height);
  // Rust's font loader cannot read app.asar. Packaged builds supply the same
  // font faces staged outside it; Node's fontkit measurer remains asar-aware.
  const fontFiles = request.fontDirectory
    ? (await readdir(request.fontDirectory)).filter((file) => /\.(ttf|otf)$/i.test(file)).map((file) => path.join(request.fontDirectory!, file))
    : preview.FONT_FILES;
  if (fontFiles.length === 0) throw new PresentationRenderError('Presentation fonts are unavailable. Reinstall the app and try again.');
  const font = {
    loadSystemFonts: false, fontFiles, defaultFontFamily: preview.SANS,
    sansSerifFamily: preview.SANS, serifFamily: preview.SERIF, monospaceFamily: preview.MONO,
  };
  const measureText = preview.buildFontkitMeasurer();
  const result: RenderedPresentationSlide[] = [];
  for (const [index, slide] of slides.entries()) {
    if (!isInPart(index, request)) continue;
    const { svg, failed } = await convertPictures(preview.renderSlideToSvg(presentation, slide, { textLayout: 'svg', measureText }));
    const unsupported = /\bdata-pptx-fallback\s*=/.test(svg);
    const image = new Resvg(unsupported ? svg.replace(/<\/svg>\s*$/, HIDE_UNSUPPORTED) : svg, { fitTo: { mode: 'width', value: size.width }, font }).render();
    result.push(await saveSlide(request, index, { width: image.width, height: image.height, data: image.pixels }, { hasPicture: svg.includes('<image '), incomplete: unsupported || failed }));
    onSlide(slides.length);
  }
  return result;
}

async function renderPdf(bytes: Buffer, request: PresentationRenderRequest, onSlide: ReportPresentationSlide): Promise<RenderedPresentationSlide[]> {
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  // The Node entry reads its bundled WASM locally, including from app.asar.
  const library = await PDFiumLibrary.init();
  try {
    let document: Awaited<ReturnType<typeof library.loadDocument>>;
    try { document = await library.loadDocument(bytes); }
    catch { throw new PresentationRenderError('The PDF is invalid or password protected. Export an unprotected PDF and try again.'); }
    try {
      const total = document.getPageCount();
      checkSlideCount(total);
      const result: RenderedPresentationSlide[] = [];
      for (let index = 0; index < total; index += 1) {
        if (!isInPart(index, request)) continue;
        const page = document.getPage(index);
        try {
          const authored = page.getOriginalSize();
          const size = presentationRasterSize(authored.originalWidth, authored.originalHeight);
          const image = await page.render({ ...size, renderFormFields: false, render: 'bitmap' });
          const hasPicture = [...page.objects()].some((object) => object.type === 'image' || object.type === 'form');
          result.push(await saveSlide(request, index, image, { hasPicture }));
        } finally { page.close(); }
        onSlide(total);
      }
      return result;
    } finally { document.destroy(); }
  } finally { library.destroy(); }
}

/** Worker-only conversion. The caller owns and removes the temporary directory. */
export async function renderPresentation(request: PresentationRenderRequest, onSlide: ReportPresentationSlide = () => undefined): Promise<RenderedPresentationSlide[]> {
  const extension = await validatePresentationFile(request.sourcePath);
  const bytes = await readFile(request.sourcePath);
  if (bytes.byteLength > MAX_PRESENTATION_BYTES) throw new PresentationRenderError('Presentations must be 50 MB or smaller.');
  await mkdir(request.outputDirectory, { recursive: true });
  try {
    return extension === 'pptx' ? await renderPowerPoint(bytes, request, onSlide) : await renderPdf(bytes, request, onSlide);
  } catch (error) {
    if (error instanceof PresentationRenderError) throw error;
    throw new PresentationRenderError('The presentation could not be rendered. Try exporting a simplified PDF and importing it again.');
  }
}
