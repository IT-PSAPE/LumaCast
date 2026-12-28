import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { LOOKS_THE_SAME, type ImageExport, type ImageFormat, type Rotation } from '@lumacast/media-model';
import { convertImage, draw, encoderQuality, imagePreview, inspectImage, measureImage, picturesUnderway } from '@lumacast/media-tools';

vi.setConfig({ testTimeout: 30_000 });

let folder: string;
let photo: string;
let count = 0;
const at = (name: string) => path.join(folder, name);
const settings = (changes: Partial<ImageExport> = {}): ImageExport => ({
  kind: 'image', format: 'png', target: { by: 'quality', quality: LOOKS_THE_SAME }, framing: {}, ...changes,
});
async function convert(source: string, changes: Partial<ImageExport> = {}) {
  const file = at(`out-${count++}.${changes.format ?? 'png'}`);
  const measure = await convertImage(source, file, settings(changes));
  return { file, measure, bytes: await readFile(file) };
}
async function pixels(file: string | Buffer) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { info, pixel: (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels).subarray(0, 3)] };
}
/** Smooth shapes, fine texture and hard edges, so a codec has something to lose. */
function scene(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 3);
  let seed = 7;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const grain = (seed >> 16) % 9 - 4;
    const wave = 60 * Math.sin(x / 37) * Math.cos(y / 23) + 18 * Math.sin((x + y) / 3) * (y > height / 2 ? 1 : 0);
    const edge = (x - width / 3) ** 2 + (y - height / 3) ** 2 < 6000 ? 70 : 0;
    data[i++] = 110 + wave + edge + grain; data[i++] = 120 + wave * 0.7 + grain; data[i++] = 130 - wave * 0.5 - edge + grain;
  }
  return data;
}
/** Mean structural likeness of the grey pictures over 8 by 8 blocks; 1 is the same. */
async function likeness(first: string, second: string): Promise<number> {
  const grey = (file: string) => sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
  const [a, b] = await Promise.all([grey(first), grey(second)]);
  const { width, height } = a.info;
  let total = 0;
  let blocks = 0;
  for (let top = 0; top + 8 <= height; top += 8) for (let left = 0; left + 8 <= width; left += 8) {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = top; y < top + 8; y++) for (let x = left; x < left + 8; x++) {
      const p = a.data[y * width + x]!, q = b.data[y * width + x]!;
      sa += p; sb += q; saa += p * p; sbb += q * q; sab += p * q;
    }
    const ma = sa / 64, mb = sb / 64;
    const va = saa / 64 - ma * ma, vb = sbb / 64 - mb * mb, cov = sab / 64 - ma * mb;
    total += ((2 * ma * mb + 6.5) * (2 * cov + 58.5)) / ((ma * ma + mb * mb + 6.5) * (va + vb + 58.5));
    blocks++;
  }
  return total / blocks;
}

/** Adds a colour profile to a PNG without touching its pixels. */
function withProfile(png: Buffer, profile: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from('iCCPp\0\0', 'latin1'), deflateSync(profile)]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length - 4);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([png.subarray(0, 33), size, body, check, png.subarray(33)]);
}
/** The same patches, each large enough to survive JPEG. */
async function wider(file: string): Promise<string> {
  const output = at(`wider-${count++}.png`);
  await sharp(file).resize(600, 40, { fit: 'fill', kernel: 'nearest' }).toColourspace('rgb16').png().toFile(output);
  return output;
}

