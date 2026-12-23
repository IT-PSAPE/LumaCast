import { expect, it } from 'vitest';
import { resolveMediaFit, resolveTransformSnap } from '@lumacast/canvas';

it('fits an authored crop and snaps a resized edge without moving the opposite edge', () => {
  expect(resolveMediaFit(400, 200, 100, 100, 'cover', { x: 0.25, y: 0, width: 0.5, height: 1 }))
    .toEqual({ x: 0, y: 0, width: 100, height: 100, crop: { x: 100, y: 0, width: 200, height: 200 } });
  const result = resolveTransformSnap({ id: 'a', x: 21, y: 20, width: 77, height: 30 }, [], 200, 200, 'middle-right');
  expect(result).toMatchObject({ x: 21, y: 20, width: 79, height: 30 });
  expect(result.guides).toContainEqual({ orientation: 'vertical', points: [100, 0, 100, 200] });
});

it('keeps the ratio while snapping, from the side opposite the handle', () => {
  const box = { id: 'a', x: 10, y: 20, width: 86, height: 43 };
  expect(resolveTransformSnap(box, [], 200, 200, 'bottom-right', true)).toMatchObject({ x: 10, y: 20, width: 90, height: 45 });
  expect(resolveTransformSnap({ ...box, x: 104 }, [], 200, 200, 'top-left', true)).toMatchObject({ x: 100, y: 18, width: 90, height: 45 });
  const side = resolveTransformSnap(box, [], 200, 200, 'middle-right', true);
  expect(side).toMatchObject({ x: 10, y: 19, width: 90, height: 45 });
  expect(side.guides).toHaveLength(1);
});
