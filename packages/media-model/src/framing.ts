import type { Crop, Framing, Rotation } from './types';

export interface PictureSize { width: number; height: number }

/** The side or corner being dragged, by compass point. */
export type CropHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** `ratio` is width over height. Null is the picture's own shape. */
export const cropRatios = [
  { id: 'original', name: 'Original', ratio: null },
  { id: 'square', name: 'Square', ratio: 1 },
  { id: '16:9', name: '16:9', ratio: 16 / 9 },
  { id: '4:3', name: '4:3', ratio: 4 / 3 },
  { id: '3:2', name: '3:2', ratio: 3 / 2 },
  { id: '4:5', name: '4:5', ratio: 4 / 5 },
  { id: '9:16', name: '9:16', ratio: 9 / 16 },
] as const satisfies readonly { id: string; name: string; ratio: number | null }[];

export type CropRatioId = (typeof cropRatios)[number]['id'];

export const smallestCrop = 16;
export const longestPictureSide = 16_384;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function whole(source: PictureSize): Crop {
  return { x: 0, y: 0, width: source.width, height: source.height };
}

/** Size of the result before any scaling: the crop, turned on its side when rotated by 90 or 270. */
export function outputSize(source: PictureSize, framing: Framing = {}): PictureSize {
  const { width, height } = framing.crop ?? source;
  return framing.rotation === 90 || framing.rotation === 270 ? { width: height, height: width } : { width, height };
}

/** Whole pixels, inside the picture, no smaller than `minimum` unless the picture itself is. */
export function clampCrop(crop: Crop, source: PictureSize, minimum = 1): Crop {
  const width = clamp(Math.round(crop.width), Math.min(minimum, source.width), source.width);
  const height = clamp(Math.round(crop.height), Math.min(minimum, source.height), source.height);
  return {
    x: clamp(Math.round(crop.x), 0, source.width - width),
    y: clamp(Math.round(crop.y), 0, source.height - height),
    width, height,
  };
}

/** The largest crop of a shape, in the middle of the picture. */
export function centredCrop(source: PictureSize, ratio: number | null): Crop {
  if (ratio === null) return whole(source);
  const width = clamp(Math.round(source.height * ratio), 1, source.width);
  const height = clamp(Math.round(source.width / ratio), 1, source.height);
  return { x: Math.floor((source.width - width) / 2), y: Math.floor((source.height - height) / 2), width, height };
}

export function isWholeCrop(crop: Crop | undefined, source: PictureSize): boolean {
  return !crop || (crop.x === 0 && crop.y === 0 && crop.width === source.width && crop.height === source.height);
}

/** The crop that gives another picture this shape, or undefined when it already has it. */
export function sameShapeFor(source: PictureSize, ratio: number | null): Crop | undefined {
  const crop = centredCrop(source, ratio);
  return isWholeCrop(crop, source) ? undefined : crop;
}

/** Where a crop of the upright picture lands once the whole picture has been turned clockwise. */
export function rotateCrop(crop: Crop, source: PictureSize, rotation: Rotation = 0): Crop {
  const { x, y, width, height } = crop;
  if (rotation === 90) return { x: source.height - y - height, y: x, width: height, height: width };
  if (rotation === 180) return { x: source.width - x - width, y: source.height - y - height, width, height };
  if (rotation === 270) return { x: y, y: source.width - x - width, width: height, height: width };
  return { ...crop };
}

export function moveCrop(crop: Crop, dx: number, dy: number, source: PictureSize): Crop {
  return clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, source);
}

/**
 * Drags one handle by `dx`, `dy` source pixels, measured from the start of the drag along with `crop`.
 * The opposite side or corner stays put. With a ratio, dragging a side keeps the crop centred on the
 * other axis until it meets the edge of the picture.
 */
export function resizeCrop(
  crop: Crop, handle: CropHandle, dx: number, dy: number, source: PictureSize,
  ratio?: number | null, minimum = smallestCrop,
): Crop {
  const west = handle.includes('w');
  const north = handle.includes('n');
  const sideways = west || handle.includes('e');
  const upright = north || handle.includes('s');
  const right = crop.x + crop.width;
  const bottom = crop.y + crop.height;
  const roomX = !sideways ? source.width : west ? right : source.width - crop.x;
  const roomY = !upright ? source.height : north ? bottom : source.height - crop.y;
  const growX = sideways ? (west ? -dx : dx) : 0;
  const growY = upright ? (north ? -dy : dy) : 0;

  let width: number;
  let height: number;
  if (ratio) {
    // A corner follows the pointer along the crop's diagonal, so the size never jumps between axes.
    const wanted = !upright ? crop.width + growX
      : !sideways ? (crop.height + growY) * ratio
        : crop.width + ratio * (growX * ratio + growY) / (ratio * ratio + 1);
    const most = Math.min(roomX, roomY * ratio);
    width = Math.round(clamp(wanted, Math.min(minimum * Math.max(1, ratio), most), most));
    height = clamp(Math.round(width / ratio), 1, roomY);
    width = clamp(width, 1, roomX);
  } else {
    width = sideways ? Math.round(clamp(crop.width + growX, Math.min(minimum, roomX), roomX)) : crop.width;
    height = upright ? Math.round(clamp(crop.height + growY, Math.min(minimum, roomY), roomY)) : crop.height;
  }
  return clampCrop({
    x: west ? right - width : sideways ? crop.x : crop.x + (crop.width - width) / 2,
    y: north ? bottom - height : upright ? crop.y : crop.y + (crop.height - height) / 2,
    width, height,
  }, source);
}

/** The longest side a result of this shape may have, within the pixel limit and the 16,384 px side limit. */
export function maxLongestSide(ratio: number, megapixels = 100): number {
  const shape = Math.max(ratio, 1 / ratio);
  const limit = megapixels * 1_000_000;
  let side = Math.min(longestPictureSide, Math.floor(Math.sqrt(limit * shape)));
  while (side > 1 && side * Math.round(side / shape) > limit) side--;
  return side;
}
