import { expect, it } from "vitest";
import { neutralRecipe, type Photo } from "@lumacast/photo-model";
import { recipeForPhoto } from "../../../apps/flux/renderer/photo-draft";

it("uses a draft only for the photo revision that owns it", () => {
  const photo = {
    id: "one", revision: 2, recipe: neutralRecipe(),
  } as Photo;
  const draft = { photoId: "one", revision: 2, recipe: { ...photo.recipe, exposure: 1 } };
  expect(recipeForPhoto(photo, draft)).toBe(draft.recipe);
  expect(recipeForPhoto({ ...photo, revision: 3 }, draft)).toBe(photo.recipe);
  expect(recipeForPhoto({ ...photo, id: "two" }, draft)).toBe(photo.recipe);
  expect(recipeForPhoto(undefined, draft)).toBeUndefined();
});
