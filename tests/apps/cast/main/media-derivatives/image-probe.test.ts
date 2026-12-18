// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fitWithinBounds,
  probeImageMetadata,
  validateEncodedImageForNativeDecode,
} from '../../../../../apps/cast/main/media-derivatives/image-probe';

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('fitWithinBounds', () => {
  it('scales down preserving aspect ratio', () => {
    expect(fitWithinBounds(960, 540)).toEqual({ width: 480, height: 270 });
  });

  it('never upscales and clamps to at least 1px', () => {
    expect(fitWithinBounds(100, 50)).toEqual({ width: 100, height: 50 });
    expect(fitWithinBounds(0, 0)).toEqual({ width: 1, height: 1 });
  });
});

describe('validateEncodedImageForNativeDecode', () => {
  it('returns PNG dimensions', () => {
    expect(validateEncodedImageForNativeDecode(pngHeader(640, 360))).toEqual({ width: 640, height: 360 });
  });

  it('rejects unsupported bytes', () => {
    expect(() => validateEncodedImageForNativeDecode(new Uint8Array(32))).toThrow(
      'Embedded image must be a supported PNG, JPEG, GIF, or WebP image',
    );
  });

  it('rejects oversize encoded payloads and dimensions', () => {
    expect(() => validateEncodedImageForNativeDecode(pngHeader(10, 10), 8)).toThrow('Embedded image exceeds 8 bytes');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(9000, 10))).toThrow('Embedded image exceeds 8192x8192');
    expect(() => validateEncodedImageForNativeDecode(pngHeader(0, 10))).toThrow('invalid encoded dimensions');
  });
});

describe('probeImageMetadata', () => {
  const unknown = { width: null, height: null, duration: null, codec: null };

  function jpegWithApp1(blockSizes: number[], width: number, height: number): Buffer {
    const app1 = Buffer.concat(blockSizes.map((size) => {
      const block = Buffer.alloc(4 + size);
      block.set([0xff, 0xe1]);
      block.writeUInt16BE(size + 2, 2);
      return block;
    }));
    const sof = Buffer.alloc(19);
    sof.set([0xff, 0xc0, 0x00, 17, 8]);
    sof.writeUInt16BE(height, 5);
    sof.writeUInt16BE(width, 7);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof]);
  }

  function probe(bytes: Uint8Array): Promise<unknown> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-probe-'));
    const file = path.join(dir, 'image.bin');
    fs.writeFileSync(file, bytes);
    return probeImageMetadata(file).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
  }

  it('reads dimensions from files shorter than the probe window', async () => {
    await expect(probe(pngHeader(640, 360))).resolves.toEqual({ width: 640, height: 360, duration: null, codec: null });
  });

  it('reports unknown for empty, truncated and unrecognised files, and for zero dimensions', async () => {
    await expect(probe(new Uint8Array(0))).resolves.toEqual(unknown);
    await expect(probe(pngHeader(1, 1).subarray(0, 20))).resolves.toEqual(unknown);
    await expect(probe(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10]))).resolves.toEqual(unknown);
    await expect(probe(pngHeader(0, 0))).resolves.toEqual(unknown);
    await expect(probeImageMetadata('/nonexistent/image.png')).resolves.toEqual(unknown);
  });

  it('finds a JPEG start-of-frame after a moderate EXIF block but gives up past 64 KiB', async () => {
    await expect(probe(jpegWithApp1([40_000], 1920, 1080))).resolves.toEqual({ width: 1920, height: 1080, duration: null, codec: null });
    await expect(probe(jpegWithApp1([40_000, 40_000], 1920, 1080))).resolves.toEqual(unknown);
  });
});
