import { rm, stat, writeFile } from 'node:fs/promises';
import {
  clampCrop, isLossless, isWholeCrop, longestPictureSide, outputSize, LOOKS_THE_SAME, type ImageExport, type ImageFormat,
} from '@lumacast/media-model';
import sharp, { type Metadata, type Sharp, type SharpOptions } from 'sharp';
import { chosenDetails, writeDetails } from './picture-details';
import { isDiskFull, MediaToolError } from './run';

// sharp otherwise keeps the last pictures open, and Windows will not move or delete an open file.
sharp.cache(false);

const mostPixels = 100_000_000;
/** The longest side each format can hold, tried with the encoders in the installed sharp. PNG and TIFF have no limit here. */
const longestSides: Partial<Record<ImageFormat, number>> = { jpg: 65_500, webp: 16_383, avif: 16_384 };

/** `result-too-large`: the chosen format cannot hold a picture that long. `enlarged-too-far`: past 100 megapixels or 16,384 pixels a side. */
export type PictureProblem = 'damaged' | 'too-large' | 'result-too-large' | 'enlarged-too-far' | 'size-unreachable';

export class PictureError extends Error {
  /** `smallestBytes` comes with `size-unreachable`. */
  constructor(readonly code: PictureProblem, message: string, readonly smallestBytes?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PictureError';
  }
}

export interface ImageInfo {
  bytes: number;
  /** Upright size, after the camera's own rotation. */
  width: number;
  height: number;
  format: string;
  hasAlpha: boolean;
  /** Pages or frames in the file. */
  pages: number;
  /** Only the first page or frame is used, or the file is a drawing. */
  detail?: 'first-page' | 'first-frame' | 'drawing';
}

export interface ImageMeasure {
  bytes: number;
  width: number;
  height: number;
  /** False when a size was asked for that this picture cannot reach. `bytes` is then the smallest possible. */
  reachable: boolean;
}

type Look = Pick<ImageExport, 'light' | 'contrast' | 'saturation'>;

function open(source: string, options: SharpOptions = {}): Sharp {
  return sharp(source, { limitInputPixels: mostPixels, failOn: 'error', autoOrient: true, ...options });
}

function pictureError(cause: unknown): unknown {
  if (!(cause instanceof Error) || cause instanceof PictureError || cause instanceof MediaToolError) return cause;
  if (/pixel limit/i.test(cause.message)) return new PictureError('too-large', 'The picture has more than 100 megapixels.', undefined, { cause });
  return new PictureError('damaged', 'The picture could not be read.', undefined, { cause });
}

async function read(source: string): Promise<{ bytes: number; metadata: Metadata }> {
  // A missing file keeps its own ENOENT, so the caller can tell moved from damaged.
  const { size } = await stat(source);
  try {
    return { bytes: size, metadata: await open(source).metadata() };
  } catch (error) { throw pictureError(error); }
}

export async function inspectImage(source: string): Promise<ImageInfo> {
  const { bytes, metadata } = await read(source);
  const { width, height } = metadata.autoOrient;
  const format = metadata.format;
  const pages = metadata.pages ?? 1;
  return {
    bytes, width, height, format, hasAlpha: metadata.hasAlpha,
    pages, detail: format === 'svg' ? 'drawing' : pages === 1 ? undefined : format === 'tiff' ? 'first-page' : 'first-frame',
  };
}

/** Light bends the middle tones and leaves black and white alone; contrast turns around middle grey. */
function applyLook(image: Sharp, { light = 0, contrast = 0, saturation = 0 }: Look, white = 255): Sharp {
  let result = image;
  if (light) {
    const bend = 2 ** (Math.abs(light) / 100);
    result = light > 0 ? result.gamma(1, bend) : result.gamma(bend, 1);
  }
  if (contrast) {
    const slope = 2 ** (contrast / 100);
    result = result.linear(slope, white / 2 * (1 - slope));
  }
  // By lightness and chroma, so vivid colours keep how bright they look.
  if (saturation) result = result.modulate({ saturation: 1 + saturation / 100 });
  return result;
}

