import { expect, it } from 'vitest';
import { resolveMediaFit, resolveTransformSnap } from '@lumacast/canvas';

it('fits an authored crop and snaps a resized edge without moving the opposite edge', () => {
  expect(resolveMediaFit(400, 200, 100, 100, 'cover', { x: 0.25, y: 0, width: 0.5, height: 1 }))
    .toEqual({ x: 0, y: 0, width: 100, height: 100, crop: { x: 100, y: 0, width: 200, height: 200 } });
  const result = resolveTransformSnap({ id: 'a', x: 21, y: 20, width: 77, height: 30 }, [], 200, 200, 'middle-right');
  expect(result).toMatchObject({ x: 21, y: 20, width: 79, height: 30 });
  expect(result.guides).toContainEqual({ orientation: 'vertical', points: [100, 0, 100, 200] });
});
