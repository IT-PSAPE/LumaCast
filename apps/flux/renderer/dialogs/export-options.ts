import type { ExportNaming, ExportOptions, Photo } from '@lumacast/photo-model';
import { LEAST_EXPORT_QUALITY, outputSize, readExportNaming } from '@lumacast/photo-model';
import { useEffect, useRef, useState } from 'react';
import type { ViewFrame } from '../../shared/desktop-api';

export type Choices = Omit<ExportOptions, 'ids' | 'maxDimension' | 'naming'> & { naming: ExportNaming; /** Longest side in pixels; 0 keeps full size. */ edge: number };
export const EDGES: readonly [number, string, string][] = [[0, 'Full', 'Full size'], [3840, '4K', '3840 px'], [2048, 'Web', '2048 px'], [1080, 'Social', '1080 px']];
const KEY = 'lumaflux.export';
const first: Choices = { directory: '', format: 'jpeg', quality: 90, sharpen: true, naming: readExportNaming(null), edge: 2048 };

/** `shoot` is the custom name to begin with. One that was typed belongs to the shoot it was typed for, so it is never kept. */
export function readChoices(shoot = ''): Choices {
  const kept = readKept();
  return { ...kept, naming: { ...kept.naming, custom: shoot } };
}
function readKept(): Choices {
  try {
    const found = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    // An earlier version kept only a suffix. The start number is new for each export.
    const saved = { ...found, naming: { ...readExportNaming(found.naming ?? found.suffix), start: 1 } } as Record<string, unknown>;
    const kept = Object.fromEntries(Object.entries(first).map(([key, value]) => [key, typeof saved[key] === typeof value ? saved[key] : value])) as unknown as Choices;
    return EDGES.some(([edge]) => edge === kept.edge) && ['jpeg', 'png', 'webp'].includes(kept.format) ? kept : first;
  } catch { return first; }
}
export function saveChoices(choices: Choices): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...choices, naming: { ...choices.naming, custom: '' } })); } catch { /* The next export starts from the defaults. */ }
}
export const optionsOf = ({ edge, ...rest }: Choices): Omit<ExportOptions, 'ids'> => ({ ...rest, ...(edge ? { maxDimension: edge } : {}) });

/** Files with one name for all of them need a number to tell them apart. */
export function withNumbers(naming: ExportNaming, photos: number): ExportNaming {
  return naming.base === 'custom' && naming.suffix === 'none' && photos > 1 ? { ...naming, suffix: 'number' } : naming;
}

// Photos of one shoot differ a lot in size, and with six the guess is often a fifth off. RAW files take long, so more are only read while it goes fast.
const LEAST = 6, SAMPLES = 16, PATIENCE = 5000, SAMPLE_EDGE = 1080;

/** Pixels in a finished file. */
function pixels(photo: Photo, edge: number): number {
  const { width, height } = outputSize(photo, photo.recipe), scale = edge ? Math.min(1, edge / Math.max(width, height)) : 1;
  return width * height * scale * scale;
}
/**
 * How much heavier a finished file is than its sample, measured on a mixed shoot at quality 75, 90 and 98. Rather a little high than low.
 * The export sharpens, from quality 90 it keeps the full color of a JPEG, and a smaller picture has more detail in each pixel.
 */
export function heavier({ edge, format, quality }: Pick<Choices, 'edge' | 'format' | 'quality'>): number {
  const size = edge === 0 ? 0 : edge > 2048 ? 1 : edge > 1080 ? 2 : 3;
  // Lighter, as the export packs PNG better than the window does.
  if (format === 'png') return [0.7, 0.75, 0.75, 0.8][size]!;
  return (format === 'webp' ? [1.1, 1.1, 1.1, 1.2] : quality < 90 ? [1, 1, 1, 1.1] : [1.1, 1.2, 1.3, 1.4])[size]!;
}
/** What the samples came to at the chosen quality, and at the least one an export falls back to. */
export type Sample = { bytes: number; leastBytes: number; pixels: number };
/** Bytes for all photos, from what each pixel of a few of them came to when they were really compressed. */
export function totalBytes(samples: readonly Sample[], photos: readonly { size: number; pixels: number }[], choices: Pick<Choices, 'edge' | 'format' | 'quality'>): number {
  const rate = (bytes: (sample: Sample) => number, quality: number) =>
    (samples.reduce((sum, sample) => sum + bytes(sample) / sample.pixels, 0) / samples.length) * heavier({ ...choices, quality });
  const wanted = rate(({ bytes }) => bytes, choices.quality);
  if (choices.format === 'png' || choices.quality <= LEAST_EXPORT_QUALITY) return photos.reduce((sum, { pixels }) => sum + pixels * wanted, 0);
  // No file gets larger than its original, unless even the least quality makes it so.
  const least = rate(({ leastBytes }) => leastBytes, LEAST_EXPORT_QUALITY);
  return photos.reduce((sum, { size, pixels }) => sum + Math.min(pixels * wanted, Math.max(size, pixels * least)), 0);
}
export function sizeWords(bytes: number): string {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e3, 'KB'];
  return `${value >= 10 ? Math.round(value) : Number(value.toFixed(1))} ${unit}`;
}

/** About how much the export will take on disk. Null until it is known. */
export function useEstimate(photos: readonly Photo[], { edge, format, quality }: Choices): number | null {
  const frames = useRef(new Map<string, ViewFrame>());
  const [bytes, setBytes] = useState<number | null>(null);
  const count = Math.min(SAMPLES, photos.length), spread = Array.from({ length: count }, (_, i) => photos[Math.floor(((i + 0.5) * photos.length) / count)]!);
  // Every third one first, so that the least number also comes from the whole shoot.
  const picked = [0, 1, 2].flatMap((from) => spread.filter((_, i) => i % 3 === from));
  const key = `${picked.map(({ id, revision }) => `${id}.${revision}`).join()}/${photos.length}/${edge}/${format}/${quality}`;
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(async () => {
      try {
        const nameOf = (photo: Photo) => `${photo.id}.${photo.revision}`, start = performance.now(), first = !picked.some((photo) => frames.current.has(nameOf(photo)));
        const samples: Sample[] = [];
        for (const photo of picked) {
          const known = frames.current.get(nameOf(photo));
          if (!known && samples.length >= LEAST && (!first || performance.now() - start > PATIENCE)) continue;
          const frame = known ?? await window.lumaflux.render({ id: photo.id, recipe: photo.recipe, maxEdge: SAMPLE_EDGE });
          if (stopped) return;
          if (!frame) throw new Error('No picture to measure');
          frames.current.set(nameOf(photo), frame);
          const canvas = new OffscreenCanvas(frame.width, frame.height);
          canvas.getContext('2d')!.putImageData(new ImageData(frame.data, frame.width, frame.height), 0, 0);
          const weigh = async (at: number) => (await canvas.convertToBlob({ type: `image/${format}`, quality: at / 100 })).size;
          const bytes = await weigh(quality), leastBytes = format !== 'png' && quality > LEAST_EXPORT_QUALITY ? await weigh(LEAST_EXPORT_QUALITY) : bytes;
          samples.push({ bytes, leastBytes, pixels: frame.width * frame.height });
        }
        if (!stopped) setBytes(samples.length ? totalBytes(samples, photos.map((photo) => ({ size: photo.size, pixels: pixels(photo, edge) })), { edge, format, quality }) : null);
      } catch { if (!stopped) setBytes(null); }
    }, 120);
    return () => { stopped = true; window.clearTimeout(timer); };
    // `key` stands for the photos and the choices that change the size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return bytes;
}
