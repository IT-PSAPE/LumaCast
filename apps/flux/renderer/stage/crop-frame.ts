import { cropIsFilled, fillCrop, frameSize, imageToFrame, tidyCrop, type Crop, type Point, type Recipe, type Size } from '@lumacast/photo-model';

// Dragging the crop. All sizes are shares of the turned frame, as the recipe keeps them.

/** Which sides a handle moves: -1 the left or top one, 1 the right or bottom one, 0 neither. */
export interface Handle { x: -1 | 0 | 1; y: -1 | 0 | 1 }
const SMALLEST = 0.03;

const mix = (a: Crop, b: Crop, t: number): Crop => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, width: a.width + (b.width - a.width) * t, height: a.height + (b.height - a.height) * t });

/** As far from `from` towards `to` as the photo reaches. Both the photo and the steps between are straight-edged, so halving finds the edge. */
function reach(from: Crop, to: Crop, image: Size, recipe: Recipe): Crop {
  if (cropIsFilled(to, image, recipe)) return tidyCrop(to);
  let low = 0, high = 1;
  for (let i = 0; i < 24; i++) { const middle = (low + high) / 2; if (cropIsFilled(mix(from, to, middle), image, recipe)) low = middle; else high = middle; }
  return tidyCrop(mix(from, to, low));
}

/** Moves the crop as far as the photo reaches, to the free place nearest to the pointer, so it slides along an edge at any tilt. */
export function moveCrop(start: Crop, dx: number, dy: number, image: Size, recipe: Recipe): Crop {
  const { width, height } = frameSize(image, recipe), wanted = [dx * width, dy * height] as const;
  const box = [[0, 0], [1, 0], [1, 1], [0, 1]] as const, pixels = ([x, y]: Point) => [x * width, y * height] as const;
  const corners = box.map(([x, y]) => pixels([start.x + x * start.width, start.y + y * start.height]));
  const photo = box.map((corner) => pixels(imageToFrame(corner, image, recipe))), middle = pixels(imageToFrame([0.5, 0.5], image, recipe));
  // Each edge, of the photo and of its frame, is a line the crop has to stay behind: x·nx + y·ny >= from, for the way it moves.
  const lines = [photo, box.map(pixels)].flatMap((outline) => outline.map((a, i) => {
    const b = outline[(i + 1) % 4]!, long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = (a[1] - b[1]) / long, ny = (b[0] - a[0]) / long;
    if ((middle[0] - a[0]) * nx + (middle[1] - a[1]) * ny < 0) { nx = -nx; ny = -ny; }
    return { nx, ny, from: Math.max(...corners.map(([x, y]) => (a[0] - x) * nx + (a[1] - y) * ny)) };
  }));
  // The nearest place is the wanted one, straight back from it to one line, or where two lines meet.
  const places: (readonly [number, number])[] = [wanted, ...lines.map(({ nx, ny, from }) => { const back = from - wanted[0] * nx - wanted[1] * ny; return [wanted[0] + back * nx, wanted[1] + back * ny] as const; })];
  for (const [i, a] of lines.entries()) for (const b of lines.slice(i + 1)) {
    const turn = a.nx * b.ny - a.ny * b.nx;
    if (Math.abs(turn) > 1e-9) places.push([(a.from * b.ny - b.from * a.ny) / turn, (b.from * a.nx - a.from * b.nx) / turn]);
  }
  const slack = Math.max(width, height) * 3e-6, far = ([x, y]: readonly [number, number]) => Math.hypot(x - wanted[0], y - wanted[1]);
  const free = places.filter(([x, y]) => lines.every(({ nx, ny, from }) => x * nx + y * ny >= from - slack));
  const [x, y] = free.reduce((best, place) => (far(place) < far(best) ? place : best), free[0] ?? [0, 0]);
  return fillCrop({ ...start, x: start.x + x / width, y: start.y + y / height }, image, recipe);
}

