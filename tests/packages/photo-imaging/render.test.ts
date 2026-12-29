import { beforeAll, expect, it } from "vitest";
import sharp from "sharp";
import { neutralMaskAdjustments, neutralRecipe, type Recipe } from "@lumacast/photo-model";
import { brightness, colorfulness, difference, engine, inFolder, mean, roughness, scene, type Pixels } from "./picture.js";

const original = scene();
let file = "";
beforeAll(async () => {
  file = inFolder("scene.png");
  await sharp(original.data, { raw: { width: original.width, height: original.height, channels: 3 } }).png().toFile(file);
});

const recipe = (patch: Partial<Recipe> = {}): Recipe => ({ ...neutralRecipe(), ...patch });
const render = (patch: Partial<Recipe> = {}, options = {}) => engine.render({ path: file, recipe: recipe(patch), ...options });
const decode = async (bytes: Uint8Array): Promise<Pixels> => {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
};
const lensProfile: NonNullable<Recipe["lensProfile"]> = {
  id: "test", name: "Test lens", source: "Lensfun", revision: "1", cameraCrop: 1, calibrationCrop: 1, aspect: 1.5, focal: 24,
  distortion: { model: "ptlens", terms: [0.02, -0.06, 0.09] }, tca: { model: "poly3", terms: [0, 0, 1.0004, 0, 0, 0.9997] }, vignette: [-0.4, 0.1, -0.05],
};
/** An edit that uses every stage. */
const busy = recipe({
  exposure: 0.4, contrast: 20, highlights: -40, shadows: 35, whites: 10, blacks: -10, temperature: 15, tint: 5, vibrance: 25, saturation: 10, clarity: 30, dehaze: 15, texture: 20,
  sharpening: 40, vignette: -30, grain: 25, noiseLuminance: 20, noiseColor: 30, defringe: 40, straighten: 4, perspectiveX: 8, perspectiveY: 15,
  lensProfile, lensDistortion: 10, lensVignette: 15,
  curves: { rgb: [[0, 0.02], [0.5, 0.55], [1, 1]], red: null, green: null, blue: [[0, 0], [0.5, 0.48], [1, 1]] },
  spots: [{ id: "s", mode: "heal", points: [[0.4, 0.6], [0.45, 0.62]], radius: 0.02, feather: 40, opacity: 100, source: null }],
  masks: [{
    id: "m", name: "Left", enabled: true, invert: false,
    parts: [
      { op: "add", on: true, shape: { type: "radial", center: [0.3, 0.5], radiusX: 0.2, radiusY: 0.2, angle: 0, feather: 60 } },
      { op: "add", on: true, shape: { type: "luminance", min: 0.6, max: 0.9, feather: 30 } },
    ],
    adjustments: { ...neutralMaskAdjustments(), exposure: 0.8, clarity: 20, sharpening: 20 },
  }],
});

/** Its mask without the part that follows brightness. */
const roundMask = busy.masks.map((mask) => ({ ...mask, parts: mask.parts.slice(0, 1) }));

it("leaves a photo without edits as it was, every time", async () => {
  const first = await render();
  expect(first).toMatchObject({ width: 900, height: 600 });
  expect(difference(original, first).largest).toBeLessThanOrEqual(1);
  await render({ exposure: 1 });
  expect(difference(first, await render()).largest).toBe(0);
});

it("exports exactly what the screen shows", async () => {
  const request = { path: file, recipe: busy, maxEdge: 500 };
  const screen = await engine.render({ ...request, priority: "interactive" });
  const exported = await decode(await engine.encode({ ...request, format: "png", priority: "background" }));
  expect([exported.width, exported.height]).toEqual([screen.width, screen.height]);
  expect(difference(screen, exported).largest).toBe(0);
});

it("shows the full export when looking closely, and nearly the same when small", async () => {
  const full = await decode(await engine.encode({ path: file, recipe: busy, format: "png" }));
  const part = await engine.render({ path: file, recipe: busy, region: { x: 0.25, y: 0.5, width: 0.3, height: 0.25 } });
  const at = { left: Math.round(full.width * 0.25), top: Math.round(full.height * 0.5), width: part.width, height: part.height };
  const crop = await sharp(full.data, { raw: { width: full.width, height: full.height, channels: 3 } }).extract(at).raw().toBuffer();
  expect(difference(part, { width: part.width, height: part.height, data: crop }).largest).toBe(0);

  // Without what works on single pixels, which a small picture does not have.
  const smooth = { ...busy, masks: roundMask, texture: 0, sharpening: 0, grain: 0, noiseLuminance: 0, noiseColor: 0, defringe: 0 };
  const small = await engine.render({ path: file, recipe: smooth, maxEdge: 300 });
  const whole = await engine.render({ path: file, recipe: smooth });
  const shrunk = await sharp(whole.data, { raw: { width: whole.width, height: whole.height, channels: 4 } }).removeAlpha().resize(small.width, small.height).raw().toBuffer();
  expect(difference(small, { width: small.width, height: small.height, data: shrunk }).mean).toBeLessThan(3);
});

it("exports a large photo, made in bands, as if it were made in one piece", async () => {
  const large = scene(3000, 2100), path = inFolder("large.png");
  await sharp(large.data, { raw: { width: large.width, height: large.height, channels: 3 } }).png({ compressionLevel: 1 }).toFile(path);
  const request = { path, recipe: { ...busy, crop: { x: 0, y: 0, width: 1, height: 1 } } };
  const piece = await engine.render({ ...request, priority: "interactive" }); // what is kept for the screen has no bands
  const bands = await engine.render({ ...request, priority: "background" });
  expect(bands).toMatchObject({ width: 3000, height: 2100 });
  expect(difference(piece, bands).largest).toBe(0);
}, 30_000);

