import type { MaskShape, Point, Size } from '@lumacast/photo-model';

// Drawing on the photo, in the photo's own coordinates. Round things are worked out in its pixels, so they stay round.

export type Radial = Extract<MaskShape, { type: 'radial' }>;
export type Linear = Extract<MaskShape, { type: 'linear' }>;
type Pair = [number, number];

const longer = (image: Size) => Math.max(image.width, image.height);
const within = (value: number) => Math.max(-1, Math.min(2, value));
/** A place the recipe accepts: a little outside the photo is fine. */
export const keep = ([x, y]: Point): Pair => [within(x), within(y)];
export const shift = (point: Point, by: Point): Pair => keep([point[0] + by[0], point[1] + by[1]]);

/** Distance between two places as a share of the photo's longer edge. */
export const gap = (a: Point, b: Point, image: Size) => Math.hypot((a[0] - b[0]) * image.width, (a[1] - b[1]) * image.height) / longer(image);

/** The place `across` and `down` from the middle of the ellipse along its own axes, 1 being its edge. */
export function onEllipse(shape: Radial, image: Size, across: number, down: number): Point {
  const angle = (shape.angle * Math.PI) / 180, x = across * shape.radiusX * longer(image), y = down * shape.radiusY * longer(image);
  return [shape.center[0] + (x * Math.cos(angle) - y * Math.sin(angle)) / image.width, shape.center[1] + (x * Math.sin(angle) + y * Math.cos(angle)) / image.height];
}
export function ellipse(shape: Radial, image: Size, scale = 1): Point[] {
  return Array.from({ length: 72 }, (_, i) => onEllipse(shape, image, Math.cos((i * Math.PI) / 36) * scale, Math.sin((i * Math.PI) / 36) * scale));
}
/** The angle from the middle of the ellipse to a place, in degrees clockwise. */
export const angleTo = (shape: Radial, [x, y]: Point, image: Size) => (Math.atan2((y - shape.center[1]) * image.height, (x - shape.center[0]) * image.width) * 180) / Math.PI;
export const turned = (angle: number) => ((((angle + 180) % 360) + 360) % 360) - 180;

/** A long line through `at`, square to the direction the mask fades in. */
export function edgeLine({ from, to }: Linear, at: Point, image: Size): [Point, Point] {
  const dx = (to[0] - from[0]) * image.width, dy = (to[1] - from[1]) * image.height, length = Math.hypot(dx, dy) || 1, far = longer(image);
  const x = (-dy / length) * far / image.width, y = (dx / length) * far / image.height;
  return [[at[0] - x, at[1] - y], [at[0] + x, at[1] + y]];
}

/** Collects a stroke: a new point once the pointer has gone far enough to matter, and fewer of them when the stroke gets long. */
export function longerStroke(points: readonly Pair[], next: Point, radius: number, image: Size, most: number): Pair[] {
  if (points.length && gap(points.at(-1)!, next, image) < radius * 0.2) return points as Pair[];
  const kept = points.length >= most ? points.filter((_, i) => i % 2 === 0 || i === points.length - 1) : points;
  return [...kept, keep(next)];
}
