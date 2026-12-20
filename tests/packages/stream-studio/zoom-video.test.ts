import { VideoFrameClock } from '../../../packages/stream-studio/src/output/video-frame-clock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZoomVideoConverter } from '../../../packages/stream-studio/src/features/streaming/zoom-video-converter';
import { convertZoomRgbToI420 } from '../../../packages/stream-studio/src/features/streaming/zoom-video-frame';

afterEach(() => { vi.unstubAllGlobals(); });

function referenceI420(source: Uint8Array, width: number, height: number, format: string, offset: number, stride: number) {
  const output = new Uint8Array(width * height * 1.5);
  const red = format.startsWith('R') ? 0 : 2;
  const blue = 2 - red;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let redSum = 0, greenSum = 0, blueSum = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const index = offset + (y + dy) * stride + (x + dx) * 4;
          const r = source[index + red]!, g = source[index + 1]!, b = source[index + blue]!;
          redSum += r; greenSum += g; blueSum += b;
          output[(y + dy) * width + x + dx] = Math.floor((r * 19595 + g * 38470 + b * 7471 + 32768) / 65536);
        }
      }
      const chroma = y / 2 * (width / 2) + x / 2;
      const u = 128 + Math.floor((-11059 * redSum - 21709 * greenSum + 32768 * blueSum + 131072) / 262144);
      const v = 128 + Math.floor((32768 * redSum - 27439 * greenSum - 5329 * blueSum + 131072) / 262144);
      output[width * height + chroma] = Math.max(0, Math.min(255, u));
      output[width * height * 1.25 + chroma] = Math.max(0, Math.min(255, v));
    }
  }
  return output;
}

describe('Zoom video conversion', () => {
  it('converts packed RGB and BGRA with padding into the same full-range I420 planes', () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255,
    ]);
    const paddedBgra = new Uint8Array(24);
    for (let pixel = 0; pixel < 4; pixel += 1) {
      const source = pixel * 4;
      const target = 2 + Math.floor(pixel / 2) * 10 + (pixel % 2) * 4;
      paddedBgra.set([rgba[source + 2]!, rgba[source + 1]!, rgba[source]!, 0], target);
    }
    const result = convertZoomRgbToI420(rgba, 2, 2, 'RGBA', [{ offset: 0, stride: 8 }]);
    expect([...result]).toEqual([76, 150, 29, 255, 128, 128]);
    expect([...convertZoomRgbToI420(paddedBgra, 2, 2, 'BGRA', [{ offset: 2, stride: 10 }])]).toEqual([...result]);
  });

  it('reuses a correctly sized destination and rejects invalid layouts and dimensions', () => {
    const pixels = new Uint8Array(16).fill(255);
    const destination = new ArrayBuffer(6);
    const result = convertZoomRgbToI420(pixels, 2, 2, 'RGBX', [{ offset: 0, stride: 8 }], destination);
    expect(result.buffer).toBe(destination);
    expect([...result]).toEqual([255, 255, 255, 255, 128, 128]);
    expect(() => convertZoomRgbToI420(pixels, 3, 2, 'RGBA', [{ offset: 0, stride: 8 }])).toThrow(/even dimensions/);
    expect(() => convertZoomRgbToI420(pixels, 2, 2, 'I420', [{ offset: 0, stride: 8 }])).toThrow(/RGBA/);
    expect(() => convertZoomRgbToI420(pixels, 2, 2, 'RGBA', [{ offset: 1, stride: 8 }])).toThrow(/layout/);
  });

  it('matches scalar conversion for all formats with padded and unaligned rows', () => {
    let random = 57;
    for (const format of ['RGBA', 'RGBX', 'BGRA', 'BGRX']) {
      for (const [width, height, offset, padding] of [[2, 2, 1, 3], [10, 6, 3, 1], [64, 10, 0, 4]]) {
        const stride = width! * 4 + padding!;
        const bytes = new Uint8Array(new ArrayBuffer(offset! + stride * height! + 2), 1);
        for (let i = 0; i < bytes.length; i += 1) {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          bytes[i] = random >>> 24;
        }
        const actual = convertZoomRgbToI420(bytes, width!, height!, format, [{ offset: offset!, stride }]);
        expect(actual).toEqual(referenceI420(bytes, width!, height!, format, offset!, stride));
      }
    }
  });

  it('falls back to local conversion when the worker cannot start', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('Unavailable'); } });
    const frame = {
      format: 'RGBA',
      allocationSize: () => 16,
      copyTo: async (bytes: Uint8Array) => {
        bytes.set([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
        return [{ offset: 0, stride: 8 }];
      },
    } as unknown as VideoFrame;
    const converter = new ZoomVideoConverter();
    const first = await converter.convert(frame, 2, 2);
    const second = await converter.convert(frame, 2, 2);
    expect(second).toBe(first);
    expect([...new Uint8Array(second)]).toEqual([76, 76, 76, 76, 85, 255]);
    converter.close();
    await expect(converter.convert(frame, 2, 2)).rejects.toThrow(/stopped/);
  });

  it('recovers the current frame after a worker failure and releases the clone', async () => {
    class FailedWorker {
      static instance: FailedWorker;
      onerror: ((event: { preventDefault: () => void }) => void) | null = null;
      onmessage: unknown = null;
      onmessageerror: unknown = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() { FailedWorker.instance = this; }
    }
    vi.stubGlobal('Worker', FailedWorker);
    const fallback = {
      format: 'RGBA', allocationSize: () => 16, close: vi.fn(),
      copyTo: async (bytes: Uint8Array) => {
        bytes.fill(255);
        return [{ offset: 0, stride: 8 }];
      },
    };
    const frame = { clone: () => fallback } as unknown as VideoFrame;
    const converter = new ZoomVideoConverter();
    const conversion = converter.convert(frame, 2, 2);
    await expect(converter.convert(frame, 2, 2)).rejects.toThrow(/already being converted/);
    FailedWorker.instance.onerror?.({ preventDefault: () => {} });
    expect([...new Uint8Array(await conversion)]).toEqual([255, 255, 255, 255, 128, 128]);
    expect(FailedWorker.instance.terminate).toHaveBeenCalledOnce();
    expect(fallback.close).toHaveBeenCalledOnce();
    converter.close();
  });
});

describe('Zoom video cadence', () => {
  it('paces 30 FPS on 60 and 120 Hz displays without accumulating drift', () => {
    for (const refreshRate of [60, 120, 59.94]) {
      const clock = new VideoFrameClock(30);
      let frames = 0;
      let missed = 0;
      for (let tick = 0; tick < Math.round(refreshRate * 10); tick += 1) {
        const result = clock.advance(tick * 1000 / refreshRate);
        if (result !== null) { frames += 1; missed += result; }
      }
      expect(frames).toBeGreaterThanOrEqual(299);
      expect(frames).toBeLessThanOrEqual(301);
      expect(missed).toBe(0);
    }
  });

  it('counts missed intervals under backpressure and never sends a catch-up burst', () => {
    const clock = new VideoFrameClock(30);
    expect(clock.advance(0)).toBe(0);
    expect(clock.advance(100)).toBe(2);
    expect(clock.advance(100)).toBeNull();
    expect(clock.advance(133.33)).toBe(0);
    expect(() => new VideoFrameClock(0)).toThrow(/positive frame rate/);
  });
});
