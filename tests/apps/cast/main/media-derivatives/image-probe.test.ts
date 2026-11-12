// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  fitWithinBounds,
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
