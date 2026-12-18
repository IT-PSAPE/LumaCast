import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { inspectImage, renderImage } from "@lumacast/photo-imaging";
import { neutralRecipe } from "@lumacast/photo-model";

it("renders crop and exposure without modifying the cached neutral preview", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "flux-render-"));
  try {
    const file = path.join(directory, "source.png");
    await sharp({ create: { width: 8, height: 4, channels: 3, background: "#606060" } }).png().toFile(file);
    expect(await inspectImage(file)).toMatchObject({ width: 8, height: 4, format: "png" });
    const recipe = neutralRecipe();
    const options = { preview: true, format: "png" as const };
    const before = await renderImage(file, recipe, options);
    const brighter = await renderImage(file, { ...recipe, exposure: 1 }, options);
    const edited = await renderImage(file, {
      ...recipe, exposure: 1, crop: { x: 0.25, y: 0, width: 0.5, height: 1 },
    }, options);
    expect(await sharp(edited).metadata()).toMatchObject({ width: 4, height: 4 });
    const originalPixel = (await sharp(before).raw().toBuffer())[0]!;
    const brighterPixel = (await sharp(brighter).raw().toBuffer())[0]!;
    expect(brighterPixel).toBeGreaterThan(originalPixel);
    expect(await renderImage(file, recipe, options)).toEqual(before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