/** A picture for the window: upright, no longer than `edge`, with the colour changes when given. */
export async function imagePreview(source: string, edge = 1600, look: Look = {}): Promise<{ data: Buffer; type: 'image/jpeg' | 'image/png' }> {
  const { metadata } = await read(source);
  const opened = metadata.depth === 'ushort' ? open(source).pipelineColourspace('srgb') : open(source);
  const image = applyLook(opened.resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }), look);
  const make = (shown: Sharp) => metadata.format === 'svg' ? draw(() => shown.toBuffer()) : counted(shown.toBuffer());
  try {
    return metadata.hasAlpha
      ? { data: await make(image.png({ compressionLevel: 3 })), type: 'image/png' }
      : { data: await make(image.jpeg({ quality: 88 })), type: 'image/jpeg' };
  } catch (error) { throw pictureError(error); }
}

type LossyFormat = 'jpg' | 'webp' | 'avif';

/** Encoder quality at 1, at LOOKS_THE_SAME and at 100. The middle ones give the same likeness in every format. */
const scales: Record<LossyFormat, readonly [least: number, same: number, most: number]> = {
  jpg: [15, 85, 97], webp: [5, 85, 97], avif: [10, 66, 90],
};

export function encoderQuality(format: LossyFormat, quality: number): number {
  const [least, same, most] = scales[format];
  const value = Math.max(1, Math.min(100, quality));
  return Math.round(value <= LOOKS_THE_SAME
    ? least + (same - least) * (value - 1) / (LOOKS_THE_SAME - 1)
    : same + (most - same) * (value - LOOKS_THE_SAME) / (100 - LOOKS_THE_SAME));
}

function encode(image: Sharp, format: ImageFormat, quality: number, pixels: number): Sharp {
  switch (format) {
    // Halved colour detail is invisible at ordinary quality and shows around red edges at the top.
    case 'jpg': return image.jpeg({ quality, mozjpeg: true, chromaSubsampling: quality >= 90 ? '4:4:4' : '4:2:0' });
    case 'webp': return image.webp({ quality, effort: 4, smartSubsample: true });
    // Effort 4 makes smaller files that look the same, for five times the work: too slow for a large photo.
    case 'avif': return image.avif({ quality, effort: pixels > 12_500_000 ? 3 : 4 });
    case 'png': return image.png({ compressionLevel: 7, adaptiveFiltering: true });
    case 'tiff': return image.tiff({ compression: 'lzw', predictor: 'horizontal' });
  }
}

/** Rejects as soon as the work is stopped. sharp cannot stop an encode, so the work itself runs on unseen. */
async function unlessStopped<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
  try { return await Promise.race([work, stopped]); } finally { signal.removeEventListener('abort', stop); }
}

let working = 0;

/** Pictures sharp is still busy with, wanted or not. A process cannot end by itself before they are done. */
export function picturesUnderway(): number { return working; }

function counted<T>(work: Promise<T>): Promise<T> {
  working += 1;
  return work.finally(() => { working -= 1; });
}

/** A large drawing with thousands of shapes can take minutes to become an AVIF. */
const drawingLimit = 10 * 60_000;
let lastDrawing: Promise<unknown> = Promise.resolve();
/** Aborted once a drawing has gone past the limit, for it and all behind it. A new one takes its place if it ends after all. */
let patience = new AbortController();

/**
 * A drawing of a few lines can ask for work without end, and nothing can stop it once it has begun. One at a time, such
 * a drawing keeps one thread and leaves the others to everything else. The limit is on a drawing itself, not on its wait.
 */
