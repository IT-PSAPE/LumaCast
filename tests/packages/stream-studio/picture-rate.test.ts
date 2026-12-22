import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { countPicture, readPictureRate } from '../../../packages/stream-studio/src/canvas/picture-rate';

let now = 0;
beforeEach(() => { now = 1000; vi.spyOn(performance, 'now').mockImplementation(() => now); });
afterEach(() => vi.restoreAllMocks());

const makeCanvas = () => ({}) as HTMLCanvasElement;
/** An element that has presented `rate` pictures a second. */
const video = (rate: number) => ({ getVideoPlaybackQuality: () => ({ totalVideoFrames: Math.floor(now * rate / 1000) }) }) as unknown as HTMLVideoElement;
function paint(seconds: number, draw: () => void) {
  for (let i = 0; i < seconds * 60; i++) { now += 1000 / 60; draw(); }
}

it('reports the video rate, not the 60 paints a second', () => {
  const canvas = makeCanvas();
  const slow = video(25);
  expect(readPictureRate(canvas)).toBeUndefined();
  paint(3, () => countPicture(canvas, slow, slow));
  expect(readPictureRate(canvas)).toBeCloseTo(25, -0.5);
  const fast = video(50);
  paint(3, () => { countPicture(canvas, slow, slow); countPicture(canvas, fast, fast); });
  expect(readPictureRate(canvas)).toBeGreaterThan(48);
});

it('counts track frames by timestamp and reports a frozen video as zero', () => {
  const canvas = makeCanvas();
  const element = video(60);
  const frame = () => ({ timestamp: Math.floor(now * 30 / 1000) }) as VideoFrame;
  paint(3, () => countPicture(canvas, element, frame()));
  expect(readPictureRate(canvas)).toBeGreaterThan(28);
  expect(readPictureRate(canvas)).toBeLessThan(32);
  const frozen = frame();
  paint(3, () => countPicture(canvas, element, frozen));
  expect(readPictureRate(canvas)).toBe(0);
});

it('does not count a switch between the track and the element, and expires when video leaves', () => {
  const canvas = makeCanvas();
  const frozen = { getVideoPlaybackQuality: () => ({ totalVideoFrames: 7 }) } as unknown as HTMLVideoElement;
  let flip = false;
  paint(3, () => { flip = !flip; countPicture(canvas, frozen, flip ? { timestamp: 9 } as VideoFrame : frozen); });
  expect(readPictureRate(canvas)).toBe(0);
  now += 3000;
  expect(readPictureRate(canvas)).toBeUndefined();
});