const colours = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], white: [255, 255, 255] };
type Colour = keyof typeof colours;
/** Four coloured quarters: red, green / blue, white. */
function quarters(width = 60, height = 40) {
  const tile = (background: string, left: number, top: number) => ({
    input: { create: { width: width / 2, height: height / 2, channels: 3 as const, background } }, left, top,
  });
  return sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).composite([
    tile('#ff0000', 0, 0), tile('#00ff00', width / 2, 0), tile('#0000ff', 0, height / 2),
  ]);
}
async function corners(file: string): Promise<Colour[]> {
  const { info, pixel } = await pixels(file);
  const [right, bottom] = [info.width - 3, info.height - 3];
  return [pixel(2, 2), pixel(right, 2), pixel(2, bottom), pixel(right, bottom)]
    .map((value) => (Object.keys(colours) as Colour[]).find((name) => colours[name].every((part, index) => Math.abs(part - value[index]!) < 60))!);
}

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'pictures-'));
  photo = at('photo.png');
  await sharp(scene(480, 320), { raw: { width: 480, height: 320, channels: 3 } }).png().toFile(photo);
  await quarters().png().toFile(at('quarters.png'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe('framing', () => {
  const all: Record<string, Colour[]> = {
    '0': ['red', 'green', 'blue', 'white'], '90': ['blue', 'red', 'white', 'green'],
    '180': ['white', 'blue', 'green', 'red'], '270': ['green', 'white', 'red', 'blue'],
  };
  it.each([0, 90, 180, 270] as Rotation[])('crops, turns by %i, then mirrors', async (rotation) => {
    const [a, b, c, d] = all[rotation]!;
    const crop = { x: 10, y: 10, width: 40, height: 20 };
    const sideways = rotation % 180 !== 0;
    for (const longestSide of [undefined, 20]) {
      const plain = await convert(at('quarters.png'), { framing: { crop, rotation }, longestSide });
      expect(await corners(plain.file)).toEqual([a, b, c, d]);
      const [long, short] = longestSide ? [20, 10] : [40, 20];
      expect(plain.measure).toMatchObject(sideways ? { width: short, height: long } : { width: long, height: short });
      const info = await sharp(plain.file).metadata();
      expect([info.width, info.height]).toEqual([plain.measure.width, plain.measure.height]);
      const mirrored = await convert(at('quarters.png'), { framing: { crop, rotation, mirrored: true }, longestSide });
      expect(await corners(mirrored.file)).toEqual([b, a, d, c]);
    }
  });

  it.each([3, 5, 6, 8])('works on the upright picture for camera orientation %i', async (orientation) => {
    // Store the pixels the way the camera would, so upright is always red, green / blue, white.
    const stored = { 3: quarters().png(), 5: quarters().png(), 6: quarters().png(), 8: quarters().png() }[orientation]!;
    const undo = sharp(await stored.toBuffer());
    const turned = orientation === 3 ? undo.rotate(180) : orientation === 6 ? undo.rotate(270) : orientation === 8 ? undo.rotate(90)
      : sharp(await undo.flop().toBuffer()).rotate(270);
    const file = at(`camera-${orientation}.png`);
    await sharp(await turned.png().toBuffer()).withMetadata({ orientation }).png().toFile(file);
    expect(await inspectImage(file)).toMatchObject({ width: 60, height: 40 });
    const result = await convert(file, { framing: { crop: { x: 0, y: 0, width: 50, height: 40 }, rotation: 90, mirrored: true } });
    expect(await corners(result.file)).toEqual(['red', 'blue', 'green', 'white']);
    expect((await sharp(result.file).metadata()).orientation).toBeUndefined();
  });

  it('only enlarges when asked, within the limits', async () => {
    expect((await measureImage(photo, settings({ longestSide: 960 }))).width).toBe(480);
    expect((await measureImage(photo, settings({ longestSide: 960, enlarge: true })))).toMatchObject({ width: 960, height: 640 });
    await expect(measureImage(photo, settings({ longestSide: 13_000, enlarge: true }))).rejects.toMatchObject({ code: 'enlarged-too-far' });
    await expect(measureImage(photo, settings({ longestSide: 17_000, enlarge: true, framing: { crop: { x: 0, y: 0, width: 480, height: 10 } } })))
      .rejects.toMatchObject({ code: 'enlarged-too-far' });
  });

  it('exports very long pictures in every format that can hold them', async () => {
    const long = async (width: number) => {
      const file = at(`long-${width}.png`);
      await sharp({ create: { width, height: 8, channels: 3, background: '#336699' } }).png().toFile(file);
      return file;
    };
    const longest = { jpg: 65_500, webp: 16_383, avif: 16_384 };
    for (const format of ['jpg', 'webp', 'avif'] as const) {
      const { file, measure } = await convert(await long(longest[format]), { format });
      expect([measure.width, (await sharp(file).metadata()).width]).toEqual([longest[format], longest[format]]);
      const over = await long(longest[format] + 1);
      for (const rotation of [0, 90] as const) {
        await expect(measureImage(over, settings({ format, framing: { rotation } }))).rejects.toMatchObject({ code: 'result-too-large' });
      }
      expect((await measureImage(over, settings({ format, longestSide: 2000 }))).width).toBe(2000);
    }
    for (const format of ['png', 'tiff'] as const) {
      expect((await convert(await long(70_000), { format })).measure.width).toBe(70_000);
    }
  });

  it('draws a drawing at the asked size', async () => {
    await writeFile(at('drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="10" height="10" fill="#f00"/><rect x="10" width="10" height="10" fill="#00f"/></svg>');
    expect(await inspectImage(at('drawing.svg'))).toMatchObject({ width: 20, height: 10, detail: 'drawing' });
    const { pixel, info } = await pixels((await convert(at('drawing.svg'), { longestSide: 400, enlarge: true })).file);
    expect([info.width, info.height]).toEqual([400, 200]);
    expect([pixel(197, 100), pixel(202, 100)]).toEqual([[255, 0, 0], [0, 0, 255]]);
  });
});

describe('colour', () => {
  it('leaves pixels alone when nothing is changed', async () => {
    const result = await convert(photo, { light: 0, contrast: 0, saturation: 0 });
    expect(await sharp(result.file).raw().toBuffer()).toEqual(await sharp(photo).raw().toBuffer());
  });

  it('bends light, turns contrast and mixes saturation', async () => {
    const patches = Buffer.from([0, 0, 0, 64, 64, 64, 128, 128, 128, 192, 192, 192, 255, 255, 255, 200, 80, 60]);
    await sharp(patches, { raw: { width: 6, height: 1, channels: 3 } }).png().toFile(at('patches.png'));
    const look = async (changes: Partial<ImageExport>) => {
      const { pixel } = await pixels((await convert(at('patches.png'), changes)).file);
      return [0, 1, 2, 3, 4, 5].map((x) => pixel(x, 0));
    };
    const [lighter, darker, more, less, grey, vivid] = await Promise.all([
      look({ light: 50 }), look({ light: -50 }), look({ contrast: 50 }), look({ contrast: -50 }), look({ saturation: -100 }), look({ saturation: 100, light: 60 }),
    ]);
    for (const list of [lighter, darker, vivid]) { expect(list[0]).toEqual([0, 0, 0]); expect(list[4]).toEqual([255, 255, 255]); }
    expect(lighter[2]![0]).toBeGreaterThan(145);
    expect(darker[2]![0]).toBeLessThan(110);
    expect(more[1]![0]).toBeLessThan(50); expect(more[3]![0]).toBeGreaterThan(205); expect(Math.abs(more[2]![0]! - 128)).toBeLessThan(3);
    expect(less[1]![0]).toBeGreaterThan(75); expect(less[3]![0]).toBeLessThan(180);
    expect(new Set(grey[5]).size).toBe(1);
    expect(vivid[5]![0]! - vivid[5]![2]!).toBeGreaterThan(180);
  });

  it('converts and keeps colour profiles', async () => {
    // Pure Display P3 red is outside sRGB.
    const wide = at('wide.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ff0000' } }).withIccProfile('p3').png().toFile(wide);
    const source = await pixels(await sharp(wide).keepIccProfile().png().toBuffer());
    const kept = await convert(wide, { profile: 'keep' });
    expect((await sharp(kept.file).metadata()).icc).toEqual((await sharp(wide).metadata()).icc);
    expect((await pixels(await sharp(kept.file).keepIccProfile().png().toBuffer())).pixel(1, 1)).toEqual(source.pixel(1, 1));
    const standard = await convert(wide, { profile: 'srgb' });
    expect((await sharp(standard.file).metadata()).hasProfile).toBe(false);
    expect((await pixels(standard.file)).pixel(1, 1)[0]).toBeGreaterThan(250);
    const p3 = await convert(at('quarters.png'), { profile: 'p3' });
    expect((await sharp(p3.file).metadata()).hasProfile).toBe(true);
  });

  it.each(['srgb', 'p3', 'keep'] as const)('keeps sixteen-bit colour true with profile %s', async (profile) => {
    const deep = at('deep.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#c86432' } }).toColourspace('rgb16').png().toFile(deep);
    expect((await sharp(deep).metadata()).depth).toBe('ushort');
    for (const format of ['png', 'tiff', 'jpg'] as ImageFormat[]) {
      const result = await convert(deep, { format, profile });
      const shown = (await pixels(await sharp(result.file).png().toBuffer())).pixel(8, 8);
      [200, 100, 50].forEach((value, index) => expect(Math.abs(shown[index]! - value)).toBeLessThanOrEqual(4));
    }
  });

  it.each([{ light: 50 }, { light: -50 }, { contrast: 50 }, { contrast: -50 }, { saturation: 60 }, { saturation: -60 }, { saturation: -100 }, { light: 30, contrast: 40, saturation: 30 }])(
    'changes sixteen-bit colour just like eight-bit colour: %j', async (look) => {
      const patches = Buffer.from([128, 128, 128, 200, 80, 60, 60, 150, 90, 70, 90, 190, 30, 30, 30, 230, 210, 180]);
      const shallow = sharp(patches, { raw: { width: 6, height: 1, channels: 3 } });
      const plain = at(`plain-${count++}.png`);
      const deep = at(`deep-${count++}.png`);
      const tagged = at(`tagged-${count++}.png`);
      await shallow.clone().png().toFile(plain);
      await shallow.clone().toColourspace('rgb16').png().toFile(deep);
      // Sixteen-bit pixels that really are sRGB, with the profile to say so.
      const profile = (await sharp(await shallow.clone().withIccProfile('srgb').png().toBuffer()).metadata()).icc!;
      await writeFile(tagged, withProfile(await readFile(deep), profile));
      const shown = async (file: string, changes: Partial<ImageExport>) => {
        const { bytes } = await convert(file, changes);
        // Read at eight bits: sharp itself shows sixteen-bit files in Display P3 numbers.
        const { pixel } = await pixels(await sharp(bytes).pipelineColourspace('srgb').png().toBuffer());
        return [0, 1, 2, 3, 4, 5].map((x) => pixel(x, 0));
      };
      const wanted = await shown(plain, look);
      for (const file of [deep, tagged]) for (const profile of ['srgb', 'p3', 'keep'] as const) for (const format of ['png', 'tiff'] as const) {
        const result = await shown(file, { ...look, profile, format });
        result.forEach((colour, patch) => colour.forEach((value, part) => {
          expect(Math.abs(value - wanted[patch]![part]!), `${path.basename(file)} ${profile} ${format}: ${colour.join()} is not ${wanted[patch]!.join()}`).toBeLessThanOrEqual(6);
        }));
      }
      const preview = await pixels((await imagePreview(await wider(deep), 600, look)).data);
      [0, 1, 2, 3, 4, 5].forEach((patch) => preview.pixel(patch * 100 + 50, 20).forEach((value, part) => {
        expect(Math.abs(value - wanted[patch]![part]!)).toBeLessThanOrEqual(6);
      }));
    });

  it('fills clear areas for JPEG only', async () => {
    const clear = at('clear.png');
    await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(clear);
    expect((await inspectImage(clear)).hasAlpha).toBe(true);
    expect((await pixels((await convert(clear, { format: 'jpg' })).file)).pixel(5, 5)).toEqual([255, 255, 255]);
    expect((await pixels((await convert(clear, { format: 'jpg', background: 'black' })).file)).pixel(5, 5)).toEqual([0, 0, 0]);
    for (const format of ['webp', 'avif', 'png', 'tiff'] as const) {
      expect((await sharp((await convert(clear, { format })).file).metadata()).hasAlpha).toBe(true);
    }
  });
});