export async function draw<T>(work: () => Promise<T>, signal?: AbortSignal, limit = drawingLimit): Promise<T> {
  const either = signal ? AbortSignal.any([signal, patience.signal]) : patience.signal;
  const mine = lastDrawing.then(async () => {
    either.throwIfAborted();
    const current = patience;
    const timer = setTimeout(() => current.abort(new MediaToolError('took-too-long', 'The drawing takes too long.')), limit);
    try { return await counted(work()); }
    finally {
      clearTimeout(timer);
      if (current.signal.aborted) patience = new AbortController();
    }
  });
  lastDrawing = mine.catch(() => undefined);
  return unlessStopped(mine, either);
}

/** Encodes nobody waits for any more. A slider can leave many, and they would fill the threads every file operation shares. */
const leftRunning = new Set<Promise<unknown>>();
const mostLeftRunning = 2;

async function run(build: () => Sharp, drawing: boolean, signal?: AbortSignal): Promise<Buffer> {
  if (drawing) {
    try { return await draw(() => build().toBuffer(), signal); }
    catch (error) { throw signal?.aborted ? error : pictureError(error); }
  }
  while (leftRunning.size >= mostLeftRunning) await unlessStopped(Promise.race(leftRunning), signal);
  signal?.throwIfAborted();
  const work = counted(build().toBuffer());
  try {
    return await unlessStopped(work, signal);
  } catch (error) {
    if (!signal?.aborted) throw pictureError(error);
    const rest: Promise<unknown> = work.catch(() => undefined).finally(() => leftRunning.delete(rest));
    leftRunning.add(rest);
    throw error;
  }
}

interface Prepared { width: number; height: number; render(quality: number, signal?: AbortSignal): Promise<Buffer> }

function resultSize(framed: { width: number; height: number }, settings: ImageExport) {
  const longest = Math.max(framed.width, framed.height);
  const asked = settings.longestSide ?? longest;
  const scale = (settings.enlarge ? asked : Math.min(asked, longest)) / longest;
  const width = Math.max(1, Math.round(framed.width * scale));
  const height = Math.max(1, Math.round(framed.height * scale));
  if (scale > 1 && (Math.max(width, height) > longestPictureSide || width * height > mostPixels)) {
    throw new PictureError('enlarged-too-far', 'The result would be larger than 100 megapixels or 16,384 pixels on a side.');
  }
  if (Math.max(width, height) > (longestSides[settings.format] ?? Infinity)) {
    throw new PictureError('result-too-large', 'The format cannot hold a picture this long.');
  }
  return { width, height };
}

async function prepare(source: string, settings: ImageExport): Promise<Prepared> {
  const { metadata } = await read(source);
  const upright = metadata.autoOrient;
  const { rotation = 0, mirrored = false } = settings.framing;
  const crop = settings.framing.crop && clampCrop(settings.framing.crop, upright);
  const framed = outputSize(upright, { crop, rotation });
  const { width, height } = resultSize(framed, settings);
  const sideways = rotation === 90 || rotation === 270;
  const { format, profile = 'srgb' } = settings;

  const deep = metadata.depth === 'ushort';
  const coloured = /^(srgb|rgb)/.test(metadata.space);
  // Without a profile of its own, sixteen-bit colour would be taken for Display P3 when it is converted.
  const keepsDepth = deep && isLossless(format) && (coloured ? metadata.hasProfile || profile !== 'p3' : /^(grey16|b-w)/.test(metadata.space));
  // Grey and print profiles do not fit the colour picture that gets written.
  const keepsProfile = profile === 'keep' && metadata.hasProfile && coloured;
  const details = chosenDetails(metadata, settings);
  const enlarges = width > framed.width;
  // A drawing has no pixels of its own, so it is drawn larger instead of stretched.
  const density = metadata.format === 'svg' && enlarges && !crop
    ? Math.min(100_000, (metadata.density ?? 72) * width / framed.width) : undefined;

  function build(): Sharp {
    // sharp would do sixteen-bit work in Display P3. Left in its own colours, the look matches and the profile is applied last.
    let image = open(source, { density, ignoreIcc: keepsDepth });
    if (deep && !keepsDepth) image = image.pipelineColourspace('srgb');
    if (crop && !isWholeCrop(crop, upright)) {
      image = image.extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height });
    }
    if (width !== framed.width || height !== framed.height || density) {
      // Sizes here are the ones before the turn below.
      image = image.resize({ width: sideways ? height : width, height: sideways ? width : height, fit: 'fill' });
    }
    // sharp mirrors before it turns, so a mirror after a quarter turn is a flip before it.
    if (mirrored) image = sideways ? image.flip() : image.flop();
    if (rotation) image = image.rotate(rotation);
    if (format === 'jpg') image = image.flatten({ background: settings.background === 'black' ? '#000000' : '#ffffff' });
    image = applyLook(image, settings, keepsDepth ? 65_535 : 255);
    if (keepsDepth) image = image.toColourspace('rgb16');
    if (keepsProfile) image = image.keepIccProfile();
    else if (profile === 'p3' && (coloured || !keepsDepth)) image = image.withIccProfile('p3');
    else if (keepsDepth && coloured && metadata.hasProfile) image = image.withIccProfile('srgb');
    return writeDetails(image, details, format);
  }
  return {
    width, height,
    render: (quality, signal) => run(() => encode(build(), format, quality, width * height), metadata.format === 'svg', signal),
  };
}

