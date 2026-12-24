import { describe, expect, it } from 'vitest';
import {
  centredCrop, clampCrop, cropRatios, isWholeCrop, maxLongestSide, moveCrop, outputSize, resizeCrop, rotateCrop,
  sameShapeFor, type CropHandle,
} from '@lumacast/media-model';

const source = { width: 1920, height: 1080 };
const handles: CropHandle[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

describe('framing', () => {
  it('gives the size after cropping and turning', () => {
    expect(outputSize(source)).toEqual(source);
    expect(outputSize(source, { rotation: 90 })).toEqual({ width: 1080, height: 1920 });
    expect(outputSize(source, { crop: { x: 0, y: 0, width: 300, height: 200 }, rotation: 270 })).toEqual({ width: 200, height: 300 });
  });

  it('keeps a crop whole and inside the picture', () => {
    expect(clampCrop({ x: -5.2, y: 1070, width: 3000, height: 20.4 }, source, 16)).toEqual({ x: 0, y: 1060, width: 1920, height: 20 });
    expect(clampCrop({ x: 5, y: 5, width: 2, height: 2 }, { width: 10, height: 40 }, 16)).toEqual({ x: 0, y: 5, width: 10, height: 16 });
    expect(moveCrop({ x: 100, y: 100, width: 200, height: 200 }, 5000, -5000, source)).toEqual({ x: 1720, y: 0, width: 200, height: 200 });
  });

  it('centres the largest crop of each shape', () => {
    expect(centredCrop(source, null)).toEqual({ x: 0, y: 0, ...source });
    expect(centredCrop(source, 1)).toEqual({ x: 420, y: 0, width: 1080, height: 1080 });
    expect(centredCrop(source, 9 / 16)).toEqual({ x: 656, y: 0, width: 608, height: 1080 });
    expect(centredCrop({ width: 1080, height: 1920 }, 16 / 9)).toEqual({ x: 0, y: 656, width: 1080, height: 608 });
    expect(cropRatios[0]).toMatchObject({ id: 'original', ratio: null });
    expect(sameShapeFor(source, 16 / 9)).toBeUndefined();
    expect(sameShapeFor(source, 1)).toEqual(centredCrop(source, 1));
    expect(isWholeCrop(undefined, source)).toBe(true);
    expect(isWholeCrop(centredCrop(source, 1), source)).toBe(false);
  });

  it('turns a crop with its picture', () => {
    const crop = { x: 10, y: 20, width: 300, height: 100 };
    expect(rotateCrop(crop, source, 90)).toEqual({ x: 960, y: 10, width: 100, height: 300 });
    expect(rotateCrop(crop, source, 180)).toEqual({ x: 1610, y: 960, width: 300, height: 100 });
    expect(rotateCrop(crop, source, 270)).toEqual({ x: 20, y: 1610, width: 100, height: 300 });
    const turned = { width: source.height, height: source.width };
    expect(rotateCrop(rotateCrop(crop, source, 90), turned, 270)).toEqual(crop);
  });

  it('moves only the dragged sides when no shape is set', () => {
    const crop = { x: 100, y: 100, width: 400, height: 300 };
    expect(resizeCrop(crop, 'e', 50, 999, source)).toEqual({ ...crop, width: 450 });
    expect(resizeCrop(crop, 'nw', 50, -20, source)).toEqual({ x: 150, y: 80, width: 350, height: 320 });
    expect(resizeCrop(crop, 'w', 5000, 0, source)).toEqual({ x: 484, y: 100, width: 16, height: 300 });
    expect(resizeCrop(crop, 'n', 0, -5000, source)).toEqual({ x: 100, y: 0, width: 400, height: 400 });
  });

  it('keeps the shape from a side and centres on the other axis', () => {
    const crop = { x: 400, y: 300, width: 400, height: 400 };
    expect(resizeCrop(crop, 'e', 100, 0, source, 1)).toEqual({ x: 400, y: 250, width: 500, height: 500 });
    expect(resizeCrop(crop, 's', 0, 5000, source, 1)).toEqual({ x: 210, y: 300, width: 780, height: 780 });
  });

  it('holds the rules for every handle, shape and drag', () => {
    const crop = { x: 700, y: 400, width: 320, height: 180 };
    for (const handle of handles) {
      for (const ratio of [undefined, 1, 16 / 9, 4 / 5, 9 / 16]) {
        for (const dx of [-3000, -333, -7, 0, 41, 3000]) {
          for (const dy of [-3000, -91, 0, 13, 3000]) {
            const start = ratio ? { ...crop, height: Math.round(320 / ratio) } : crop;
            const result = resizeCrop(clampCrop(start, source), handle, dx, dy, source, ratio);
            expect(Object.values(result).every(Number.isInteger)).toBe(true);
            expect(Math.min(result.width, result.height)).toBeGreaterThanOrEqual(16);
            expect(Math.min(result.x, result.y)).toBeGreaterThanOrEqual(0);
            expect(result.x + result.width).toBeLessThanOrEqual(source.width);
            expect(result.y + result.height).toBeLessThanOrEqual(source.height);
            if (ratio) expect(Math.abs(result.width - result.height * ratio)).toBeLessThanOrEqual(Math.max(1, ratio));
            if (handle.includes('e')) expect(result.x).toBe(crop.x);
            if (handle.includes('w')) expect(result.x + result.width).toBe(crop.x + crop.width);
          }
        }
      }
    }
  });

  it('limits the longest side by pixels and by length', () => {
    expect(maxLongestSide(1)).toBe(10_000);
    expect(maxLongestSide(16 / 9)).toBe(13_333);
    expect(maxLongestSide(9 / 16)).toBe(maxLongestSide(16 / 9));
    expect(maxLongestSide(10)).toBe(16_384);
  });
});
