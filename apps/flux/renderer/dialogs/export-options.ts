import type { ExportOptions, Photo } from '@lumacast/photo-model';
import { outputSize } from '@lumacast/photo-model';
import { useEffect, useRef, useState } from 'react';
import type { ViewFrame } from '../../shared/desktop-api';

export type Choices = Omit<ExportOptions, 'ids' | 'maxDimension'> & { /** Longest side in pixels; 0 keeps full size. */ edge: number };
export const EDGES: readonly [number, string, string][] = [[0, 'Full', 'Full size'], [3840, '4K', '3840 px'], [2048, 'Web', '2048 px'], [1080, 'Social', '1080 px']];
const KEY = 'lumaflux.export';
const first: Choices = { directory: '', format: 'jpeg', quality: 90, sharpen: true, suffix: '', edge: 2048 };

export function readChoices(): Choices {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    const kept = Object.fromEntries(Object.entries(first).map(([key, value]) => [key, typeof saved[key] === typeof value ? saved[key] : value])) as unknown as Choices;
    return EDGES.some(([edge]) => edge === kept.edge) && ['jpeg', 'png', 'webp'].includes(kept.format) ? kept : first;
  } catch { return first; }
}
export function saveChoices(choices: Choices): void {
  try { localStorage.setItem(KEY, JSON.stringify(choices)); } catch { /* The next export starts from the defaults. */ }
}
export const optionsOf = ({ edge, ...rest }: Choices): Omit<ExportOptions, 'ids'> => ({ ...rest, ...(edge ? { maxDimension: edge } : {}) });

const SAMPLES = 6, SAMPLE_EDGE = 1080;

/** Pixels in a finished file. */
function pixels(photo: Photo, edge: number): number {
  const { width, height } = outputSize(photo, photo.recipe), scale = edge ? Math.min(1, edge / Math.max(width, height)) : 1;
  return width * height * scale * scale;
}
/** Bytes for all photos, from what a few of them came to when they were really compressed. Larger pictures need a little less for each pixel. */
export function totalBytes(samples: readonly { bytes: number; pixels: number }[], wanted: readonly number[]): number {
  const rate = samples.reduce((sum, sample) => sum + sample.bytes / sample.pixels ** 0.9, 0) / samples.length;
  return wanted.reduce((sum, count) => sum + rate * count ** 0.9, 0);
}
export function sizeWords(bytes: number): string {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e3, 'KB'];
  return `${value >= 10 ? Math.round(value) : Number(value.toFixed(1))} ${unit}`;
}

/** About how much the export will take on disk. Null until it is known. */
export function useEstimate(photos: readonly Photo[], { edge, format, quality }: Choices): number | null {
  const frames = useRef(new Map<string, ViewFrame>());
  const [bytes, setBytes] = useState<number | null>(null);
  const picked = Array.from({ length: Math.min(SAMPLES, photos.length) }, (_, i) => photos[Math.floor(((i + 0.5) * photos.length) / Math.min(SAMPLES, photos.length))]!);
  const key = `${picked.map(({ id, revision }) => `${id}.${revision}`).join()}/${photos.length}/${edge}/${format}/${quality}`;
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(async () => {
      try {
        const samples = await Promise.all(picked.map(async (photo) => {
          const name = `${photo.id}.${photo.revision}`, frame = frames.current.get(name) ?? await window.lumaflux.render({ id: photo.id, recipe: photo.recipe, maxEdge: SAMPLE_EDGE });
          if (!frame) throw new Error('No picture to measure');
          frames.current.set(name, frame);
          const canvas = new OffscreenCanvas(frame.width, frame.height);
          canvas.getContext('2d')!.putImageData(new ImageData(frame.data, frame.width, frame.height), 0, 0);
          return { bytes: (await canvas.convertToBlob({ type: `image/${format}`, quality: quality / 100 })).size, pixels: frame.width * frame.height };
        }));
        if (!stopped) setBytes(samples.length ? totalBytes(samples, photos.map((photo) => pixels(photo, edge))) : null);
      } catch { if (!stopped) setBytes(null); }
    }, 120);
    return () => { stopped = true; window.clearTimeout(timer); };
    // `key` stands for the photos and the choices that change the size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return bytes;
}