/** The highest encoder quality that fits, or the smallest result there is. */
async function fit(prepared: Prepared, limit: number, signal?: AbortSignal): Promise<{ data: Buffer; reachable: boolean }> {
  let low = { quality: 0, size: 0 };
  let high = { quality: 101, size: 0 };
  let best: Buffer | undefined;
  let smallest: Buffer | undefined;
  let quality = 70;
  while (high.quality - low.quality > 1) {
    const data = await prepared.render(quality, signal);
    const tried = { quality, size: Math.log(data.length) };
    if (data.length <= limit) { best = data; low = tried; } else { smallest = data; high = tried; }
    // Size grows about evenly on a log scale, so a guess along that line needs far fewer trials than halving.
    const slope = low.size && high.size ? (high.size - low.size) / (high.quality - low.quality) : 0.035;
    const guess = Math.floor(tried.quality + (Math.log(limit) - tried.size) / Math.max(slope, 0.005));
    quality = Math.max(low.quality + 1, Math.min(high.quality - 1, guess));
  }
  return best ? { data: best, reachable: true } : { data: smallest!, reachable: false };
}

async function make(source: string, settings: ImageExport, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prepared = await unlessStopped(prepare(source, settings), signal);
  const { format, target } = settings;
  let data: Buffer;
  let reachable = true;
  if (isLossless(format)) {
    data = await prepared.render(100, signal);
    reachable = target.by !== 'size' || data.length <= target.bytes;
  } else if (target.by === 'size') {
    ({ data, reachable } = await fit(prepared, Math.max(1, target.bytes), signal));
  } else {
    data = await prepared.render(encoderQuality(format as LossyFormat, target.quality), signal);
  }
  signal?.throwIfAborted();
  return { data, measure: { bytes: data.length, width: prepared.width, height: prepared.height, reachable } };
}

/** What `convertImage` will write, byte for byte, without writing it. */
export async function measureImage(source: string, settings: ImageExport, signal?: AbortSignal): Promise<ImageMeasure> {
  return (await make(source, settings, signal)).measure;
}

/** Writes nothing when the asked size cannot be reached. An existing destination is an error. */
export async function convertImage(source: string, destination: string, settings: ImageExport, signal?: AbortSignal): Promise<ImageMeasure> {
  const { data, measure } = await make(source, settings, signal);
  if (!measure.reachable) {
    throw new PictureError('size-unreachable', 'The picture cannot be made that small.', measure.bytes);
  }
  try {
    await writeFile(destination, data, { flag: 'wx', signal });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw cause;
    await rm(destination, { force: true });
    signal?.throwIfAborted();
    if (isDiskFull(cause)) throw new MediaToolError('disk-full', 'The disk is full.', { cause });
    throw cause;
  }
  return measure;
}
