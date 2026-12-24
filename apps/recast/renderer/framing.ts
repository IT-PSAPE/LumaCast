import { centredCrop, clampCrop, isWholeCrop, outputSize, type Crop, type Rotation } from '@lumacast/media-model';
import type { FileEdit, FileInfo } from '../shared/api';

export const shapes = [
  { id: 'original', name: 'Original', ratio: null },
  { id: 'square', name: 'Square', ratio: 1 },
  { id: '4:3', name: '4:3', ratio: 4 / 3 },
  { id: '16:9', name: '16:9', ratio: 16 / 9 },
  { id: '9:16', name: '9:16', ratio: 9 / 16 },
  { id: 'free', name: 'Free', ratio: null },
] as const;
export type ShapeId = (typeof shapes)[number]['id'];

export interface Framed {
  edit: FileEdit;
  shape: ShapeId;
  /** A turned crop that had to shrink, and what it would be with room for it, so the next turn gives its size back. */
  fitted?: { crop: Crop; wanted: Crop };
}

export function shapeName(shape: ShapeId): string { return shapes.find((entry) => entry.id === shape)!.name; }

function sizeOf(file: FileInfo) { return { width: file.width ?? 1, height: file.height ?? 1 }; }
function onItsSide(rotation: Rotation | undefined): boolean { return rotation === 90 || rotation === 270; }

/** The shape as it lies in the source picture: a wide result needs a tall crop when the picture is turned. */
export function sourceRatio(shape: ShapeId, rotation: Rotation | undefined): number | null {
  const ratio = shapes.find((entry) => entry.id === shape)!.ratio;
  return ratio === null ? null : onItsSide(rotation) ? 1 / ratio : ratio;
}

export function cropped(file: FileInfo, edit: FileEdit): boolean { return !!edit.crop && !isWholeCrop(edit.crop, sizeOf(file)); }

/** The largest crop of this shape, kept over the middle of the crop that was there. */
function reshape(file: FileInfo, edit: FileEdit, shape: ShapeId): Crop | undefined {
  const source = sizeOf(file);
  const crop = centredCrop(source, sourceRatio(shape, edit.rotation));
  const old = edit.crop;
  const placed = old ? clampCrop({ ...crop, x: old.x + (old.width - crop.width) / 2, y: old.y + (old.height - crop.height) / 2 }, source) : crop;
  return isWholeCrop(placed, source) ? undefined : placed;
}

export function withShape(file: FileInfo, edit: FileEdit, shape: ShapeId): Framed {
  if (shape === 'free') return { edit, shape };
  return { shape, edit: { ...edit, crop: shape === 'original' ? undefined : reshape(file, edit, shape) } };
}

/** Turned on its side about its centre, and made smaller where it does not fit. */
function onSide({ x, y, width, height }: Crop, source: { width: number; height: number }) {
  const about = (across: number, down: number): Crop => ({ x: x + (width - across) / 2, y: y + (height - down) / 2, width: across, height: down });
  const scale = Math.min(1, source.width / height, source.height / width);
  return { wanted: about(height, width), crop: clampCrop(about(height * scale, width * scale), source) };
}

/** A quarter turn clockwise. A chosen shape stays the shape of the result, around the same part of the picture. */
export function turned(file: FileInfo, { edit, shape, fitted }: Framed): Framed {
  // Turned after mirroring in the mind of the person, before it in the file: a mirrored picture goes the other way round.
  const step = edit.mirrored ? 270 : 90;
  const next = { ...edit, rotation: ((edit.rotation ?? 0) + step) % 360 as Rotation };
  if (shape === 'original' || shape === 'free' || shape === 'square') return { edit: next, shape };
  const source = sizeOf(file);
  const old = edit.crop ?? { x: 0, y: 0, ...source };
  const untouched = fitted && (['x', 'y', 'width', 'height'] as const).every((key) => fitted.crop[key] === old[key]);
  const now = onSide(untouched ? fitted.wanted : old, source);
  return { shape, fitted: now, edit: { ...next, crop: isWholeCrop(now.crop, source) ? undefined : now.crop } };
}

/** Gives another file the same crop: the same shape, or for a free crop the same part of the picture. */
export function likeOther(from: { file: FileInfo } & Framed, file: FileInfo, edit: FileEdit): Framed {
  if (from.shape !== 'free' || !from.edit.crop) return withShape(file, { ...edit, crop: undefined }, from.shape);
  const source = sizeOf(from.file);
  const target = sizeOf(file);
  const { x, y, width, height } = from.edit.crop;
  const [across, down] = [target.width / source.width, target.height / source.height];
  const crop = clampCrop({ x: x * across, y: y * down, width: width * across, height: height * down }, target);
  return { shape: 'free', edit: { ...edit, crop: isWholeCrop(crop, target) ? undefined : crop } };
}

/** Size of the result before scaling. */
export function framedSize(file: FileInfo, edit: FileEdit) { return outputSize(sizeOf(file), edit); }
