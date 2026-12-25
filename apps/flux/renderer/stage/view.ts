import type { Size } from '@lumacast/photo-model';

// Where the picture lies in the stage. All sizes here are CSS pixels unless they say otherwise.

/** Looking closely: `scale` device pixels for one pixel of the finished picture, with the place `x`, `y` (0..1) in the middle. */
export interface Closeup { scale: number; x: number; y: number }
export interface Box { left: number; top: number; width: number; height: number }
export type Region = { x: number; y: number; width: number; height: number };

export const MAX_SCALE = 4;

/** CSS pixels for one picture pixel when the whole picture shows. A small picture is not blown up. */
export function fitScale(room: Size, picture: Size, margin: number, ratio: number): number {
  return Math.min(Math.max(1, room.width - margin * 2) / picture.width, Math.max(1, room.height - margin * 2) / picture.height, 1 / ratio);
}

export function boxOf(room: Size, picture: Size, zoom: 'fit' | Closeup, margin: number, ratio: number): Box {
  const scale = zoom === 'fit' ? fitScale(room, picture, margin, ratio) : zoom.scale / ratio;
  const width = picture.width * scale, height = picture.height * scale;
  if (zoom === 'fit') return { left: Math.round((room.width - width) / 2), top: Math.round((room.height - height) / 2), width, height };
  return { left: along(room.width, width, zoom.x), top: along(room.height, height, zoom.y), width, height };
}
/** A side that fits stays in the middle; a longer one never leaves a gap. */
const along = (room: number, size: number, middle: number) =>
  size <= room ? (room - size) / 2 : Math.max(room - size, Math.min(0, room / 2 - middle * size));

/** Zooms with the place under the pointer staying where it is. */
export function zoomAt(room: Size, picture: Size, box: Box, point: { x: number; y: number }, scale: number, ratio: number, margin: number): 'fit' | Closeup {
  const next = Math.min(MAX_SCALE, scale);
  if (next / ratio <= fitScale(room, picture, margin, ratio)) return 'fit';
  const px = (point.x - box.left) / box.width, py = (point.y - box.top) / box.height;
  const width = (picture.width * next) / ratio, height = (picture.height * next) / ratio;
  return settle(room, { width, height }, { scale: next, x: px + (room.width / 2 - point.x) / width, y: py + (room.height / 2 - point.y) / height });
}

/** Keeps the middle where the picture can still reach, so a drag back takes effect at once. */
export function settle(room: Size, size: Size, closeup: Closeup): Closeup {
  const keep = (value: number, space: number, length: number) => {
    const half = length <= space ? 0.5 : space / 2 / length;
    return Math.max(half, Math.min(1 - half, value));
  };
  return { ...closeup, x: keep(closeup.x, room.width, size.width), y: keep(closeup.y, room.height, size.height) };
}

/** The part of the picture in sight, with some to spare so a short drag shows no edge. Null when all of it is. */
export function seenRegion(room: Size, box: Box, spare = 0.15): Region | null {
  if (box.width <= room.width && box.height <= room.height) return null;
  const cut = (start: number, length: number, space: number) => {
    const from = Math.max(0, (-start - space * spare) / length), to = Math.min(1, (space - start + space * spare) / length);
    return [from, Math.max(0.001, to - from)] as const;
  };
  const [x, width] = cut(box.left, box.width, room.width), [y, height] = cut(box.top, box.height, room.height);
  return { x, y, width, height };
}