it("crops, turns and leaves the corners of the whole frame clear", async () => {
  expect(await render({ crop: { x: 0.25, y: 0, width: 0.5, height: 1 } })).toMatchObject({ width: 450, height: 600 });
  expect(await render({ rotation: 1 }, { maxEdge: 300 })).toMatchObject({ width: 200, height: 300 });
  const frame = await render({ straighten: 15 }, { uncropped: true, maxEdge: 300 });
  expect(frame).toMatchObject({ width: 300, height: 200 });
  expect(frame.data[3]).toBe(0);
  expect(frame.data[(100 * 300 + 150) * 4 + 3]).toBe(255);
});

it("moves the picture the way each control says", async () => {
  const plain = await render();
  const dark = [0, 0, 0.2, 1] as const, bright = [0.8, 0, 1, 1] as const;
  const change = async (patch: Partial<Recipe>, of: (p: Pixels) => number) => of(await render(patch)) - of(plain);
  const part = (area: readonly [number, number, number, number]) => (p: Pixels) => mean(p, ...area).reduce((a, b) => a + b) / 3;
  const warmth = (p: Pixels) => mean(p)[0] - mean(p)[2];
  const magenta = (p: Pixels) => (mean(p)[0] + mean(p)[2]) / 2 - mean(p)[1];

  expect(await change({ exposure: 1 }, brightness)).toBeGreaterThan(15);
  expect(await change({ exposure: -1 }, brightness)).toBeLessThan(-15);
  expect(await change({ contrast: 60 }, (p) => part(bright)(p) - part(dark)(p))).toBeGreaterThan(5);
  expect(await change({ shadows: 80 }, part(dark))).toBeGreaterThan(10);
  expect(await change({ highlights: -80 }, part(bright))).toBeLessThan(-10);
  expect(await change({ whites: 60 }, part(bright))).toBeGreaterThan(3);
  expect(await change({ blacks: -60 }, part(dark))).toBeLessThan(-3);
  expect(await change({ temperature: 50 }, warmth)).toBeGreaterThan(10);
  expect(await change({ tint: 50 }, magenta)).toBeGreaterThan(5);
  expect(await change({ saturation: 50 }, colorfulness)).toBeGreaterThan(5);
  expect(await change({ vibrance: 50 }, colorfulness)).toBeGreaterThan(3);
  expect(colorfulness(await render({ monochrome: true }))).toBeLessThan(1);
  expect(await change({ sharpening: 80 }, roughness)).toBeGreaterThan(0.5);
  expect(await change({ texture: -80 }, roughness)).toBeLessThan(-0.5);
  expect(await change({ grain: 80 }, roughness)).toBeGreaterThan(0.5);
  expect(await change({ vignette: -80 }, (p) => mean(p, 0, 0, 0.1, 0.1)[0] / mean(p, 0.45, 0.45, 0.55, 0.55)[0])).toBeLessThan(0);
  expect(await change({ curves: { rgb: [[0, 0], [0.5, 0.7], [1, 1]], red: null, green: null, blue: null } }, brightness)).toBeGreaterThan(10);
});

it("counts the finished picture and shows a mask", async () => {
  const { histogram } = await render({ exposure: 5 }, { histogram: true, maxEdge: 300 });
  expect(histogram!.luminance).toHaveLength(256);
  expect(histogram!.red.reduce((a, b) => a + b)).toBe(300 * 200);
  expect(histogram!.luminance.slice(240).reduce((a, b) => a + b)).toBeGreaterThan(20_000);
  const mask = await engine.render({ path: file, recipe: { ...busy, masks: roundMask, straighten: 0, perspectiveX: 0, perspectiveY: 0 }, maskId: "m", maxEdge: 300 });
  expect(mean(mask, 0.28, 0.48, 0.32, 0.52)[0]).toBeGreaterThan(240);
  expect(mean(mask, 0.8, 0, 1, 1)[0]).toBe(0);
});

it("draws the same whichever slider came first", async () => {
  const plain = neutralRecipe();
  const clear = { ...busy, masks: busy.masks.map((mask) => ({ ...mask, adjustments: { ...mask.adjustments, dehaze: 40 } })) };
  // What the picture is made from stays between these, and each needs more of it than the one before.
  for (const recipe of [{ ...plain, exposure: 0.5 }, { ...plain, clarity: 40 }, { ...plain, dehaze: 40 }, { ...plain, clarity: 40, shadows: 20 }, busy, clear]) {
    const kept = await engine.render({ path: file, recipe, maxEdge: 500, priority: "interactive" });
    expect(difference(kept, await engine.render({ path: file, recipe, maxEdge: 500 })).largest).toBe(0);
  }
});

it("judges the light of a photo with clarity or haze taken away", async () => {
  // Judged from the photo afresh each time: nothing it needs is left from a render before.
  for (const adjusted of [{ clarity: 40 }, { dehaze: 40 }, { clarity: 40, dehaze: -20, exposure: 1 }, { masks: busy.masks }]) {
    const light = await engine.autoLight(file, { ...neutralRecipe(), ...adjusted });
    expect(Number.isFinite(light.exposure)).toBe(true);
  }
});
