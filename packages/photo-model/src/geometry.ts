import type { Crop, Recipe } from "./recipe.js";

// How a place on the photo moves through turning, perspective and
// straightening. The engine (packages/photo-native/src/geometry.h) uses the same
// formulas; tests/packages/photo-native compares the two.
//
//   image   0..1 on the upright, lens-corrected photo. Masks and spots live here.
//   frame   0..1 on the picture after quarter turns, mirroring, perspective and
//           straightening. Its shape is the photo's, turned. The crop lives here.
//   output  0..1 inside the crop: what the person sees.

export type Point = readonly [number, number];
export type Size = { width: number; height: number };
export type GeometryRecipe = Pick<Recipe, "rotation" | "flipX" | "flipY" | "straighten" | "perspectiveX" | "perspectiveY" | "crop">;

/** How far the slider's end tilts the picture. */
export const PERSPECTIVE_STRENGTH = 0.35;

export function frameSize(image: Size, recipe: Pick<Recipe, "rotation">): Size {
  return recipe.rotation % 2 ? { width: image.height, height: image.width } : { width: image.width, height: image.height };
}

export function imageToFrame(point: Point, image: Size, recipe: GeometryRecipe): Point {
  // Pixels from the middle.
  let x = (point[0] - 0.5) * image.width;
  let y = (point[1] - 0.5) * image.height;
  for (let turn = 0; turn < recipe.rotation; turn++) [x, y] = [-y, x];
  if (recipe.flipX) x = -x;
  if (recipe.flipY) y = -y;
  const { width, height } = frameSize(image, recipe);
  const w = 1 + (recipe.perspectiveX / 100) * PERSPECTIVE_STRENGTH * (x / (width / 2)) + (recipe.perspectiveY / 100) * PERSPECTIVE_STRENGTH * (y / (height / 2));
  x /= w;
  y /= w;
  const angle = (recipe.straighten * Math.PI) / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return [(x * c - y * s) / width + 0.5, (x * s + y * c) / height + 0.5];
}

export function frameToImage(point: Point, image: Size, recipe: GeometryRecipe): Point {
  const { width, height } = frameSize(image, recipe);
  const fx = (point[0] - 0.5) * width, fy = (point[1] - 0.5) * height;
  const angle = (recipe.straighten * Math.PI) / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  let x = fx * c + fy * s;
  let y = -fx * s + fy * c;
  // x' = x / (1 + kx x + ky y) turned around: x = x' / (1 - kx x' - ky y').
  const kx = ((recipe.perspectiveX / 100) * PERSPECTIVE_STRENGTH) / (width / 2);
  const ky = ((recipe.perspectiveY / 100) * PERSPECTIVE_STRENGTH) / (height / 2);
  const w = 1 - kx * x - ky * y;
  x /= w;
  y /= w;
  if (recipe.flipX) x = -x;
  if (recipe.flipY) y = -y;
  for (let turn = 0; turn < recipe.rotation; turn++) [x, y] = [y, -x];
  return [x / image.width + 0.5, y / image.height + 0.5];
}

const EDGE = 1e-6;
/** Whether a crop shows only photo, with no empty corner. The photo's outline stays straight-edged, so the corners decide. */
export function cropIsFilled(crop: Crop, image: Size, recipe: GeometryRecipe): boolean {
  return [[crop.x, crop.y], [crop.x + crop.width, crop.y], [crop.x, crop.y + crop.height], [crop.x + crop.width, crop.y + crop.height]].every(
    (corner) => {
      const [x, y] = frameToImage([corner[0]!, corner[1]!], image, recipe);
      return x >= -EDGE && x <= 1 + EDGE && y >= -EDGE && y <= 1 + EDGE;
    },
  );
}

/** Shrinks a crop around `around` (its middle by default) until it shows only photo. */
export function fillCrop(crop: Crop, image: Size, recipe: GeometryRecipe): Crop {
  if (cropIsFilled(crop, image, recipe)) return crop;
  const cx = crop.x + crop.width / 2, cy = crop.y + crop.height / 2;
  const at = (scale: number, mx: number, my: number): Crop => ({
    x: mx - (crop.width * scale) / 2, y: my - (crop.height * scale) / 2, width: crop.width * scale, height: crop.height * scale,
  });
  // A middle that is itself outside the photo moves to the centre of the frame.
  const middle = cropIsFilled({ x: cx, y: cy, width: 0, height: 0 } as Crop, image, recipe) ? [cx, cy] as const : [0.5, 0.5] as const;
  let low = 0, high = 1;
  for (let i = 0; i < 40; i++) {
    const scale = (low + high) / 2;
    if (cropIsFilled(at(scale, ...middle), image, recipe)) low = scale;
    else high = scale;
  }
  return tidyCrop(at(Math.max(low, 0.01), ...middle));
}

