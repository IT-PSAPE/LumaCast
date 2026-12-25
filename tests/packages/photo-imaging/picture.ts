import { afterAll, beforeAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPhotoEngine } from "@lumacast/photo-imaging";

export const engine = createPhotoEngine();
let folder = "";
beforeAll(async () => { folder = await mkdtemp(path.join(tmpdir(), "flux-imaging-")); });
afterAll(async () => {
  await engine.close();
  await rm(folder, { recursive: true, force: true });
});
export const inFolder = (name: string) => path.join(folder, name);

export type Pixels = { width: number; height: number; data: Uint8Array };

/** A scene with smooth light, colour, edges and fine detail. */
export function scene(width = 900, height = 600): Pixels {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = x / width, v = y / height;
      const block = (Math.floor(u * 9) + Math.floor(v * 6)) % 3;
      const detail = 14 * Math.sin(x * 1.1) * Math.cos(y * 0.9);
      const light = 30 + 190 * u;
      data.set([light * (block === 0 ? 1 : 0.7) + detail, light * (block === 1 ? 1 : 0.75) + detail, light * (block === 2 ? 1 : 0.6) + detail], (y * width + x) * 3);
    }
  return { width, height, data };
}

const channelsOf = (p: Pixels) => p.data.length / (p.width * p.height);
/** Means of red, green and blue over a part (0..1) of the picture. */
export function mean(p: Pixels, x0 = 0, y0 = 0, x1 = 1, y1 = 1): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0], step = channelsOf(p);
  let count = 0;
  for (let y = Math.floor(y0 * p.height); y < y1 * p.height; y++)
    for (let x = Math.floor(x0 * p.width); x < x1 * p.width; x++, count++)
      for (const c of [0, 1, 2] as const) sum[c] += p.data[(y * p.width + x) * step + c]!;
  return [sum[0] / count, sum[1] / count, sum[2] / count];
}
export const brightness = (p: Pixels) => mean(p).reduce((a, b) => a + b) / 3;
/** How far colours are from grey, on average. */
export function colorfulness(p: Pixels) {
  const step = channelsOf(p);
  let sum = 0;
  for (let i = 0; i < p.data.length; i += step) sum += Math.max(p.data[i]!, p.data[i + 1]!, p.data[i + 2]!) - Math.min(p.data[i]!, p.data[i + 1]!, p.data[i + 2]!);
  return sum / (p.data.length / step);
}
/** Mean difference between neighbours: what sharpening adds and smoothing takes away. */
export function roughness(p: Pixels) {
  const step = channelsOf(p);
  let sum = 0;
  for (let i = step; i < p.data.length; i += step) sum += Math.abs(p.data[i + 1]! - p.data[i + 1 - step]!);
  return sum / (p.data.length / step);
}
/** The largest and the mean difference between two pictures of one size, whatever their alpha. */
export function difference(a: Pixels, b: Pixels) {
  const as = channelsOf(a), bs = channelsOf(b), count = a.width * a.height;
  let largest = 0, sum = 0;
  for (let i = 0; i < count; i++)
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.data[i * as + c]! - b.data[i * bs + c]!);
      largest = Math.max(largest, d);
      sum += d;
    }
  return { largest, mean: sum / count / 3 };
}
