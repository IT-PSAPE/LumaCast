import { expect, it } from "vitest";
import { cropSchema, neutralRecipe, patchSchema, recipeSchema } from "@lumacast/photo-model";

it("keeps partial edits partial and rejects crops outside the image", () => {
  expect(patchSchema.parse({ exposure: 1 })).toEqual({ exposure: 1 });
  expect(recipeSchema.parse({ exposure: 1 })).toEqual({ ...neutralRecipe(), exposure: 1 });
  expect(cropSchema.safeParse({ x: 0.75, y: 0, width: 0.5, height: 1 }).success).toBe(false);
  expect(patchSchema.safeParse({ exposure: 6 }).success).toBe(false);
});
