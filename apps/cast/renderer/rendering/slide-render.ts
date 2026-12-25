import type { BindingValue, RenderScene, SceneSurface } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { VideoPicture } from './video-pictures';
import { isEncodedSlideImage, isSlideRasterSize, MAX_SLIDE_RASTER_DIMENSION, MAX_SLIDE_RASTER_PIXELS } from './slide-render-limits';

// Imperative slide-rasterization API (issue: AI-agent/MCP slide review). A
// single `<SlideRenderHost />` (slide-render-host.tsx) is mounted once in the
// provider tree and registers itself here on mount; every export in this
// module is a thin queueing/composition layer over that registration — none
// of it touches Konva or the DOM directly except the contact-sheet canvas
// composition below, which only draws already-rendered tiles.

export interface RenderSlideOptions {
  /** Output pixel width. @default 1280 */
  width?: number;
  /** Output pixel height. @default derived from the slide's own aspect ratio */
  height?: number;
  format?: 'png' | 'jpeg';
  /** JPEG quality (0-1). Ignored for 'png'. */
  quality?: number;
  /** @default 10000 */
  timeoutMs?: number;
}

/** Anything that can be drawn off screen: a slide by its id, or a scene that is already put together. */
export interface RenderSubject {
  id: Id;
  /** Left out for a slide, which is drawn as it is saved. */
  scene?: RenderScene;
  /** What live text shows. Without it, a placeholder. */
  binding?: BindingValue;
  /** Where a video in it stands, in seconds, or null for its start. */
  videoTime?: (src: string, duration: number) => number | null;
  /** Asked when its turn comes: what to draw for a video instead of opening it. */
  videoPicture?: VideoPicture;
  /** Program and Stage leave out missing media, as the real outputs do. */
  surface?: SceneSurface;
}

export interface ContactSheetTile extends RenderSubject {
  /** Beside the number under the tile. */
  label: string;
}

export interface RenderedSlide {
  slideId: Id;
  dataUrl: string;
  width: number;
  height: number;
  format: 'png' | 'jpeg';
}

export interface ContactSheetOptions {
  /** @default 3 */
  columns?: number;
  /** @default 480 */
  thumbnailWidth?: number;
  /** @default 16 */
  gap?: number;
  /** 1-based index drawn under each tile, with the tile's own label if it has one. @default true */
  label?: boolean;
  /** @default 'png' */
  format?: 'png' | 'jpeg';
  /** Of the first tile, for a sheet that continues another. @default 1 */
  firstNumber?: number;
  /** Asked before each tile. Once true, no further one is drawn and the sheet fails as 'stopped'. */
  isStopped?: () => boolean;
}

export type SlideRenderErrorCode = 'not-found' | 'timeout' | 'not-mounted' | 'capture-failed' | 'stopped';

export class SlideRenderError extends Error {
  constructor(public code: SlideRenderErrorCode, message: string) {
    super(message);
    this.name = 'SlideRenderError';
  }
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_FORMAT: NonNullable<RenderSlideOptions['format']> = 'png';
const MAX_CONTACT_SLIDES = 256;
const DEFAULT_CONTACT_COLUMNS = 3;
const DEFAULT_CONTACT_THUMBNAIL_WIDTH = 480;
const DEFAULT_CONTACT_GAP = 16;
const CONTACT_LABEL_HEIGHT = 28;
const CONTACT_LABEL_CHARACTER_WIDTH = 8;
/** Clear enough to read small text, and a fraction of a PNG. */
export const JPEG_QUALITY = 0.85;
/** The same in a light and a dark window: a model has to see where each slide ends. */
const SHEET_COLOR = '#4a4a50';
const LABEL_COLOR = '#ffffff';
/** What an output shows where a slide has no background. */
const SLIDE_COLOR = '#000000';
const CONTACT_LABEL_FONT = '600 14px system-ui, -apple-system, "Segoe UI", sans-serif';

/** A single render request handed to the host, resolved/rejected once it has run through the queue. */
export interface SlideRenderJob extends Omit<RenderSubject, 'id'> {
  slideId: Id;
  width: number;
  height: number | undefined;
  format: 'png' | 'jpeg';
  quality: number | undefined;
  timeoutMs: number;
  resolve(result: RenderedSlide): void;
  reject(error: SlideRenderError): void;
}

/** The host's imperative surface: push a job onto its FIFO queue. */
export interface SlideRenderHostController {
  enqueue(job: SlideRenderJob): void;
}

let hostController: SlideRenderHostController | null = null;

/** Called by `<SlideRenderHost />` on mount; the returned cleanup unregisters it. */
export function registerSlideRenderHost(controller: SlideRenderHostController): () => void {
  hostController = controller;
  return () => {
    if (hostController === controller) hostController = null;
  };
}

export function renderSlideToImage(slideId: Id, options: RenderSlideOptions = {}): Promise<RenderedSlide> {
  return renderToImage({ id: slideId }, options);
}

export function renderToImage({ id: slideId, ...subject }: RenderSubject, options: RenderSlideOptions = {}): Promise<RenderedSlide> {
  const controller = hostController;
  if (!controller) {
    return Promise.reject(new SlideRenderError('not-mounted', 'SlideRenderHost is not mounted; slide rendering is unavailable.'));
  }

  return new Promise<RenderedSlide>((resolve, reject) => {
    controller.enqueue({
      ...subject,
      slideId,
      width: options.width ?? DEFAULT_WIDTH,
      height: options.height,
      format: options.format ?? DEFAULT_FORMAT,
      quality: options.quality,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      resolve,
      reject,
    });
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new SlideRenderError('capture-failed', 'Failed to load a rendered tile while composing the contact sheet.'));
    image.src = src;
  });
}