/** Moves one handle; the side or corner across from it stays. `aspect` is width over height in pixels, or null for any. */
export function resizeCrop(start: Crop, handle: Handle, dx: number, dy: number, aspect: number | null, image: Size, recipe: Recipe): Crop {
  const frame = frameSize(image, recipe), grow = { width: Math.max(SMALLEST, start.width + dx * handle.x), height: Math.max(SMALLEST, start.height + dy * handle.y) };
  const place = (width: number, height: number): Crop => ({
    width, height,
    x: handle.x < 0 ? start.x + start.width - width : handle.x > 0 ? start.x : start.x + (start.width - width) / 2,
    y: handle.y < 0 ? start.y + start.height - height : handle.y > 0 ? start.y : start.y + (start.height - height) / 2,
  });
  if (aspect === null) {
    const wide = handle.x ? reach(start, { ...place(grow.width, start.height), y: start.y }, image, recipe) : start;
    return handle.y ? reach(wide, { ...place(start.width, grow.height), x: wide.x, width: wide.width }, image, recipe) : wide;
  }
  // The shape in shares of the frame; the side pulled further decides the size.
  const shape = (aspect * frame.height) / frame.width;
  const width = !handle.y || (handle.x && grow.width / start.width > grow.height / start.height) ? grow.width : grow.height * shape;
  // The old crop may have another shape. The largest one of the new shape inside it is always a safe place to start.
  const safe = Math.min(start.width, start.height * shape);
  return reach(place(safe, safe / shape), place(Math.max(SMALLEST, width), Math.max(SMALLEST, width) / shape), image, recipe);
}

/** Null when the crop is what the photo shows anyway. */
export function orWhole(crop: Crop): Crop | null {
  return crop.x < 0.0005 && crop.y < 0.0005 && crop.width > 0.999 && crop.height > 0.999 ? null : crop;
}

// Shapes, as width over height. Upright photos get them upright; `swap` turns that around.

export const SHAPES = [['original', 'Original', null], ['free', 'Free', null], ['1:1', '1:1', 1], ['5:4', '5:4', 5 / 4], ['4:3', '4:3', 4 / 3], ['3:2', '3:2', 3 / 2], ['16:9', '16:9', 16 / 9]] as const;
export type ShapeId = (typeof SHAPES)[number][0];
export interface Shape { id: ShapeId; swap: boolean }

export function aspectOf({ id, swap }: Shape, image: Size, recipe: Pick<Recipe, 'rotation'>): number | null {
  if (id === 'free') return null;
  const frame = frameSize(image, recipe), upright = frame.height > frame.width !== swap;
  const long = SHAPES.find((shape) => shape[0] === id)![2] ?? Math.max(frame.width, frame.height) / Math.min(frame.width, frame.height);
  return upright ? 1 / long : long;
}

/** The name as it lies on this photo: 5:4 reads 4:5 when it is upright. */
export function shapeName(id: ShapeId, aspect: number | null): string {
  const name = SHAPES.find((shape) => shape[0] === id)![1];
  return aspect !== null && aspect < 1 && name.includes(':') ? name.split(':').reverse().join(':') : name;
}

/** The shape a crop has. */
export function shapeOf(crop: Crop | null, image: Size, recipe: Pick<Recipe, 'rotation'>): Shape {
  const frame = frameSize(image, recipe);
  if (!crop) return { id: 'original', swap: false };
  const aspect = (crop.width * frame.width) / (crop.height * frame.height);
  for (const [id] of SHAPES) for (const swap of [false, true]) {
    const wanted = aspectOf({ id, swap }, image, recipe);
    if (wanted && Math.abs(Math.log(aspect / wanted)) < 0.012) return { id, swap: swap && id !== '1:1' };
  }
  return { id: 'free', swap: false };
}

/** The largest crop of a shape inside another one, around the same middle. */
export function withShape(crop: Crop, aspect: number, image: Size, recipe: Pick<Recipe, 'rotation'>): Crop {
  const frame = frameSize(image, recipe), shape = (aspect * frame.height) / frame.width;
  const width = Math.min(crop.width, crop.height * shape), height = width / shape;
  return tidyCrop({ x: crop.x + (crop.width - width) / 2, y: crop.y + (crop.height - height) / 2, width, height });
}
