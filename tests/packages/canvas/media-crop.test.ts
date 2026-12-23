import { expect, it } from 'vitest';
import { computeMediaCropGesture, mapFrameToCrop, panMediaSource } from '../../../packages/canvas/src/media-crop-transform';

const frame = { x: 0, y: 0, width: 200, height: 100 };
const picture = { x: -100, y: -50, width: 400, height: 200 };
const near = (box: Record<string, number>) => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, expect.closeTo(value, 8)]));

it('crops both sides of a corner by their own distance', () => {
  expect(computeMediaCropGesture({ frame, handle: 'se', deltaX: -80, deltaY: -10, sourceDrawRect: picture })).toEqual({
    frame: { x: 0, y: 0, width: 120, height: 90 },
    crop: near({ x: 0.25, y: 0.25, width: 0.3, height: 0.45 }),
    cropFrame: { x: 0, y: 0, width: 1, height: 1 },
  });
  expect(computeMediaCropGesture({ frame, handle: 'nw', deltaX: 30, deltaY: -20, sourceDrawRect: picture })?.frame)
    .toEqual({ x: 30, y: -20, width: 170, height: 120 });
});

it('stops each side of a free corner at the edge of the picture and at the smallest frame', () => {
  const corner = (deltaX: number, deltaY: number) => computeMediaCropGesture({ frame, handle: 'ne', deltaX, deltaY, sourceDrawRect: picture })?.frame;
  expect(corner(500, -20)).toEqual({ x: 0, y: -20, width: 300, height: 120 });
  expect(corner(-500, -500)).toEqual({ x: 0, y: -50, width: 16, height: 150 });
});

it('keeps the frame proportions of a corner on request, within the picture', () => {
  const corner = (deltaX: number, deltaY: number) => computeMediaCropGesture({
    frame, handle: 'se', deltaX, deltaY, sourceDrawRect: { ...picture, height: 160 }, keepRatio: true,
  })?.frame;
  expect(corner(-80, -10)).toEqual({ x: 0, y: 0, width: 120, height: 60 });
  expect(corner(90, 90)).toEqual(near({ x: 0, y: 0, width: 220, height: 110 }));
});

it('keeps a larger picture covering the frame while it moves', () => {
  expect(panMediaSource(frame, picture, 30, -20)).toEqual({ ...picture, x: -70, y: -70 });
  expect(panMediaSource(frame, picture, 500, 500)).toEqual({ ...picture, x: 0, y: 0 });
  expect(panMediaSource(frame, picture, -500, -500)).toEqual({ ...picture, x: -200, y: -100 });
});

it('keeps a picture that is smaller on one axis inside the frame on that axis', () => {
  const wide = { x: -100, y: 20, width: 400, height: 60 };
  expect(panMediaSource(frame, wide, 500, 500)).toEqual({ ...wide, x: 0, y: 40 });
  const moved = panMediaSource(frame, wide, -500, -500);
  expect(moved).toEqual({ ...wide, x: -200, y: 0 });
  expect(mapFrameToCrop(frame, moved)).toEqual({
    frame, crop: near({ x: 0.5, y: 0, width: 0.5, height: 1 }), cropFrame: near({ x: 0, y: 0, width: 1, height: 0.6 }),
  });
});
