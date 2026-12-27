import { afterAll, describe, expect, it, vi } from "vitest";
import { flattenRecipe, neutralMaskAdjustments, neutralRecipe, type MaskShape, type Recipe } from "@lumacast/photo-model";
import * as native from "../../../packages/photo-native/index.js";

// Drawing the test pictures is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

// Spots, masks and measurements through the addon, on pictures drawn here.

type Color = readonly [number, number, number];
const opened: native.PhotoHandle[] = [];
const curve = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
async function draw(width: number, height: number, at: (x: number, y: number) => Color) {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(at(x, y).map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * width + x) * 3);
  const { handle } = await native.openPixels(
    { data, width, height, channels: 3, sixteenBit: false, curves: [curve, curve, curve], matrix: [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041], fullWidth: width, fullHeight: height },
    "interactive",
  );
  opened.push(handle);
  return handle;
}
afterAll(() => opened.forEach((handle) => native.release(handle)));

const recipe = (patch: Partial<Recipe>) => flattenRecipe({ ...neutralRecipe(), ...patch });
/** Repeatable grain. */
const grain = (x: number, y: number) => {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return (v - Math.floor(v) - 0.5) * 8;
};
type Picture = { width: number; height: number; data: Uint8Array };
const mean = (p: Picture, x0: number, y0: number, x1: number, y1: number, channel = 0) => {
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += p.data[(y * p.width + x) * 4 + channel]!;
  return sum / ((x1 - x0) * (y1 - y0));
};