describe('details', () => {
  const secrets = {
    camera: ['Acme (UK)', 'Model 5 (2nd generation)', '2026:01:02 03:04:05'], place: ['GPSMARK'], copyright: ['Zoe Studio (all rights)'],
  };
  let camera: string;
  beforeAll(async () => {
    camera = at('camera.jpg');
    await sharp(photo).resize(200).withExif({
      IFD0: { Make: 'Acme (UK) (x)', Model: 'Model 5 (2nd generation) (x)', Copyright: 'Zoe Studio (all rights) (x)', ImageDescription: 'GPSMARK in words' },
      IFD2: { ExposureTime: '1/125', FNumber: '28/10', ISOSpeedRatings: '200', DateTimeOriginal: '2026:01:02 03:04:05', ExposureBiasValue: '-1/3', UserComment: 'GPSMARK' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '26/1 12/1 1500/100', GPSLongitudeRef: 'E', GPSLongitude: '28/1 3/1 0/1', GPSAltitude: '1753/1' },
    }).withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><exif:GPSLatitude>26,12.25S</exif:GPSLatitude>GPSMARK</x:xmpmeta>').jpeg().toFile(camera);
  });
  /** The place as stored in EXIF (three fractions) or XMP. */
  const hasPlace = (bytes: Buffer) => {
    const little = Buffer.from(new Uint32Array([26, 1, 12, 1]).buffer);
    const big = Buffer.from(little).swap32();
    return bytes.includes(little) || bytes.includes(big) || bytes.includes('26,12.25') || bytes.includes('GPSMARK') || bytes.includes('GPSL');
  };

  it.each(['jpg', 'png', 'webp', 'avif', 'tiff'] as const)('writes only the chosen details to %s', async (format) => {
    expect(hasPlace(await readFile(camera))).toBe(true);
    const none = await convert(camera, { format });
    expect(await sharp(none.file).metadata().then(({ exif, xmp, iptc }) => [exif, xmp, iptc])).toEqual([undefined, undefined, undefined]);
    expect(hasPlace(none.bytes)).toBe(false);

    const [shot, place, owner] = await Promise.all([
      convert(camera, { format, keepCamera: true }), convert(camera, { format, keepPlace: true }), convert(camera, { format, keepCopyright: true }),
    ]);
    expect(shot.bytes.includes('Acme (UK)')).toBe(true);
    expect(shot.bytes.includes('Model 5 (2nd generation)')).toBe(true);
    expect(hasPlace(shot.bytes)).toBe(false);
    expect(shot.bytes.includes('Zoe')).toBe(false);
    expect(hasPlace(place.bytes)).toBe(true);
    expect(place.bytes.includes('GPSMARK')).toBe(false);
    expect(place.bytes.includes('Acme')).toBe(false);
    expect(owner.bytes.includes(secrets.copyright[0]!)).toBe(true);
    expect(owner.bytes.includes('Acme')).toBe(false);
    expect(hasPlace(owner.bytes)).toBe(false);
  });

  it('keeps details through a second pass and reads big-endian and damaged blocks', async () => {
    const once = await convert(camera, { format: 'jpg', keepCamera: true, keepPlace: true, keepCopyright: true });
    const twice = await convert(once.file, { format: 'webp', keepCamera: true, keepPlace: true, keepCopyright: true });
    for (const text of [...secrets.camera, ...secrets.copyright]) expect(twice.bytes.includes(text)).toBe(true);
    expect(hasPlace(twice.bytes)).toBe(true);

    const { readDetails } = await import('../../../packages/media-tools/src/picture-details');
    const big = Buffer.from('4d4d002a00000008' + '0001' + '010f' + '0002' + '00000005' + '0000001a' + '00000000' + '41636d6500', 'hex');
    expect(readDetails(big)).toEqual({ IFD0: { Make: 'Acme' } });
    expect(readDetails(big.subarray(0, 27))).toEqual({});
    expect(readDetails(Buffer.from('Exif\0\0II'))).toEqual({});
  });
});

