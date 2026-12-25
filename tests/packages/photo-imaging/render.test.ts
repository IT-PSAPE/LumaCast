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
/** An edit that uses every stage. */
const busy = recipe({
  exposure: 0.4, contrast: 20, highlights: -40, shadows: 35, temperature: 15, vibrance: 25, clarity: 30, dehaze: 15, texture: 20, vignette: -30,
  noiseLuminance: 20, straighten: 4, perspectiveY: 15, lensDistortion: 10,
  masks: [{ id: "m", name: "Left", enabled: true, invert: false, parts: [{ op: "add", on: true, shape: { type: "radial", center: [0.3, 0.5], radiusX: 0.2, radiusY: 0.2, angle: 0, feather: 60 } }], adjustments: { ...neutralMaskAdjustments(), exposure: 0.8 } }],
});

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

  const small = await engine.render({ path: file, recipe: { ...busy, texture: 0, noiseLuminance: 0 }, maxEdge: 300 });
  const whole = await engine.render({ path: file, recipe: { ...busy, texture: 0, noiseLuminance: 0 } });
  const shrunk = await sharp(whole.data, { raw: { width: whole.width, height: whole.height, channels: 4 } }).removeAlpha().resize(small.width, small.height).raw().toBuffer();
  expect(difference(small, { width: small.width, height: small.height, data: shrunk }).mean).toBeLessThan(2.5);
});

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
  const mask = await engine.render({ path: file, recipe: { ...busy, straighten: 0, perspectiveY: 0 }, maskId: "m", maxEdge: 300 });
  expect(mean(mask, 0.28, 0.48, 0.32, 0.52)[0]).toBeGreaterThan(240);
  expect(mean(mask, 0.8, 0, 1, 1)[0]).toBe(0);
});