function labelUnder(number: number, label: string | undefined, width: number): string {
  if (!label) return String(number);
  const room = Math.floor(width / CONTACT_LABEL_CHARACTER_WIDTH);
  const text = `${number} · ${label}`;
  return text.length <= room ? text : `${text.slice(0, Math.max(1, room - 1)).trimEnd()}…`;
}

export async function renderContactSheet(requested: readonly (Id | ContactSheetTile)[], options: ContactSheetOptions = {}): Promise<RenderedSlide & { slideIds: Id[] }> {
  if (requested.length === 0) {
    throw new SlideRenderError('not-found', 'renderContactSheet requires at least one slide id.');
  }

  if (requested.length > MAX_CONTACT_SLIDES) {
    throw new SlideRenderError('capture-failed', `Contact sheets are limited to ${MAX_CONTACT_SLIDES} slides. Request a smaller group.`);
  }

  // The selection may change while the host is rendering.
  const tiles = requested.map((tile): RenderSubject & { label?: string } => (typeof tile === 'string' ? { id: tile } : tile));
  const slideIds = tiles.map(({ id }) => id);
  const requestedColumns = options.columns ?? DEFAULT_CONTACT_COLUMNS;
  const requestedWidth = options.thumbnailWidth ?? DEFAULT_CONTACT_THUMBNAIL_WIDTH;
  const requestedGap = options.gap ?? DEFAULT_CONTACT_GAP;
  if (!Number.isFinite(requestedColumns) || !Number.isFinite(requestedWidth) || requestedWidth <= 0
      || !Number.isFinite(requestedGap) || requestedGap < 0) {
    throw new SlideRenderError('capture-failed', 'Contact sheet dimensions must be finite and positive.');
  }
  const columns = Math.max(1, Math.floor(requestedColumns));
  const thumbnailWidth = Math.max(1, Math.round(requestedWidth));
  const gap = Math.round(requestedGap);
  const showLabels = options.label ?? true;
  const format = options.format ?? DEFAULT_FORMAT;
  const labelHeight = showLabels ? CONTACT_LABEL_HEIGHT : 0;
  const rows = Math.ceil(slideIds.length / columns);
  const sheetWidth = columns * thumbnailWidth + (columns - 1) * gap;
  const checkSheetSize = (height: number) => {
    if (!isSlideRasterSize(sheetWidth, height)) {
      throw new SlideRenderError('capture-failed', `Contact sheet exceeds ${MAX_SLIDE_RASTER_DIMENSION} pixels per axis or ${MAX_SLIDE_RASTER_PIXELS} pixels.`);
    }
  };
  checkSheetSize(rows * (1 + labelHeight) + (rows - 1) * gap);

  // The host renders one job at a time. Queue only the next unique tile so
  // a failed or oversized sheet leaves no work behind for unrelated requests.
  const rendered = new Map<Id, RenderedSlide>();
  let tileHeight = 0;
  for (const { label: _label, ...subject } of tiles) {
    if (rendered.has(subject.id)) continue;
    if (options.isStopped?.()) throw new SlideRenderError('stopped', 'The contact sheet was stopped.');
    const tile = await renderToImage(subject, { width: thumbnailWidth, format: 'png' });
    if (!isSlideRasterSize(tile.width, tile.height)) {
      throw new SlideRenderError('capture-failed', 'Contact sheet contains an invalid tile size.');
    }
    tileHeight = Math.max(tileHeight, tile.height);
    checkSheetSize(rows * (tileHeight + labelHeight) + (rows - 1) * gap);
    rendered.set(subject.id, tile);
  }
  const cellWidth = thumbnailWidth;
  const cellHeight = tileHeight + labelHeight;
  const sheetHeight = rows * cellHeight + (rows - 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = sheetWidth;
  canvas.height = sheetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new SlideRenderError('capture-failed', 'Canvas 2D context unavailable for contact sheet composition.');
  }

  ctx.fillStyle = SHEET_COLOR;
  ctx.fillRect(0, 0, sheetWidth, sheetHeight);

  for (let index = 0; index < slideIds.length; index += 1) {
    const tile = rendered.get(slideIds[index]!)!;
    const column = index % columns;
    const row = Math.floor(index / columns);
    const cellX = column * (cellWidth + gap);
    const cellY = row * (cellHeight + gap);
    const tileX = cellX + (cellWidth - tile.width) / 2;

    const image = await loadImageElement(tile.dataUrl);
    ctx.fillStyle = SLIDE_COLOR;
    ctx.fillRect(tileX, cellY, tile.width, tile.height);
    ctx.drawImage(image, tileX, cellY, tile.width, tile.height);

    if (showLabels) {
      ctx.fillStyle = LABEL_COLOR;
      ctx.font = CONTACT_LABEL_FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelUnder((options.firstNumber ?? 1) + index, tiles[index]!.label, cellWidth), cellX + cellWidth / 2, cellY + tileHeight + labelHeight / 2);
    }
  }

  let dataUrl: string;
  try {
    dataUrl = format === 'jpeg' ? canvas.toDataURL('image/jpeg', JPEG_QUALITY) : canvas.toDataURL('image/png');
    if (!isEncodedSlideImage(dataUrl)) throw new Error('Canvas image encoding failed.');
  } catch {
    throw new SlideRenderError('capture-failed', 'Failed to encode the contact sheet.');
  }
  return {
    slideId: slideIds[0]!,
    slideIds,
    dataUrl,
    width: sheetWidth,
    height: sheetHeight,
    format,
  };
}