describe('size and quality', () => {
  it.each(['jpg', 'webp', 'avif'] as const)('looks the same and is much smaller as %s', async (format) => {
    const same = await convert(photo, { format });
    expect(await likeness(photo, same.file)).toBeGreaterThan(0.93);
    expect(same.measure.bytes).toBeLessThan((await stat(photo)).size / 4);
    const qualities = [1, 25, 50, LOOKS_THE_SAME, 90, 100].map((quality) => encoderQuality(format, quality));
    expect(qualities).toEqual([...new Set(qualities)].sort((a, b) => a - b));
  });

  it.each(['jpg', 'png', 'webp', 'avif', 'tiff'] as const)('measures exactly what it writes as %s', async (format) => {
    const changes = { format, longestSide: 300, light: 10, framing: { rotation: 90 as const } };
    const measure = await measureImage(photo, settings(changes));
    const { bytes } = await convert(photo, changes);
    expect(bytes.length).toBe(measure.bytes);
  });

  it.each(['jpg', 'webp', 'avif'] as const)('finds the best quality within a size as %s', async (format) => {
    const small = format === 'avif' ? 6_000 : 12_000;
    for (const bytes of [small, small * 2]) {
      const { measure } = await convert(photo, { format, target: { by: 'size', bytes } });
      expect(measure.bytes).toBeLessThanOrEqual(bytes);
      expect(measure.bytes).toBeGreaterThan(bytes * 0.9);
    }
    const plenty = await measureImage(photo, settings({ format, target: { by: 'size', bytes: 50_000_000 } }));
    expect(plenty.reachable).toBe(true);
  });

  it('says how small it can get and writes nothing', async () => {
    for (const format of ['jpg', 'png'] as const) {
      const target = { by: 'size', bytes: 900 } as const;
      const measure = await measureImage(photo, settings({ format, target }));
      expect(measure.reachable).toBe(false);
      const file = at(`never.${format}`);
      await expect(convertImage(photo, file, settings({ format, target }))).rejects.toMatchObject({ code: 'size-unreachable', smallestBytes: measure.bytes });
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
});

describe('stopping', () => {
  let large: string;
  beforeAll(async () => {
    large = at('large.jpg');
    await sharp(photo).resize(1800, 1200, { fit: 'fill' }).jpeg({ quality: 90 }).toFile(large);
  });

  it.each(['quality', 'size'] as const)('returns at once, finishes out of sight and writes nothing (by %s)', async (by) => {
    const target = by === 'size' ? { by, bytes: 40_000 } : { by, quality: 75 };
    const file = at(`stopped-${by}.avif`);
    const encoding = vi.spyOn(sharp.prototype, 'toBuffer');
    for (const work of [
      (signal: AbortSignal) => convertImage(large, file, settings({ format: 'avif', target }), signal),
      (signal: AbortSignal) => measureImage(large, settings({ format: 'avif', target }), signal),
    ]) {
      encoding.mockClear();
      const controller = new AbortController();
      const running = work(controller.signal);
      running.catch(() => undefined);
      await vi.waitFor(() => expect(encoding).toHaveBeenCalled(), { timeout: 10_000 });
      const before = performance.now();
      controller.abort();
      await expect(running).rejects.toMatchObject({ name: 'AbortError' });
      expect(performance.now() - before).toBeLessThan(500);
      await encoding.mock.results[0]!.value;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(encoding).toHaveBeenCalledTimes(1);
    }
    encoding.mockRestore();
    expect((await readdir(folder)).filter((name) => name.startsWith('stopped'))).toEqual([]);
  });

  it('does not pile up encodes that were stopped', async () => {
    let running = 0;
    let most = 0;
    const { toBuffer } = sharp.prototype as { toBuffer: (...args: unknown[]) => Promise<unknown> };
    const encoding = vi.spyOn(sharp.prototype, 'toBuffer').mockImplementation(function counted(this: unknown, ...args: unknown[]) {
      most = Math.max(most, ++running);
      return toBuffer.apply(this, args).finally(() => { running -= 1; }) as never;
    });
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    for (const controller of controllers) {
      const work = measureImage(large, settings({ format: 'avif' }), controller.signal);
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      controller.abort();
      await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    }
    expect((await measureImage(photo, settings({ format: 'jpg' }))).bytes).toBeGreaterThan(0);
    await Promise.all(encoding.mock.results.map((result) => result.value));
    encoding.mockRestore();
    expect(most).toBeLessThanOrEqual(2);
  });
});

describe('drawings', () => {
  it('gives up on one that never ends, and on those behind it, while photos go on', async () => {
    let end!: () => void;
    const endless = draw(() => new Promise<void>((resolve) => { end = resolve; }), undefined, 40);
    const behind = vi.fn(async () => 'drawn');
    const waiting = draw(behind);
    const stopped = new AbortController();
    const left = draw(behind, stopped.signal);
    stopped.abort(new Error('stopped'));
    await expect(left).rejects.toThrow('stopped');
    await expect(endless).rejects.toMatchObject({ code: 'took-too-long' });
    await expect(waiting).rejects.toMatchObject({ code: 'took-too-long' });
    expect(picturesUnderway()).toBe(1);
    const photo = path.join(await mkdtemp(path.join(os.tmpdir(), 'drawing-')), 'photo.png');
    await sharp({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).png().toFile(photo);
    expect((await imagePreview(photo, 10)).type).toBe('image/jpeg');
    await rm(path.dirname(photo), { recursive: true });
    // Once it has ended after all, drawings work again and nothing given up on is made.
    end();
    await vi.waitFor(async () => expect(await draw(async () => 'next')).toBe('next'));
    expect(behind).not.toHaveBeenCalled();
    expect(picturesUnderway()).toBe(0);
  });

  it('counts the time of each drawing, not its wait behind others', async () => {
    const slow = (name: number) => draw(() => new Promise<number>((resolve) => setTimeout(() => resolve(name), 40)), undefined, 100);
    expect(await Promise.all([1, 2, 3, 4, 5].map(slow))).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('files', () => {
  it('explains what is wrong', async () => {
    await writeFile(at('broken.jpg'), 'not a picture');
    await expect(inspectImage(at('broken.jpg'))).rejects.toMatchObject({ code: 'damaged' });
    await expect(inspectImage(at('gone.jpg'))).rejects.toMatchObject({ code: 'ENOENT' });
    const cut = at('cut.jpg');
    await writeFile(cut, (await sharp(photo).jpeg().toBuffer()).subarray(0, 9000));
    await expect(measureImage(cut, settings())).rejects.toMatchObject({ code: 'damaged' });
    await writeFile(at('huge.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="12000" height="12000"/>');
    await expect(imagePreview(at('huge.svg'))).rejects.toMatchObject({ code: 'too-large' });
    await expect(measureImage(photo, settings(), AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('notices a file that changed in place', async () => {
    const file = at('edited.png');
    await sharp({ create: { width: 30, height: 20, channels: 3, background: '#f00' } }).png().toFile(file);
    await imagePreview(file);
    await writeFile(file, await sharp({ create: { width: 30, height: 20, channels: 3, background: '#00f' } }).png().toBuffer());
    expect((await pixels((await convert(file)).file)).pixel(3, 3)).toEqual([0, 0, 255]);
  });

  it('uses the first frame and says so', async () => {
    const frame = (background: string) => sharp({ create: { width: 20, height: 20, channels: 3, background } }).png().toBuffer();
    const file = at('moving.gif');
    await sharp([await frame('#ff0000'), await frame('#0000ff')], { join: { animated: true } }).gif().toFile(file);
    expect(await inspectImage(file)).toMatchObject({ width: 20, height: 20, detail: 'first-frame' });
    const { pixel, info } = await pixels((await convert(file)).file);
    expect([info.height, pixel(5, 5)]).toEqual([20, [255, 0, 0]]);
  });

  it('previews no larger than asked', async () => {
    const preview = await imagePreview(photo, 100, { saturation: -100 });
    expect(preview.type).toBe('image/jpeg');
    expect((await sharp(preview.data).metadata()).width).toBe(100);
  });
});
