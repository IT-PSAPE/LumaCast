import { expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import { LEAST_EXPORT_QUALITY, neutralRecipe, startingRecipe } from "@lumacast/photo-model";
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
  const exif = async (withMetadata?: boolean) => (await sharp(await engine.encode({ path: file, recipe: neutralRecipe(), format: "jpeg", ...(withMetadata !== undefined && { metadata: withMetadata }) })).metadata()).exif?.toString("latin1") ?? "";
  expect(await exif()).toContain("R6");
  expect(await exif(false)).toBe("");
  const upright = await engine.render({ path: file, recipe: neutralRecipe() });
  expect(upright).toMatchObject({ width: 200, height: 300 });
  // The dark left side of the scene is at the top once turned clockwise.
  expect(mean(upright, 0, 0, 1, 0.2)[1]).toBeLessThan(mean(upright, 0, 0.8, 1, 1)[1] - 60);
});

it("reads a wide profile as the colours it means, and exports with its own", async () => {
  const file = inFolder("wide.png");
  await picture().withIccProfile("p3").png().toFile(file);
  expect(difference(small, await engine.render({ path: file, recipe: neutralRecipe() })).largest).toBeLessThanOrEqual(2);
  const icc = (await sharp(await engine.encode({ path: file, recipe: neutralRecipe(), format: "jpeg" })).metadata()).icc!;
  expect(icc.toString("latin1").replaceAll("\0", "")).toContain("sRGB");
});

it("knows the size of a RAW file with all colours in every pixel, however it is read", async () => {
  const file = inFolder("linear.dng");
  await writeFile(file, dng(6, 240, 160, true));
  // A quick reading, which halves other RAW files.
  expect(await engine.render({ path: file, recipe: startingRecipe(true), maxEdge: 1500, draft: true })).toMatchObject({ width: 160, height: 240 });
});

it("says so before any work when a picture is too large for WebP", async () => {
  const file = inFolder("strip.png");
  await sharp({ create: { width: 17000, height: 8, channels: 3, background: "#8040c0" } }).png().toFile(file);
  const request = { path: file, recipe: neutralRecipe(), format: "webp" as const };
  await expect(engine.encode(request)).rejects.toThrow("16383 pixels");
  expect(await sharp(await engine.encode({ ...request, maxEdge: 1700 })).metadata()).toMatchObject({ width: 1700 });
  expect(await sharp(await engine.encode({ ...request, format: "png" })).metadata()).toMatchObject({ width: 17000 });
});

it.each(["jpeg", "webp"] as const)("keeps a %s no larger than its original, but not at any price", async (format) => {
  const file = inFolder(`within-${format}.jpg`), request = { path: file, recipe: neutralRecipe(), format, sharpen: true };
  const large = scene(900, 600), save = (quality: number) => sharp(large.data, { raw: { width: 900, height: 600, channels: 3 } }).jpeg({ quality }).toFile(file);
  const { size } = await save(92);
  const free = await engine.encode({ ...request, quality: 100 }), least = await engine.encode({ ...request, quality: LEAST_EXPORT_QUALITY });
  const kept = await engine.encode({ ...request, quality: 100, withinOriginal: true });
  expect(free.length).toBeGreaterThan(size);
  expect(kept.length).toBeLessThanOrEqual(size);
  expect(kept.length).toBeGreaterThan(least.length);
  // The profile stays.
  expect((await sharp(kept).metadata()).icc).toBeDefined();
  // The original is compressed so much that no good picture is as small.
  await save(20);
  expect(await engine.encode({ ...request, quality: 100, withinOriginal: true })).toEqual(await engine.encode({ ...request, quality: LEAST_EXPORT_QUALITY }));
  // A quality chosen below that stays.
  expect(await engine.encode({ ...request, quality: 50, withinOriginal: true })).toEqual(await engine.encode({ ...request, quality: 50 }));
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
