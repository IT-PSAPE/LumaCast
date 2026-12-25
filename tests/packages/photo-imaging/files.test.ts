import { expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import { neutralRecipe, startingRecipe } from "@lumacast/photo-model";
import { difference, engine, inFolder, mean, scene } from "./picture.js";
import { dng } from "./synthetic-dng.js";

const small = scene(300, 200);
const picture = () => sharp(small.data, { raw: { width: 300, height: 200, channels: 3 } });

it("reads the size and camera data of a photo that lies on its side", async () => {
  const file = inFolder("turned.jpg");
  await picture().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Make: "Canon", Model: "Canon EOS R6" }, IFD2: { DateTimeOriginal: "2026:05:04 10:20:30", FNumber: "28/10" } }).jpeg({ quality: 95 }).toFile(file);
  const info = await engine.inspect(file);
  expect(info).toMatchObject({ width: 200, height: 300, format: "jpeg" });
  expect(JSON.stringify(info.metadata)).toMatch(/R6.*2026|2026.*R6/);
  const upright = await engine.render({ path: file, recipe: neutralRecipe() });
  expect(upright).toMatchObject({ width: 200, height: 300 });
  // The dark left side of the scene is at the top once turned clockwise.
  expect(mean(upright, 0, 0, 1, 0.2)[1]).toBeLessThan(mean(upright, 0, 0.8, 1, 1)[1] - 60);
});

it("keeps the colours of a wide profile and embeds the one asked for", async () => {
  const file = inFolder("p3.png");
  const red = { create: { width: 64, height: 64, channels: 3 as const, background: "#ff0000" } };
  // Pure red as Display P3 is redder than sRGB can say.
  const icc = (await sharp(await sharp(red).withIccProfile("p3").png().toBuffer()).metadata()).icc!;
  await writeFile(inFolder("p3.icc"), icc);
  const tagged = await engine.encode({ path: await flat(), recipe: neutralRecipe(), format: "png", colorSpace: "p3" });
  await writeFile(file, tagged);
  expect((await sharp(tagged).metadata()).icc).toEqual(icc);
  const again = await engine.render({ path: file, recipe: neutralRecipe(), colorSpace: "p3" });
  const first = await engine.render({ path: await flat(), recipe: neutralRecipe(), colorSpace: "p3" });
  expect(difference(first, again).largest).toBeLessThanOrEqual(1);
  expect((await sharp(await engine.encode({ path: file, recipe: neutralRecipe(), format: "jpeg" })).metadata()).icc?.length).toBeGreaterThan(300);

  async function flat() {
    const path = inFolder("flat.png");
    await picture().png().toFile(path);
    return path;
  }
});

it("opens a RAW file, upright, and lets it be edited", async () => {
  const file = inFolder("sensor.dng");
  await writeFile(file, dng(6, 96, 64));
  expect(await engine.inspect(file)).toMatchObject({ width: 64, height: 96, format: "dng", metadata: expect.objectContaining({ Camera: expect.stringContaining("Synthetic") }) });
  const plain = await engine.render({ path: file, recipe: startingRecipe(true) });
  expect(plain).toMatchObject({ width: 64, height: 96 });
  const brighter = await engine.render({ path: file, recipe: { ...startingRecipe(true), exposure: 1 } });
  expect(mean(brighter)[1]).toBeGreaterThan(mean(plain)[1] + 10);
  // Light rises along the sensor's rows, which run down the upright picture.
  expect(mean(plain, 0, 0.8, 1, 1)[1]).toBeGreaterThan(mean(plain, 0, 0, 1, 0.2)[1]);
});

it("reports damaged and foreign files instead of failing the process", async () => {
  const jpeg = await picture().jpeg().toBuffer(), raw = dng(1, 96, 64);
  const damaged: [string, Uint8Array][] = [
    ["empty.jpg", new Uint8Array()], ["text.jpg", Buffer.from("not a picture")], ["empty.cr2", new Uint8Array()], ["text.nef", Buffer.from("not a picture")],
    ["head.jpg", jpeg.subarray(0, 200)], ["head.dng", raw.subarray(0, 150)],
  ];
  for (const [name, bytes] of damaged) {
    await writeFile(inFolder(name), bytes);
    await expect(engine.render({ path: inFolder(name), recipe: neutralRecipe(), maxEdge: 100 })).rejects.toThrow();
  }
  await expect(engine.render({ path: inFolder("missing.jpg"), recipe: neutralRecipe() })).rejects.toThrow();
  // Bytes gone or changed anywhere give a picture or an error, never a crash.
  for (let i = 1; i < 12; i++) {
    const cut = inFolder(`cut${i}.dng`), changed = inFolder(`changed${i}.dng`), noisy = Buffer.from(raw);
    for (let k = 0; k < 6; k++) noisy[(i * 37 + k * 61) % 420] = (i * 91 + k * 53) % 256;
    await writeFile(cut, raw.subarray(0, Math.floor((raw.length * i) / 12)));
    await writeFile(changed, noisy);
    for (const path of [cut, changed]) await engine.render({ path, recipe: neutralRecipe(), maxEdge: 100 }).catch((error) => expect(error).toBeInstanceOf(Error));
  }
});
