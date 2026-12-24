import { rotateCrop, type PictureSize } from '@lumacast/media-model';
import type { Crop, Rotation } from '@lumacast/media-model';
import type { FileEdit } from '../../shared/api';

/** The picture's size once it has been turned. */
export function turnedSize(source: PictureSize, rotation: Rotation = 0): PictureSize {
  return rotation === 90 || rotation === 270 ? { width: source.height, height: source.width } : source;
}

function mirror(crop: Crop, width: number): Crop { return { ...crop, x: width - crop.x - crop.width }; }

/** A crop of the source, as it lies on the turned and mirrored picture on screen. */
export function cropOnScreen(crop: Crop, source: PictureSize, rotation: Rotation = 0, mirrored = false): Crop {
  const turned = rotateCrop(crop, source, rotation);
  return mirrored ? mirror(turned, turnedSize(source, rotation).width) : turned;
}

/** The way back from `cropOnScreen`. */
export function cropOfSource(shown: Crop, source: PictureSize, rotation: Rotation = 0, mirrored = false): Crop {
  const turned = turnedSize(source, rotation);
  return rotateCrop(mirrored ? mirror(shown, turned.width) : shown, turned, ((360 - rotation) % 360) as Rotation);
}

/** The largest size of a shape that fits an area. */
export function fitInto(shape: PictureSize, area: PictureSize): PictureSize {
  if (shape.width <= 0 || shape.height <= 0) return { width: 0, height: 0 };
  const scale = Math.max(0, Math.min(area.width / shape.width, area.height / shape.height));
  return { width: Math.round(shape.width * scale), height: Math.round(shape.height * scale) };
}

/** Exponent that bends the middle tones the way the export does. */
export function lightExponent(light = 0): number { return 2 ** (-light / 100); }

/** The export's contrast and saturation, as CSS filters. Light needs a curve, which only an SVG filter can draw. */
export function lookFilter({ light = 0, contrast = 0, saturation = 0 }: Pick<FileEdit, 'light' | 'contrast' | 'saturation'>, lightId: string): string | undefined {
  const filters = [
    light ? `url(#${lightId})` : '',
    contrast ? `contrast(${2 ** (contrast / 100)})` : '',
    saturation ? `saturate(${1 + saturation / 100})` : '',
  ].filter(Boolean);
  return filters.length ? filters.join(' ') : undefined;
}

/**
 * How large the crop handles are drawn and taken hold of, for a frame of this many screen pixels.
 * On a small frame they shrink, so that most of the picture shows and its middle can still be dragged.
 */
export function handleSizes(width: number, height: number): Record<`--${string}`, string> {
  const short = Math.min(width, height);
  const px = (value: number) => `${Math.round(value * 2) / 2}px`;
  /** How far the areas for the pointer reach in. They also reach 8px out. */
  const corner = Math.min(20, short * 0.3);
  const edge = Math.min(12, short * 0.2);
  return {
    '--thick': px(Math.max(1.5, Math.min(4, short / 28))),
    '--corner': px(Math.min(22, short * 0.2)), '--across': px(Math.min(28, width * 0.24)), '--down': px(Math.min(28, height * 0.24)),
    '--inside': px(Math.min(16, corner)), '--grip': px(edge + 8), '--corner-grip': px(corner + 8),
  };
}
