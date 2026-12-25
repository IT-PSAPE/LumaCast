import sharp from "sharp";

// Colour profiles, read and written by hand: pictures in a wide space keep all
// their colours, and exports carry a profile without a second conversion.

export type ColorSource = { curves: [Float32Array, Float32Array, Float32Array]; matrix: number[] };
export type StoredRange = 256 | 65536;

const srgbLight = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const table = (size: StoredRange, light: (v: number) => number) => Float32Array.from({ length: size }, (_, i) => light(i / (size - 1)));
const multiply = (a: number[], b: number[]) =>
  Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k]! * b[k * 3 + (i % 3)]!, 0));

// To XYZ (D65), row by row.
const srgbMatrix = [0.4123908, 0.3575843, 0.1804808, 0.212639, 0.7151687, 0.0721923, 0.0193308, 0.1191948, 0.9505322];
const adobeMatrix = [0.576669, 0.1855582, 0.1882286, 0.297345, 0.6273636, 0.0752915, 0.0270314, 0.0706889, 0.9913375];
export const srgbSource = (size: StoredRange): ColorSource => {
  const curve = table(size, srgbLight);
  return { curves: [curve, curve, curve], matrix: srgbMatrix };
};
/** For camera files marked as Adobe RGB without carrying its profile. */
export const adobeSource = (size: StoredRange): ColorSource => {
  const curve = table(size, (v) => v ** 2.19921875);
  return { curves: [curve, curve, curve], matrix: adobeMatrix };
};

// Profiles are stored relative to D50.
const fromD50 = [0.9554734, -0.0230985, 0.0632593, -0.0283697, 1.0099954, 0.0210414, 0.012314, -0.0205077, 1.3303659];

function readCurve(icc: Buffer, at: number): ((v: number) => number) | null {
  const type = icc.toString("latin1", at, at + 4);
  if (type === "curv") {
    const count = icc.readUInt32BE(at + 8);
    if (count === 0) return (v) => v;
    if (count === 1) {
      const power = icc.readUInt16BE(at + 12) / 256;
      return (v) => v ** power;
    }
    const values = Array.from({ length: count }, (_, i) => icc.readUInt16BE(at + 12 + i * 2) / 65535);
    return (v) => {
      const x = v * (count - 1), i = Math.min(count - 2, Math.floor(x));
      return values[i]! + (values[i + 1]! - values[i]!) * (x - i);
    };
  }
  if (type !== "para") return null;
  const kind = icc.readUInt16BE(at + 8);
  const [g = 1, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length: [1, 3, 4, 5, 7][kind] ?? 0 }, (_, i) => icc.readInt32BE(at + 12 + i * 4) / 65536);
  switch (kind) {
    case 0: return (v) => v ** g;
    case 1: return (v) => (v >= -b / a ? (a * v + b) ** g : 0);
    case 2: return (v) => (v >= -b / a ? (a * v + b) ** g + c : c);
    case 3: return (v) => (v >= d ? (a * v + b) ** g : c * v);
    case 4: return (v) => (v >= d ? (a * v + b) ** g + e : c * v + f);
    default: return null;
  }
}

/** A profile made of three curves and a matrix, which covers sRGB, Display P3, Adobe RGB and ProPhoto. Null for any other kind. */
export function readProfile(icc: Buffer, size: StoredRange): ColorSource | null {
  try {
    if (icc.toString("latin1", 16, 20) !== "RGB " || icc.toString("latin1", 20, 24) !== "XYZ ") return null;
    const tags = new Map<string, number>();
    for (let i = 0; i < icc.readUInt32BE(128); i++) tags.set(icc.toString("latin1", 132 + i * 12, 136 + i * 12), icc.readUInt32BE(136 + i * 12));
    if (tags.has("A2B0")) return null;
    const columns = ["rXYZ", "gXYZ", "bXYZ"].map((tag) => [0, 1, 2].map((k) => icc.readInt32BE(tags.get(tag)! + 8 + k * 4) / 65536));
    const curves = ["rTRC", "gTRC", "bTRC"].map((tag) => readCurve(icc, tags.get(tag)!));
    if (curves.some((curve) => !curve)) return null;
    const matrix = multiply(fromD50, [0, 1, 2].flatMap((row) => columns.map((column) => column[row]!)));
    const tables = curves.map((curve) => table(size, curve!)) as ColorSource["curves"];
    // sRGB in one of its many spellings: use the exact numbers, so a file comes out as it went in.
    const srgb = srgbSource(size);
    const isSrgb = matrix.every((v, i) => Math.abs(v - srgbMatrix[i]!) < 0.002) && tables.every((t) => t.every((v, i) => Math.abs(v - srgb.curves[0][i]!) < 0.003));
    return isSrgb ? srgb : { curves: tables, matrix };
  } catch {
    return null;
  }
}

const profiles = new Map<string, Promise<Buffer>>();
/** The profile an export carries. */
export function outputProfile(space: "srgb" | "p3"): Promise<Buffer> {
  let profile = profiles.get(space);
  if (!profile) {
    profile = sharp({ create: { width: 1, height: 1, channels: 3, background: "black" } }).withIccProfile(space).png().toBuffer()
      .then((png) => sharp(png).metadata())
      .then((meta) => meta.icc!);
    profiles.set(space, profile);
  }
  return profile;
}

/** Finished pixels with their profile as a plain TIFF: the one way to hand sharp both without it converting them. */
export function asTiff(pixels: Uint8Array, width: number, height: number, icc: Buffer): Buffer {
  const entryCount = 11;
  const bitsAt = 8 + 2 + entryCount * 12 + 4, iccAt = bitsAt + 6, pixelsAt = iccAt + icc.length + (icc.length % 2);
  const short = 3, long = 4, bytes = 7;
  const entries = [
    [256, long, 1, width], [257, long, 1, height],
    [258, short, 3, bitsAt], // bits of each channel
    [259, short, 1, 1], // not compressed
    [262, short, 1, 2], // RGB
    [273, long, 1, pixelsAt], [277, short, 1, 3], [278, long, 1, height], [279, long, 1, pixels.byteLength], [284, short, 1, 1],
    [34675, bytes, icc.length, iccAt],
  ] as const;
  const head = Buffer.alloc(pixelsAt);
  head.write("II*\0", 0, "latin1");
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(entryCount, 8);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 10 + i * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(count, at + 4);
    head.writeUInt32LE(value, at + 8); // little endian, so a short value sits right as well
  });
  for (let c = 0; c < 3; c++) head.writeUInt16LE(8, bitsAt + c * 2);
  icc.copy(head, iccAt);
  return Buffer.concat([head, pixels]);
}
