import { expect, it } from "vitest";
import { flattenRecipe, imageToOutput, neutralRecipe, outputToImage, type Recipe } from "@lumacast/photo-model";
import * as native from "@lumacast/photo-native";

it("puts every place where photo-model does", () => {
  const image = { width: 6000, height: 4000 };
  const cases: Partial<Recipe>[] = [
    {}, { rotation: 1 }, { rotation: 3, flipX: true }, { straighten: -11 }, { perspectiveX: 60, perspectiveY: -45 },
    { rotation: 2, flipX: true, flipY: true, straighten: 7, perspectiveX: 30, perspectiveY: 80 },
  ];
  for (const patch of cases) {
    const recipe = { ...neutralRecipe(), ...patch }, flat = flattenRecipe(recipe);
    for (const [x, y] of [[0, 0], [0.31, 0.82], [1, 0.5]] as const)
      for (const toImage of [true, false]) {
        const expected = (toImage ? outputToImage : imageToOutput)([x, y], image, recipe);
        const got = native.placeOf(flat, image.width, image.height, x, y, toImage);
        expect(got[0]).toBeCloseTo(expected[0], 9);
        expect(got[1]).toBeCloseTo(expected[1], 9);
      }
  }
});
