import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fitWithinBounds, probeImageMetadata, validateEncodedImageForNativeDecode,
} from '../../../apps/cast/main/media-derivatives/image-probe';
import {
  MAX_FALLBACK_IMAGE_HEIGHT, MAX_FALLBACK_IMAGE_PIXELS, MAX_FALLBACK_IMAGE_WIDTH,
} from '../../../apps/cast/main/media-derivatives/constants';

function pngHeader(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpegHeader(width: number, height: number) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc2, 0, 8, 8, height >> 8, height & 255, width >> 8, width & 255, 0]);
}

function webpHeader(kind: 'VP8X' | 'VP8 ' | 'VP8L', width: number, height: number) {
  const bytes = Buffer.alloc(30);
  bytes.write('RIFF', 0);
  bytes.write('WEBP', 8);
  bytes.write(kind, 12);
  if (kind === 'VP8X') {
    bytes.writeUIntLE(width - 1, 24, 3);
    bytes.writeUIntLE(height - 1, 27, 3);
  } else if (kind === 'VP8 ') {
    bytes.writeUInt16LE(width | 0x8000, 26);
    bytes.writeUInt16LE(height | 0x4000, 28);
  } else {
    bytes.writeUInt32LE(((height - 1) << 14) | (width - 1), 21);
  }
  return bytes;
}

describe('encoded image inspection', () => {
  it('reads dimensions from the supported image headers', () => {
    const headers = [
      pngHeader(321, 123),
      jpegHeader(321, 123),
      Buffer.from([...'GIF87a'].map((char) => char.charCodeAt(0)).concat([65, 1, 123, 0])),
      Buffer.from([...'GIF89a'].map((char) => char.charCodeAt(0)).concat([65, 1, 123, 0])),
      webpHeader('VP8X', 321, 123),
      webpHeader('VP8 ', 321, 123),
      webpHeader('VP8L', 321, 123),
    ];
    for (const bytes of headers) expect(validateEncodedImageForNativeDecode(bytes)).toEqual({ width: 321, height: 123 });
  });

  it('rejects truncated, unsupported, zero, oversized and excessive-pixel images before decoding', () => {
    const malformed = [
      Buffer.alloc(0), Buffer.from('not an image'),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1]),
      Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 8, 8]),
      Buffer.from([0xff, 0xd8, 0x01, 0xc0, 0, 8]),
      webpHeader('VP8X', 1, 1).subarray(0, 20),
    ];
    for (const bytes of malformed) expect(() => validateEncodedImageForNativeDecode(bytes)).toThrow('supported');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(0, 1))).toThrow('invalid encoded dimensions');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(1, 1), 23)).toThrow('exceeds 23 bytes');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(MAX_FALLBACK_IMAGE_WIDTH + 1, 1))).toThrow('exceeds 8192x8192');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(1, MAX_FALLBACK_IMAGE_HEIGHT + 1))).toThrow('exceeds 8192x8192');
    expect(validateEncodedImageForNativeDecode(pngHeader(4096, MAX_FALLBACK_IMAGE_PIXELS / 4096))).toEqual({ width: 4096, height: 4096 });
    expect(() => validateEncodedImageForNativeDecode(pngHeader(4097, 4096))).toThrow('pixels');
  });

  it('fits images without enlarging them and keeps dimensions positive', () => {
    expect(fitWithinBounds(1920, 1080)).toEqual({ width: 480, height: 270 });
    expect(fitWithinBounds(400, 1000)).toEqual({ width: 108, height: 270 });
    expect(fitWithinBounds(32, 16)).toEqual({ width: 32, height: 16 });
    expect(fitWithinBounds(0, -10, 2, 2)).toEqual({ width: 1, height: 1 });
  });
});

let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cast-probe-')); });
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

it('probes actual files and returns unknown metadata for unreadable or unsupported files', async () => {
  const file = path.join(directory, 'image');
  await fs.writeFile(file, pngHeader(640, 480));
  expect(await probeImageMetadata(file)).toEqual({ width: 640, height: 480, duration: null, codec: null });
  await fs.writeFile(file, pngHeader(0, 0));
  const unknown = { width: null, height: null, duration: null, codec: null };
  expect(await probeImageMetadata(file)).toEqual(unknown);
  await fs.writeFile(file, 'unknown');
  expect(await probeImageMetadata(file)).toEqual(unknown);
  expect(await probeImageMetadata(path.join(directory, 'missing'))).toEqual(unknown);
});
