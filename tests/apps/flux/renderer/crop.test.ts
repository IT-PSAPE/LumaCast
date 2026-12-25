import { cropIsFilled, largestCrop, startingRecipe, type Crop, type Photo } from '@lumacast/photo-model';
import { describe, expect, it, vi } from 'vitest';
import { followed, moveCrop, orWhole, readRatio, resizeCrop, swapped, withAspect } from '../../../../apps/flux/renderer/stage/crop-frame';
import { activeRatio } from '../../../../apps/flux/renderer/state/view';
import { openWindow, photo } from './library';

const wide = { width: 3000, height: 2000 }, flat = startingRecipe(false), whole: Crop = { x: 0, y: 0, width: 1, height: 1 };
const ratio = (crop: Crop) => (crop.width * wide.width) / (crop.height * wide.height);

it('pulls a side in and leaves the one across from it', () => {
  const crop = resizeCrop(whole, { x: 1, y: 0 }, -0.3, 0.2, null, wide, flat);
  expect(crop.x).toBe(0);
  expect(crop.width).toBeCloseTo(0.7);
  expect(crop.height).toBe(1);
});

it('keeps the shape from every handle, inside the photo', () => {
  const start = withAspect(whole, 1, wide, flat);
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
  expect(orWhole(whole, flat)).toBeNull();
  expect(orWhole({ ...whole, width: 0.9 }, flat)).not.toBeNull();
});

it('keeps the frame of a tilted photo, which shows less without one', () => {
  expect(orWhole(whole, { ...flat, straighten: 2 })).not.toBeNull();
});

it('knows the ratio a frame follows', () => {
  const cut = (aspect: number) => withAspect(whole, aspect, wide, flat), name = (...args: Parameters<typeof followed>) => followed(...args).name;
  expect(followed(null, wide, flat)).toMatchObject({ row: 'original', name: 'Original' });
  expect(name(cut(16 / 9), wide, flat)).toBe('16:9');
  // Swapped it is the same choice, read the other way.
  expect(followed(cut(5 / 4), wide, flat)).toMatchObject({ row: '4:5', name: '5:4' });
  expect(followed({ x: 0, y: 0, width: 0.31, height: 0.9 }, wide, flat).row).toBe('custom');
  expect(name(cut(1.91), wide, flat)).toBe('Custom');
  expect(name(cut(1.91), wide, flat, ['1.91:1'])).toBe('1.91:1');
  expect(followed(cut(9 / 16), wide, flat).row).toBe('16:9');
  expect(followed(cut(9 / 16), wide, flat, ['9:16'], '9:16').row).toBe('9:16');
  // A 3:2 photo has its own ratio, unless that one was asked for.
  expect(name(null, wide, flat, ['3:2'])).toBe('Original');
  expect(name(null, wide, flat, ['3:2'], '3:2')).toBe('3:2');
  // What was chosen counts only as long as the frame has it.
  expect(name(cut(1), wide, flat, [], '4:5')).toBe('1:1');
});

it('reads a ratio with decimals and turns away what is none', () => {
  expect(readRatio('1.91', '1')).toBe('1.91:1');
  expect(readRatio(' 2,35 ', '1')).toBe('2.35:1');
  expect(readRatio('.5', '1.')).toBe('0.5:1');
  for (const [width, height] of [['', '1'], ['0', '1'], ['-2', '1'], ['a', '1'], ['1e3', '1'], ['50', '1'], ['1:2', '1']] as const) expect(readRatio(width, height)).toBeNull();
});

it('swaps width and height around the same middle', () => {
  const small = { x: 0.6, y: 0.2, width: 0.2, height: 0.15 }, there = swapped(small, wide, flat);
  expect(there.width * wide.width).toBeCloseTo(small.height * wide.height, 1);
  expect(there.height * wide.height).toBeCloseTo(small.width * wide.width, 1);
  expect(there.x + there.width / 2).toBeCloseTo(0.7);
  for (const [side, value] of Object.entries(swapped(there, wide, flat))) expect(value).toBeCloseTo(small[side as keyof typeof small], 3);
  // The largest 4:5 becomes the largest 5:4.
  expect(swapped(largestCrop(wide, flat, 4 / 5), wide, flat).height).toBeCloseTo(1);
});

describe('the ratio row', () => {
  const crop = (saved: (id: string) => Photo) => saved('a').recipe.crop;
  it('applies a ratio, closes the lock, and keeps the frame when it is chosen again', async () => {
    const { session, store, saved, sent } = await openWindow([photo('a')]);
    session.setTool('crop');
    session.toggleRatioLock();
    session.setRatio('1:1');
    await vi.waitFor(() => expect(crop(saved)?.width).toBeCloseTo(2 / 3));
    expect(store.get().ratioLock).toBe(true);
    await vi.waitFor(() => expect(activeRatio(store.get())?.name).toBe('1:1'));
    session.setRatio('1:1');
    expect(sent('apply_batch_edits')).toHaveLength(1);
    session.setRatio('original');
    await vi.waitFor(() => expect(crop(saved)).toBeNull());
  });
  it('says Custom once a free frame differs', async () => {
    const { session, store } = await openWindow([photo('a')]);
    session.setTool('crop');
    session.setRatio('4:5');
    await vi.waitFor(() => expect(activeRatio(store.get())?.name).toBe('4:5'));
    session.swapRatio();
    await vi.waitFor(() => expect(activeRatio(store.get())?.name).toBe('5:4'));
    session.draft({ crop: { x: 0, y: 0, width: 0.5, height: 0.9 } }, ['a']);
    expect(activeRatio(store.get())?.row).toBe('custom');
  });
  it('frames people in it', async () => {
    const { session, saved, sent } = await openWindow([photo('a')], { suggest_crop: () => ({ crop: whole, everyone: true }) });
    session.setPrefs({ ratios: ['2:1'] });
    session.setRatio('2:1');
    await vi.waitFor(() => expect(crop(saved)).not.toBeNull());
    await session.edit({ crop: { x: 0, y: 0, width: 0.4, height: 0.3 } });
    await session.framePeople();
    expect(sent('suggest_crop')[0]).toMatchObject({ shape: 'original' });
    expect(crop(saved)!.width).toBeCloseTo(1);
    expect(crop(saved)!.height).toBeCloseTo(0.75);
  });
});