describe("repairs", () => {
  // A wall that gets lighter to the right, with a dark mark on it.
  const wall = (x: number, y: number): Color => {
    const v = 90 + x / 6 + grain(x, y);
    return Math.hypot(x - 300, y - 200) < 12 ? [40, 20, 20] : [v, v * 0.9, v * 0.8];
  };
  const spot = { id: "s", mode: "heal" as const, points: [[300 / 600, 200 / 400]] as [number, number][], radius: 22 / 600, feather: 30, opacity: 100, source: null };

  it("heals a mark to the tone around it, keeps the grain and leaves the rest alone", async () => {
    const photo = await draw(600, 400, wall);
    const before = await native.render(photo, recipe({}), {}, "interactive");
    const after = await native.render(photo, recipe({ spots: [spot] }), {}, "interactive");
    expect(mean(before, 294, 194, 306, 206)).toBeLessThan(60);
    expect(Math.abs(mean(after, 290, 190, 310, 210) - 140)).toBeLessThan(3);
    const values = Array.from({ length: 20 }, (_, i) => after.data[(200 * 600 + 290 + i) * 4]!);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(3);
    expect(mean(after, 100, 100, 200, 150)).toBe(mean(before, 100, 100, 200, 150));
  });

  it("finds a source clear of the mark, and heals the same at a smaller size", async () => {
    const photo = await draw(600, 400, wall);
    const [dx, dy] = await native.healSource(photo, recipe({}), spot, "interactive");
    expect(Math.hypot(dx * 600, dy * 400)).toBeGreaterThan(33);
    const small = await native.render(photo, recipe({ spots: [spot] }), { maxEdge: 300 }, "interactive");
    expect(Math.abs(mean(small, 145, 95, 155, 105) - 140)).toBeLessThan(3);
  });

  it("repairs dust on a plain sky from the sky next to it, not from an object beside it", async () => {
    const boxes = [[330, 150, 372, 250], [86, 66, 154, 114], [436, 306, 504, 354], [66, 276, 134, 324]] as const;
    const sky = (dust: boolean) => (x: number, y: number): Color => {
      const box = boxes.some(([x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1);
      const v = box ? (Math.floor(y / 6) % 2 ? 50 : 130) : (200 + y / 20 + grain(x, y) / 3) * (dust && Math.hypot(x - 296, y - 200) < 14 ? 0.6 : 1);
      return [v * 0.85, v * 0.93, v];
    };
    const mark = { ...spot, points: [[296 / 600, 0.5]] as [number, number][], radius: 26 / 600, feather: 40 };
    const photo = await draw(600, 400, sky(true));
    const [dx, dy] = await native.healSource(photo, recipe({}), mark, "interactive");
    expect(Math.hypot(dx * 600, dy * 400)).toBeLessThan(150);
    const clean = await native.render(await draw(600, 400, sky(false)), recipe({}), {}, "interactive");
    const after = await native.render(photo, recipe({ spots: [mark] }), {}, "interactive");
    for (let y = 176; y < 224; y += 8) for (let x = 272; x < 320; x += 8) expect(Math.abs(mean(after, x, y, x + 8, y + 8) - mean(clean, x, y, x + 8, y + 8))).toBeLessThan(2);
  });

  it("does not keep the screen waiting while an export makes the same repairs", async () => {
    const photo = await draw(1200, 800, (x, y) => wall(x / 2, y / 2));
    let times = 0;
    const view = async (exporting: boolean) => {
      // Other places each time, so that nothing is ready from the last.
      const shift = ++times * 0.01;
      const spots = Array.from({ length: 10 }, (_, i) => ({ ...spot, points: [[0.1 + i * 0.08, 0.3 + shift]] as [number, number][], source: [0.02, 0.1] as [number, number] }));
      const exported = exporting && native.render(photo, recipe({ spots }), { channels: 3 }, "background");
      if (exporting) await new Promise((done) => setTimeout(done, 5)); // until it is under way
      const start = performance.now();
      await native.render(photo, recipe({ spots }), {}, "interactive");
      const took = performance.now() - start;
      await exported;
      return took;
    };
    await view(false);
    const alone = Math.max(await view(false), await view(false));
    expect(Math.min(await view(true), await view(true), await view(true))).toBeLessThan(alone * 3);
  });

  it("clones exactly what lies at the source", async () => {
    const photo = await draw(600, 400, wall);
    const cloned = { ...spot, mode: "clone" as const, feather: 0, source: [0.25, 0] as [number, number] };
    const after = await native.render(photo, recipe({ spots: [cloned] }), {}, "interactive");
    expect(Math.abs(after.data[(200 * 600 + 300) * 4]! - after.data[(200 * 600 + 450) * 4]!)).toBeLessThanOrEqual(1);
  });
});

describe("repairs through a lens", () => {
  // A strong wide-angle calibration, and the slider both ways.
  const strong = { id: "t", name: "Test lens", source: "Lensfun" as const, revision: "1", cameraCrop: 1, calibrationCrop: 1, aspect: 1.5, focal: 16,
    distortion: { model: "poly3" as const, terms: [-0.045, 0, 0] as [number, number, number] }, tca: null, vignette: null };
  const lenses: [string, Partial<Recipe>][] = [
    ["a strong profile", { lensProfile: strong }], ["the slider up", { lensDistortion: 60 }], ["the slider down", { lensDistortion: -60 }], ["both", { lensProfile: strong, lensDistortion: -30 }],
  ];
  const width = 1200, height = 800;
  // A dark speck and, away from it, a bright one, both far from the middle where a lens bends most.
  const specks = (x: number, y: number): Color => {
    if (Math.hypot(x - 1050, y - 660) < 7) return [20, 20, 20];
    if (Math.hypot(x - 860, y - 690) < 7) return [250, 250, 250];
    const v = 150 + grain(x, y);
    return [v, v, v];
  };
  const seen = (p: Picture, is: (v: number) => boolean, near = [0, 0, width, height]) => {
    let count = 0, sx = 0, sy = 0;
    for (let y = near[1]!; y < near[3]!; y++) for (let x = near[0]!; x < near[2]!; x++) {
      if (!is(p.data[(y * width + x) * 4 + 1]!)) continue;
      count++;
      sx += x + 0.5;
      sy += y + 0.5;
    }
    return { count, x: sx / count, y: sy / count };
  };
  const dark = (v: number) => v < 90, bright = (v: number) => v > 215;
  const spotAt = (x: number, y: number) => ({ id: "s", mode: "heal" as const, points: [[x / width, y / height]] as [number, number][], radius: 12 / width, feather: 20, opacity: 100, source: null });

  it.each(lenses)("repairs a mark where it is seen, with %s", async (_name, lens) => {
    const photo = await draw(width, height, specks);
    const before = await native.render(photo, recipe(lens), {}, "interactive"), mark = seen(before, dark), other = seen(before, bright);
    expect(Math.hypot(mark.x - 1050, mark.y - 660)).toBeGreaterThan(15); // the lens moves it by more than the brush is wide
    const spot = spotAt(mark.x, mark.y);
    const healed = await native.render(photo, recipe({ ...lens, spots: [spot] }), {}, "interactive");
    expect(seen(healed, dark).count).toBe(0);
    // The same after another lens setting, which asks for other places on the sensor.
    await native.render(photo, recipe({ spots: [spot] }), {}, "interactive");
    expect(seen(await native.render(photo, recipe({ ...lens, spots: [spot] }), { maxEdge: width }, "background"), dark).count).toBe(0);
    // The place the engine suggests is the one it would take by itself.
    const source = await native.healSource(photo, recipe(lens), spot, "interactive");
    const same = await native.render(photo, recipe({ ...lens, spots: [{ ...spot, source }] }), {}, "interactive");
    expect(Buffer.compare(Buffer.from(same.data), Buffer.from(healed.data))).toBe(0);
    // A clone brings what is seen at its source to where it is wanted, about as large (a strong lens stretches the two places differently).
    const offset: [number, number] = [(other.x - mark.x) / width, (other.y - mark.y) / height];
    const cloned = await native.render(photo, recipe({ ...lens, spots: [{ ...spot, mode: "clone", source: offset }] }), {}, "interactive");
    const copy = seen(cloned, bright, [Math.round(mark.x) - 20, Math.round(mark.y) - 20, Math.round(mark.x) + 20, Math.round(mark.y) + 20]);
    expect(Math.hypot(copy.x - mark.x, copy.y - mark.y)).toBeLessThan(1);
    expect(copy.count / other.count).toBeGreaterThan(0.7);
    expect(copy.count / other.count).toBeLessThan(1.4);
  });

  it("puts a mask where it was drawn, whatever the lens", async () => {
    const photo = await draw(width, height, specks);
    const masks = [{ id: "m", name: "Mask", enabled: true, invert: false, parts: [{ op: "add" as const, on: true, shape: { type: "radial" as const, center: [0.8, 0.8] as [number, number], radiusX: 0.05, radiusY: 0.05, angle: 0, feather: 0 } }], adjustments: neutralMaskAdjustments() }];
    const [plain, bent] = await Promise.all([{}, { lensProfile: strong, lensDistortion: 60 }].map((lens) => native.render(photo, recipe({ ...lens, masks }), { maskId: "m" }, "interactive")));
    expect(Buffer.compare(Buffer.from(plain!.data), Buffer.from(bent!.data))).toBe(0);
  });
});

describe("masks", () => {
  const strength = async (shapes: { op: "add" | "subtract"; shape: MaskShape }[], options: native.RenderOptions = {}, invert = false) => {
    const photo = await draw(400, 200, (x) => [x * 0.6375, x * 0.6375, x * 0.6375]);
    const masks = [{ id: "m", name: "Mask", enabled: true, invert, parts: shapes.map((part) => ({ ...part, on: true })), adjustments: { ...neutralMaskAdjustments(), exposure: 1 } }];
    return native.render(photo, recipe({ masks }), { maskId: "m", ...options }, "interactive");
  };
  const at = (p: Picture, x: number, y: number) => p.data[(y * p.width + x) * 4]!;
  const circle: MaskShape = { type: "radial", center: [0.5, 0.5], radiusX: 0.2, radiusY: 0.2, angle: 0, feather: 50 };

  it("draws a round, soft-edged shape on a wide photo", async () => {
    const p = await strength([{ op: "add", shape: circle }]);
    expect([at(p, 200, 100), at(p, 235, 100), at(p, 200, 65)]).toEqual([255, 255, 255]);
    expect(at(p, 260, 100)).toBeGreaterThan(80);
    expect(at(p, 260, 100)).toBeLessThan(180);
    expect(Math.abs(at(p, 260, 100) - at(p, 200, 160))).toBeLessThanOrEqual(1);
    expect(at(p, 285, 100)).toBe(0);
  });

  it("fades a linear shape from full to none", async () => {
    const p = await strength([{ op: "add", shape: { type: "linear", from: [0.25, 0.5], to: [0.75, 0.5] } }]);
    expect([at(p, 50, 100), at(p, 350, 100)]).toEqual([255, 0]);
    expect(Math.abs(at(p, 200, 20) - 127)).toBeLessThan(4);
  });

  it("subtracts, erases, inverts and selects by brightness", async () => {
    const line = (y: number, erase: boolean) => ({ points: [[0.1, y], [0.9, y]] as [number, number][], radius: 0.05, feather: 0, flow: 100, erase });
    const brush = await strength([{ op: "add", shape: { type: "brush", strokes: [line(0.5, false), { ...line(0.5, true), points: [[0.5, 0], [0.5, 1]] }] } }]);
    expect([at(brush, 100, 100), at(brush, 200, 100), at(brush, 100, 150)]).toEqual([255, 0, 0]);
    const less = await strength([{ op: "add", shape: circle }, { op: "subtract", shape: { type: "linear", from: [0.5, 0], to: [0.501, 0] } }], {}, true);
    expect([at(less, 180, 100), at(less, 220, 100), at(less, 20, 20)]).toEqual([255, 0, 255]);
    const middle = await strength([{ op: "add", shape: { type: "luminance", min: 0.4, max: 0.6, feather: 0 } }]);
    expect([at(middle, 200, 100), at(middle, 40, 100), at(middle, 380, 100)]).toEqual([255, 0, 0]);
  });

  it("gives a close-up the same values as the whole", async () => {
    const whole = await strength([{ op: "add", shape: circle }]);
    const part = await strength([{ op: "add", shape: circle }], { region: { x: 0.5, y: 0.25, width: 0.25, height: 0.5 } });
    for (const [x, y] of [[0, 0], [60, 50], [75, 20], [99, 99]] as const) expect(Math.abs(at(part, x, y) - at(whole, 200 + x, 50 + y))).toBeLessThanOrEqual(1);
  });
});

describe("measurements", () => {
  // A façade of windows, turned clockwise by `degrees`; `soft` widens its edges.
  const facade = (degrees: number, soft = 0.3) => (x: number, y: number): Color => {
    const a = (-degrees * Math.PI) / 180, dx = x - 600, dy = y - 400;
    const u = dx * Math.cos(a) - dy * Math.sin(a), v = dx * Math.sin(a) + dy * Math.cos(a);
    const wave = (t: number) => Math.abs((((t % 120) + 120) % 120) - 60) - 30;
    const s = 1 / (1 + Math.exp(-Math.min(wave(u), wave(v)) / soft));
    const l = 60 + 130 * s + grain(x, y) / 2;
    return [l, l, l];
  };

  it("reads the tilt of straight lines and says nothing without them", async () => {
    for (const degrees of [0, 3, -5]) {
      const { tilt } = await native.measure(await draw(1200, 800, facade(degrees)), "interactive");
      expect(tilt).not.toBeNull();
      expect(Math.abs(tilt! + degrees)).toBeLessThan(0.4);
    }
    const plain = await native.measure(await draw(600, 400, (x, y) => [100 + grain(x, y), 100, 100]), "interactive");
    expect(plain).toMatchObject({ tilt: null, faces: [] });
  });

  it("ranks sharp above soft, whatever the brightness, and recognises a near copy", async () => {
    const sharp = await native.measure(await draw(1600, 1000, facade(0)), "interactive");
    const soft = await native.measure(await draw(1600, 1000, facade(0, 4)), "interactive");
    const dim = await native.measure(await draw(1600, 1000, (x, y) => facade(0)(x, y).map((v) => v / 2) as unknown as Color), "interactive");
    expect(sharp.sharpness).toBeGreaterThan(60);
    expect(soft.sharpness).toBeLessThan(35);
    expect(Math.abs(dim.sharpness - sharp.sharpness)).toBeLessThan(15);
    const apart = (a: string, b: string) => [...(BigInt(`0x${a}`) ^ BigInt(`0x${b}`)).toString(2)].filter((bit) => bit === "1").length;
    expect(sharp.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(apart(sharp.fingerprint, soft.fingerprint)).toBeLessThan(10);
  });
});

describe("automatic light and colour", () => {
  const room = (level: number) => (x: number, y: number): Color => {
    const v = level * (0.25 + 0.75 * (x / 300)) + grain(x, y) / 4;
    return [v, v, v];
  };

  it("lifts a dark room, leaves a good one nearly alone and keeps a stage dark", async () => {
    const light = async (at: (x: number, y: number) => Color) => native.autoLight(await draw(300, 200, at), recipe({ exposure: -3 }), "interactive");
    const dark = await light(room(90)), good = await light(room(235));
    expect(dark.exposure).toBeGreaterThan(0.6);
    expect(Math.abs(good.exposure)).toBeLessThan(0.3);
    const stage = await light((x, y) => (Math.hypot(x - 150, y - 100) < 40 ? [240, 235, 230] : [14, 12, 16]));
    expect(stage.exposure).toBeLessThan(1);
    expect(stage.shadows).toBeLessThan(10);
  });

  it("does not burn out light, coloured parts", async () => {
    // A grey room with an orange wall just below the top of its red, bright in a tenth of the picture.
    for (const top of [236, 244, 250]) {
      const photo = await draw(1024, 680, (x, y) => (x > 900 ? [top - (y / 680) * 14, 150, 60] : x < 60 ? [30, 30, 30] : [130, 128, 126]).map((v) => v + grain(x, y) / 4) as unknown as Color);
      const auto = await native.autoLight(photo, recipe({}), "interactive");
      const before = await native.stats(photo, recipe({}), "interactive"), after = await native.stats(photo, recipe(auto), "interactive");
      expect(after.whiteShare - before.whiteShare).toBeLessThan(0.003);
      expect(after.median).toBeGreaterThan(before.median - 0.03);
    }
  });

  it("turns the chosen place grey, and a warm room neutral", async () => {
    const photo = await draw(300, 200, (x, y) => room(220)(x, y).map((v, i) => v * [1, 0.88, 0.7][i]!) as unknown as Color);
    for (const at of [[0.5, 0.5] as const, null]) {
      const balance = await native.whiteBalance(photo, recipe({}), at, "interactive");
      expect(balance.temperature).toBeLessThan(-10);
      const p = await native.render(photo, recipe(balance), {}, "interactive");
      const [r, b] = [mean(p, 140, 90, 160, 110, 0), mean(p, 140, 90, 160, 110, 2)];
      expect(Math.abs(r - b)).toBeLessThan(at ? 4 : 16);
    }
  });
});