/** The largest centred crop of a shape (width / height in pixels); the frame's own shape by default. */
export function largestCrop(image: Size, recipe: GeometryRecipe, aspect?: number): Crop {
  const frame = frameSize(image, recipe);
  const shape = (aspect ?? frame.width / frame.height) / (frame.width / frame.height);
  const width = Math.min(1, shape), height = Math.min(1, 1 / shape);
  return fillCrop({ x: (1 - width) / 2, y: (1 - height) / 2, width, height }, image, recipe);
}

/** The part of the frame that is shown. */
export const shownCrop = (image: Size, recipe: GeometryRecipe): Crop => recipe.crop ?? largestCrop(image, recipe);

/** Pixel size of the finished picture at full resolution. */
export function outputSize(image: Size, recipe: GeometryRecipe): Size {
  const frame = frameSize(image, recipe), crop = shownCrop(image, recipe);
  return { width: Math.max(1, Math.round(crop.width * frame.width)), height: Math.max(1, Math.round(crop.height * frame.height)) };
}

export function imageToOutput(point: Point, image: Size, recipe: GeometryRecipe): Point {
  const crop = shownCrop(image, recipe), [x, y] = imageToFrame(point, image, recipe);
  return [(x - crop.x) / crop.width, (y - crop.y) / crop.height];
}
export function outputToImage(point: Point, image: Size, recipe: GeometryRecipe): Point {
  const crop = shownCrop(image, recipe);
  return frameToImage([crop.x + point[0] * crop.width, crop.y + point[1] * crop.height], image, recipe);
}

const tidy = (value: number) => Math.max(0, Math.min(1, value));
/** A crop kept inside the frame after rounding. */
export const tidyCrop = (c: Crop): Crop => {
  const x = tidy(c.x), y = tidy(c.y);
  return { x, y, width: Math.min(c.width, 1 - x), height: Math.min(c.height, 1 - y) };
};
const negative = (value: number) => (value ? -value : 0);

/** Turns the picture on screen a quarter turn, clockwise or back, whatever else has been done to it. */
export function turnPatch(recipe: GeometryRecipe, direction: 1 | -1): GeometryRecipe {
  const c = recipe.crop, clockwise = direction === 1;
  return {
    rotation: (recipe.rotation + (clockwise ? 1 : 3)) % 4,
    // Mirroring comes after turning, so a mirrored side becomes the other axis.
    flipX: recipe.flipY,
    flipY: recipe.flipX,
    straighten: recipe.straighten,
    perspectiveX: clockwise ? negative(recipe.perspectiveY) : recipe.perspectiveY,
    perspectiveY: clockwise ? recipe.perspectiveX : negative(recipe.perspectiveX),
    crop: c && tidyCrop(clockwise ? { x: 1 - c.y - c.height, y: c.x, width: c.height, height: c.width } : { x: c.y, y: 1 - c.x - c.width, width: c.height, height: c.width }),
  };
}

/** Mirrors the picture on screen, left to right or top to bottom. */
export function mirrorPatch(recipe: GeometryRecipe, axis: "x" | "y"): GeometryRecipe {
  const c = recipe.crop, across = axis === "x";
  return {
    rotation: recipe.rotation,
    flipX: across ? !recipe.flipX : recipe.flipX,
    flipY: across ? recipe.flipY : !recipe.flipY,
    straighten: negative(recipe.straighten),
    perspectiveX: across ? negative(recipe.perspectiveX) : recipe.perspectiveX,
    perspectiveY: across ? recipe.perspectiveY : negative(recipe.perspectiveY),
    crop: c && tidyCrop(across ? { ...c, x: 1 - c.x - c.width } : { ...c, y: 1 - c.y - c.height }),
  };
}

const geometryFields = ["rotation", "flipX", "flipY", "straighten", "perspectiveX", "perspectiveY"] as const satisfies readonly (keyof Recipe)[];
/** The crop after a patch: its own, made to fit, or the old one kept over the same part of the photo and refitted when the picture under it moved. */
export function cropAfter(patch: Partial<Recipe>, before: Recipe, image: Size): Crop | null {
  if ("crop" in patch) return patch.crop ? tidyCrop(fillCrop(patch.crop, image, { ...before, ...patch })) : null;
  if (!before.crop || !geometryFields.some((field) => field in patch && patch[field] !== before[field])) return before.crop;
  const after = { ...before, ...patch }, c = before.crop;
  const sideways = (after.rotation - before.rotation) % 2 !== 0;
  const width = sideways ? c.height : c.width, height = sideways ? c.width : c.height;
  const [cx, cy] = imageToFrame(frameToImage([c.x + c.width / 2, c.y + c.height / 2], image, before), image, after);
  const x = Math.max(0, Math.min(1 - width, cx - width / 2)), y = Math.max(0, Math.min(1 - height, cy - height / 2));
  return tidyCrop(fillCrop({ x, y, width, height }, image, after));
}
