import { expect, it } from "vitest";
import { cropIsFilled, cropSchema, upgradeCrop, curveSchema, flattenRecipe, neutralRecipe, patchSchema, recipeSchema } from "@lumacast/photo-model";

it("keeps partial edits partial and rejects values outside their range", () => {
  expect(patchSchema.parse({ exposure: 1 })).toEqual({ exposure: 1 });
  expect(recipeSchema.parse({ exposure: 1 })).toEqual({ ...neutralRecipe(), exposure: 1 });
  expect(cropSchema.safeParse({ x: 0.75, y: 0, width: 0.5, height: 1 }).success).toBe(false);
  expect(patchSchema.safeParse({ exposure: 6 }).success).toBe(false);
  expect(curveSchema.safeParse([[0.5, 0], [0.2, 1]]).success).toBe(false);
});

it("opens edits saved before the native engine", () => {
  const old = { exposure: 0.5, brightness: 20, hue: 10, vignette: 30, lensRed: 5, lensBlue: 0, straighten: 4, flipX: true, flipY: false, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } };
  expect(recipeSchema.parse(old)).toEqual({ ...neutralRecipe(), exposure: 0.7, vignette: -30, straighten: -4, flipX: true, crop: old.crop });
  // A straightened photo's crop used to be measured inside the upright part.
  const image = { width: 6000, height: 4000 };
  const upgraded = recipeSchema.parse(upgradeCrop({ ...old, crop: { x: 0, y: 0, width: 1, height: 1 } }, image));
  expect(upgraded.crop!.width).toBeCloseTo(0.9068, 3);
  expect(cropIsFilled(upgraded.crop!, image, upgraded)).toBe(true);
  // An upgraded edit is left alone when it is read again.
  const once = recipeSchema.parse(old);
  expect(recipeSchema.parse(once)).toEqual(once);
});

it("lays a look under the person's own adjustments", () => {
  const flat = flattenRecipe({ ...neutralRecipe(), contrast: 10, look: { id: "film", amount: 50 } });
  expect(flat.contrast).toBe(7);
  expect(flat.grain).toBe(9);
  expect(flat.curves).toHaveLength(1);
  expect(flat.grading?.shadows.saturation).toBe(5);
  expect(flattenRecipe({ ...neutralRecipe(), look: { id: "gone", amount: 100 } })).toEqual(flattenRecipe(neutralRecipe()));
});
