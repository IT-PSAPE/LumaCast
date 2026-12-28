/** Close enough to the limit to stop looking. */
const NEAR = 0.95;
/** Each try encodes the whole picture. */
const TRIES = 6;

/**
 * The picture in the best quality, `wanted` at most, that takes no more than `limit` bytes. Where even `least` takes
 * more, it is that one. Gives a little quality away where finding the very best would take many tries.
 */
export async function encodeWithin<T extends { length: number }>(limit: number, wanted: number, least: number, encode: (quality: number) => Promise<T>): Promise<T> {
  let over = { quality: wanted, bytes: await encode(wanted) };
  if (over.bytes.length <= limit || wanted <= least) return over.bytes;
  let fits = { quality: least, bytes: await encode(least) };
  for (let tries = 2; tries < TRIES && fits.bytes.length <= limit * NEAR && over.quality - fits.quality > 1; tries++) {
    // Size grows about evenly in its logarithm, and faster towards the top.
    const share = Math.log(limit / fits.bytes.length) / Math.log(over.bytes.length / fits.bytes.length);
    const guess = Math.ceil(fits.quality + share * (over.quality - fits.quality));
    const quality = Math.min(over.quality - 1, Math.max(fits.quality + 1, guess));
    const next = { quality, bytes: await encode(quality) };
    if (next.bytes.length <= limit) fits = next;
    else over = next;
  }
  return fits.bytes;
}
