import { expect, it } from "vitest";
import { cropAfter, cropSchema, mirrorPatch, turnPatch, shownCrop, cropIsFilled, frameToImage, imageToFrame, largestCrop, neutralRecipe, outputSize, outputToImage, imageToOutput, type Recipe } from "@lumacast/photo-model";

const image = { width: 6000, height: 4000 };
const recipe = (patch: Partial<Recipe>): Recipe => ({ ...neutralRecipe(), ...patch });
const all = recipe({ rotation: 1, flipX: true, straighten: 7, perspectiveX: 30, perspectiveY: -45 });

it("moves a place on the photo to the frame and back", () => {
  for (const point of [[0, 0], [0.3, 0.8], [1, 0.5]] as const) {
    const back = frameToImage(imageToFrame(point, image, all), image, all);
    expect(back[0]).toBeCloseTo(point[0], 9);
    expect(back[1]).toBeCloseTo(point[1], 9);
    const shown = outputToImage(imageToOutput(point, image, all), image, all);
    expect(shown[0]).toBeCloseTo(point[0], 9);
  }
});

it("turns clockwise: the top left corner goes to the top right", () => {
  const [x, y] = imageToFrame([0, 0], image, recipe({ rotation: 1 }));
  expect([x, y]).toEqual([expect.closeTo(1, 9), expect.closeTo(0, 9)]);
  // Straightening clockwise lowers the right-hand side.
  expect(imageToFrame([1, 0.5], image, recipe({ straighten: 5 }))[1]).toBeGreaterThan(0.5);
});

it("leaves no empty corner in the crop it chooses", () => {
  for (const r of [recipe({ straighten: 12 }), all]) {
    const crop = largestCrop(image, r);
    expect(cropIsFilled(crop, image, r)).toBe(true);
    expect(crop.width).toBeGreaterThan(0.3);
  }
  expect(outputSize(image, recipe({}))).toEqual(image);
  const square = outputSize(image, recipe({ crop: largestCrop(image, recipe({}), 1) }));
  expect(square).toEqual({ width: 4000, height: 4000 });
});

it("keeps a crop over the same part of the photo, whatever turns", () => {
  const crop = { x: 0.05, y: 0.02, width: 0.3, height: 0.25 };
  expect(turnPatch(recipe({ crop: { x: 0, y: 0, width: 0.5, height: 0.25 } }), 1).crop).toEqual({ x: 0.75, y: 0, width: 0.25, height: 0.5 });
  const middle = (r: Recipe) => outputToImage([0.5, 0.5], image, r);
  for (const before of [recipe({ crop }), recipe({ crop, flipX: true }), recipe({ crop, flipY: true, rotation: 3 })])
    for (const after of [{ ...before, ...turnPatch(before, 1) }, { ...before, ...turnPatch(before, -1) }, { ...before, ...mirrorPatch(before, "x") }, { ...before, ...mirrorPatch(before, "y") }, { ...before, rotation: (before.rotation + 1) % 4, crop: cropAfter({ rotation: (before.rotation + 1) % 4 }, before, image) }]) {
      expect(middle(after)[0]).toBeCloseTo(middle(before)[0], 6);
      expect(middle(after)[1]).toBeCloseTo(middle(before)[1], 6);
      expect(cropSchema.safeParse(after.crop).success).toBe(true);
    }
  expect(cropAfter({ exposure: 1 }, recipe({ crop }), image)).toEqual(crop);
  expect(cropAfter({ crop: null, straighten: 3 }, recipe({ crop }), image)).toBeNull();
  const tilted = { straighten: 8, crop: { x: 0, y: 0, width: 1, height: 1 } };
  expect(cropIsFilled(cropAfter(tilted, recipe({}), image)!, image, recipe(tilted))).toBe(true);
});

it("turns and mirrors what is on screen, even when it is mirrored, tilted and in perspective", () => {
  const before = recipe({ flipX: true, straighten: 7, perspectiveX: 30, perspectiveY: -45, crop: { x: 0.2, y: 0.25, width: 0.4, height: 0.3 } });
  const at = [0.2, 0.7] as const;
  const close = (a: readonly number[], b: readonly number[]) => { expect(a[0]).toBeCloseTo(b[0]!, 6); expect(a[1]).toBeCloseTo(b[1]!, 6); };
  const place = outputToImage(at, image, before);
  close(imageToOutput(place, image, { ...before, ...turnPatch(before, 1) }), [1 - at[1], at[0]]);
  close(imageToOutput(place, image, { ...before, ...turnPatch(before, -1) }), [at[1], 1 - at[0]]);
  close(imageToOutput(place, image, { ...before, ...mirrorPatch(before, "x") }), [1 - at[0], at[1]]);
  close(imageToOutput(place, image, { ...before, ...mirrorPatch(before, "y") }), [at[0], 1 - at[1]]);
  expect(shownCrop(image, before)).toEqual(before.crop);
});
