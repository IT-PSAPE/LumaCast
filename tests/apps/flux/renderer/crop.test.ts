import { cropIsFilled, largestCrop, startingRecipe, type Crop } from '@lumacast/photo-model';
import { expect, it } from 'vitest';
import { aspectOf, moveCrop, orWhole, resizeCrop, shapeOf, withShape } from '../../../../apps/flux/renderer/stage/crop-frame';

const wide = { width: 3000, height: 2000 }, flat = startingRecipe(false), whole: Crop = { x: 0, y: 0, width: 1, height: 1 };
const ratio = (crop: Crop) => (crop.width * wide.width) / (crop.height * wide.height);

it('pulls a side in and leaves the one across from it', () => {
  const crop = resizeCrop(whole, { x: 1, y: 0 }, -0.3, 0.2, null, wide, flat);
  expect(crop.x).toBe(0);
  expect(crop.width).toBeCloseTo(0.7);
  expect(crop.height).toBe(1);
});

it('keeps the shape from every handle, inside the photo', () => {
  const start = withShape(whole, 1, wide, flat);
  for (const x of [-1, 0, 1] as const) for (const y of [-1, 0, 1] as const) {
    if (!x && !y) continue;
    for (const by of [-0.9, -0.2, 0.2, 0.9]) {
      const crop = resizeCrop(start, { x, y }, by, by, 1, wide, flat);
      expect(ratio(crop)).toBeCloseTo(1, 3);
      expect(cropIsFilled(crop, wide, flat)).toBe(true);
    }
  }
});

it('slides along an edge and stops there', () => {
  const start = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
  const crop = moveCrop(start, 5, 0.1, wide, flat);
  expect(crop.x).toBeCloseTo(0.5, 5);
  expect(crop.y).toBeCloseTo(0.3, 5);
  expect(crop.width).toBeCloseTo(0.5, 5);
});

it('slides the largest square of a tilted photo along it, and stops at its end', () => {
  for (const straighten of [-0.7, 8, -20]) {
    const tilted = { ...flat, straighten }, start = largestCrop(wide, tilted, 1);
    const near = moveCrop(start, 0.05, 0, wide, tilted), end = moveCrop(start, 5, 0, wide, tilted);
    expect(near.x - start.x).toBeGreaterThan(0.04);
    expect(end.x).toBeGreaterThan(near.x);
    for (const crop of [near, end, moveCrop(end, -5, 0.4, wide, tilted)]) {
      expect(ratio(crop)).toBeCloseTo(1, 4);
      expect(crop.width).toBeCloseTo(start.width, 5);
      expect(cropIsFilled({ x: crop.x + 1e-5, y: crop.y + 1e-5, width: crop.width - 2e-5, height: crop.height - 2e-5 }, wide, tilted)).toBe(true);
    }
  }
});

it('follows the edge of a photo in perspective', () => {
  const leaning = { ...flat, straighten: 3, perspectiveX: 30 }, start = largestCrop(wide, leaning, 1), moved = moveCrop(start, -0.1, 0, wide, leaning);
  expect(moved.x).toBeLessThan(start.x - 0.01);
});

it('never takes in an empty corner of a tilted photo', () => {
  const tilted = { ...flat, straighten: 8 }, start = largestCrop(wide, tilted);
  for (const moved of [moveCrop(start, 0.2, -0.2, wide, tilted), resizeCrop(start, { x: 1, y: 1 }, 0.3, 0.3, null, wide, tilted)]) {
    expect(cropIsFilled(moved, wide, tilted)).toBe(true);
    expect(moved.width).toBeGreaterThanOrEqual(start.width - 1e-5);
  }
});

it('saves no crop when the frame lies at the photo’s edges', () => {
  expect(orWhole(whole)).toBeNull();
  expect(orWhole({ ...whole, width: 0.9 })).not.toBeNull();
});

it('gives upright photos upright shapes, and knows a shape again', () => {
  const upright = { width: 2000, height: 3000 };
  expect(aspectOf({ id: '4:3', swap: false }, wide, flat)).toBeCloseTo(4 / 3);
  expect(aspectOf({ id: '4:3', swap: false }, upright, flat)).toBeCloseTo(3 / 4);
  expect(aspectOf({ id: '4:3', swap: false }, wide, { rotation: 1 })).toBeCloseTo(3 / 4);
  expect(shapeOf(withShape(whole, 16 / 9, wide, flat), wide, flat)).toEqual({ id: '16:9', swap: false });
  expect(shapeOf(withShape(whole, 4 / 5, wide, flat), wide, flat)).toEqual({ id: '5:4', swap: true });
  expect(shapeOf({ x: 0, y: 0, width: 0.31, height: 0.9 }, wide, flat).id).toBe('free');
});
