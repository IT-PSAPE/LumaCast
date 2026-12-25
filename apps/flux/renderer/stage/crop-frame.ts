import { cropIsFilled, fillCrop, frameSize, imageToFrame, largestCrop, tidyCrop, type Crop, type Point, type Recipe, type Size } from '@lumacast/photo-model';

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

/** Null when the crop is what the photo shows anyway. A tilted photo shows less without one, so there it stays. */
export function orWhole(crop: Crop, recipe: Recipe): Crop | null {
  return !recipe.straighten && !recipe.perspectiveX && !recipe.perspectiveY && crop.x < 0.0005 && crop.y < 0.0005 && crop.width > 0.999 && crop.height > 0.999 ? null : crop;
}

// Ratios, written as width : height. What a name says is what every photo gets, wide or upright.

export const RATIOS = ['1:1', '4:5', '5:7', '2:3', '4:3', '16:9'] as const;
const NUMBER = /^(\d+(?:[.,]\d*)?|[.,]\d+)$/;

/** A ratio as it is kept, or null when these two do not make a usable one. */
export function readRatio(width: string, height: string): string | null {
  const [w, h] = [width, height].map((side) => (NUMBER.test(side.trim()) ? Number(side.trim().replace(',', '.')) : 0)) as [number, number];
  return w > 0 && h > 0 && w / h >= 0.1 && w / h <= 10 ? `${w}:${h}` : null;
}
export const aspectOf = (ratio: string): number => { const [width, height] = ratio.split(':').map(Number) as [number, number]; return width / height; };
export const turned = (ratio: string): string => ratio.split(':').reverse().join(':');

const near = (a: number, b: number) => Math.abs(Math.log(a / b));
const SAME = 0.005;

/** What a photo's frame follows. `row` is the choice in the menu, `name` how it lies on this photo: 4:5 reads 5:4 when it is swapped. */
export interface Followed { row: string; name: string; aspect: number }

/** Reads the ratio from the frame. The one that was chosen goes first, because a photo can have the same one itself. */
export function followed(crop: Crop | null, image: Size, recipe: Pick<Recipe, 'rotation'>, own: readonly string[] = [], chosen: string | null = null): Followed {
  const frame = frameSize(image, recipe), original = frame.width / frame.height, aspect = crop ? original * (crop.width / crop.height) : original;
  // Someone's own 9:16 goes before a swapped 16:9.
  const every = [...RATIOS, ...own], rows = [...every.map((row) => ({ row, name: row })), ...every.map((row) => ({ row, name: turned(row) }))].map((one) => ({ ...one, aspect: aspectOf(one.name) }));
  const picked = rows.find(({ name }) => name === chosen);
  if (picked && near(picked.aspect, aspect) < SAME) return picked;
  if (near(original, aspect) < SAME) return { row: 'original', name: 'Original', aspect: original };
  const [best] = rows.filter((one) => near(one.aspect, aspect) < SAME).sort((a, b) => near(a.aspect, aspect) - near(b.aspect, aspect));
  return best ?? { row: 'custom', name: 'Custom', aspect };
}

/** Width and height change places. A frame that was as large as it could be stays that, another one keeps its middle. */
export function swapped(crop: Crop, image: Size, recipe: Recipe): Crop {
  const frame = frameSize(image, recipe), aspect = (crop.width * frame.width) / (crop.height * frame.height);
  const largest = largestCrop(image, recipe, aspect);
  if ((['x', 'y', 'width', 'height'] as const).every((side) => Math.abs(largest[side] - crop[side]) < 0.002)) return largestCrop(image, recipe, 1 / aspect);
  const width = (crop.height * frame.height) / frame.width, height = (crop.width * frame.width) / frame.height, fit = Math.min(1, 1 / width, 1 / height);
  const place = (from: number, long: number, now: number) => Math.max(0, Math.min(1 - now, from + (long - now) / 2));
  return tidyCrop(fillCrop({ x: place(crop.x, crop.width, width * fit), y: place(crop.y, crop.height, height * fit), width: width * fit, height: height * fit }, image, recipe));
}

/** The largest crop of a ratio inside another one, around the same middle. */
export function withAspect(crop: Crop, aspect: number, image: Size, recipe: Pick<Recipe, 'rotation'>): Crop {
  const frame = frameSize(image, recipe), shape = (aspect * frame.height) / frame.width;
  const width = Math.min(crop.width, crop.height * shape), height = width / shape;
  return tidyCrop({ x: crop.x + (crop.width - width) / 2, y: crop.y + (crop.height - height) / 2, width, height });
}
