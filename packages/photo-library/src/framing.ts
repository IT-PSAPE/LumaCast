import { cropIsFilled, cropShapes, frameSize, imageToFrame, largestCrop, type Crop, type CropShape, type Face, type Recipe, type Size } from "@lumacast/photo-model";

// Framing people. Many frames of the wanted shape are tried. Only those that
// hold everyone with room for their bodies count; the best has the faces near
// the middle and the upper third, and does not take away more than it is worth.

/** A crop keeps at least this share of the picture. A group is in its place with more around it. */
const MIN_AREA = 0.5;
const MIN_AREA_GROUP = 0.65;
/** Whether a picture is of the faces in it: one is this sure and this large. Backs of heads and rows of small faces are not. */
const SURE = 0.85;
const PORTRAYED = 0.045;
const SCALES = 14;
const STEPS = 16;
const FACE_LINE = 0.37;
/** Saves people drifting out by rounding. */
const SLACK = 0.002;

type Box = { left: number; top: number; right: number; bottom: number };

/** Part of the frame around a face, given in face sizes from its corner. What lies outside the picture does not count. */
function around(face: Face, [left, top, right, bottom]: readonly [number, number, number, number], image: Size, recipe: Recipe): Box {
  const inside = (value: number) => Math.max(0, Math.min(1, value));
  const corners = [[left, top], [right, top], [left, bottom], [right, bottom]].map(([x, y]) =>
    imageToFrame([inside(face.x + x! * face.width), inside(face.y + y! * face.height)], image, recipe));
  const xs = corners.map(([x]) => inside(x)), ys = corners.map(([, y]) => inside(y));
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}
const HEAD = [-0.3, -0.5, 1.3, 1.2] as const;
/** Down to the hands of someone who sits. */
const BODY = [-1.1, -0.6, 2.1, 5] as const;

const union = (boxes: Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)),
});
const holds = (crop: Crop, box: Box) =>
  box.left >= crop.x - SLACK && box.top >= crop.y - SLACK && box.right <= crop.x + crop.width + SLACK && box.bottom <= crop.y + crop.height + SLACK;

function* framesOf(shape: CropShape, image: Size, recipe: Recipe, minArea: number): Iterable<Crop> {
  const frame = frameSize(image, recipe), ratio = frame.width / frame.height;
  const wanted = (cropShapes.find(([id]) => id === shape)?.[2] ?? ratio) / ratio;
  const full = { width: Math.min(1, wanted), height: Math.min(1, 1 / wanted) };
  const smallest = Math.min(1, Math.sqrt(minArea / (full.width * full.height)));
  for (let i = 0; i < SCALES; i++) {
    const scale = 1 - ((1 - smallest) * i) / (SCALES - 1);
    const width = full.width * scale, height = full.height * scale;
    for (let sx = 0; sx <= (width < 1 ? STEPS : 0); sx++)
      for (let sy = 0; sy <= (height < 1 ? STEPS : 0); sy++) {
        const crop = { x: ((1 - width) * sx) / STEPS, y: ((1 - height) * sy) / STEPS, width, height };
        if (cropIsFilled(crop, image, recipe)) yield crop;
      }
  }
}

function score(crop: Crop, heads: Box): number {
  const x = ((heads.left + heads.right) / 2 - crop.x) / crop.width, y = ((heads.top + heads.bottom) / 2 - crop.y) / crop.height;
  const size = Math.sqrt(((heads.right - heads.left) * (heads.bottom - heads.top)) / (crop.width * crop.height));
  // Closer is better until the people fill about a third, and every cut has a price.
  return 1.2 * Math.min(0.35, size) - 5 * (x - 0.5) ** 2 - 5 * (y - FACE_LINE) ** 2 - 0.5 * (1 - crop.width * crop.height) ** 2;
}

/**
 * A crop around the people, or null when the picture is not clearly of the
 * faces found in it. `everyone` is false when the shape cannot hold them all;
 * the crop is then the largest of that shape, placed over the people.
 */
export function suggestCrop(image: Size, recipe: Recipe, shape: CropShape, faces: Face[]): { crop: Crop; everyone: boolean } | null {
  const longest = Math.max(image.width, image.height);
  if (!faces.some((face) => face.confidence >= SURE && (face.width * image.width) / longest >= PORTRAYED)) return null;
  const heads = union(faces.map((face) => around(face, HEAD, image, recipe)));
  const frames = [...framesOf(shape, image, recipe, faces.length > 1 ? MIN_AREA_GROUP : MIN_AREA)];
  const best = (crops: Crop[]) => crops.reduce<Crop | null>((a, b) => (a && score(a, heads) >= score(b, heads) ? a : b), null);
  const bodies = union(faces.map((face) => around(face, BODY, image, recipe)));
  const everyone = best(frames.filter((crop) => holds(crop, bodies))) ?? best(frames.filter((crop) => holds(crop, heads)));
  if (everyone) return { crop: everyone, everyone: true };
  const largest = largestCrop(image, recipe, cropShapes.find(([id]) => id === shape)?.[2] ?? undefined);
  const across = (start: number, end: number, length: number) => Math.max(0, Math.min(1 - length, (start + end) / 2 - length / 2));
  const placed = { ...largest, x: across(heads.left, heads.right, largest.width), y: across(heads.top, heads.bottom, largest.height) };
  return { crop: cropIsFilled(placed, image, recipe) ? placed : largest, everyone: false };
}
