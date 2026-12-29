import { expect, it } from "vitest";
import { encodeWithin } from "../../../packages/photo-imaging/src/encode-within";

/** Grows like a JPEG: faster towards the top. */
const bytesAt = (quality: number) => Math.round(1000 * Math.exp((quality - 80) / 18 + Math.max(0, quality - 95) / 5));
async function within(limit: number, wanted: number) {
  const tried: number[] = [];
  const picked = await encodeWithin(limit, wanted, 80, async (quality) => {
    tried.push(quality);
    return { length: bytesAt(quality), quality };
  });
  return { ...picked, tried };
}

it("encodes once when the wanted quality fits, or is the least already", async () => {
  expect(await within(bytesAt(100), 100)).toMatchObject({ quality: 100, tried: [100] });
  expect(await within(1, 80)).toMatchObject({ quality: 80, tried: [80] });
  expect(await within(1, 60)).toMatchObject({ quality: 60, tried: [60] });
});

it("stops at the least quality when nothing fits", async () => {
  expect(await within(500, 100)).toMatchObject({ quality: 80, tried: [100, 80] });
});

it("comes close to every limit in few tries, and never goes over", async () => {
  for (const wanted of [81, 82, 90, 95, 100])
    for (let best = 80; best < wanted; best++)
      for (const limit of [bytesAt(best), bytesAt(best + 1) - 1]) {
        const { quality, length, tried } = await within(limit, wanted);
        expect(length).toBeLessThanOrEqual(limit);
        expect(best - quality, `${best} of ${wanted}`).toBeLessThanOrEqual(1);
        expect(tried.length).toBeLessThanOrEqual(6);
        expect(new Set(tried).size).toBe(tried.length);
      }
});
