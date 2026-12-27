// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { getVideoPoolStats, retainVideoSource, warmVideoSource } from '@lumacast/canvas';

const options = { autoplay: false, loop: false, muted: true, playbackRate: 1 };

it('counts a video on the video layer while it loads or is paused, not one kept warm or that cannot be opened', () => {
  for (const method of ['load', 'pause'] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => {});
  const created = vi.spyOn(document, 'createElement');
  const warm = warmVideoSource('next.mp4');
  expect(getVideoPoolStats().layerHeldCount).toBe(0);
  created.mockClear();
  const held = retainVideoSource('live.mp4', options);
  const video = created.mock.results[0]!.value as HTMLVideoElement;
  expect(getVideoPoolStats()).toMatchObject({ layerHeldCount: 1, layerPlayingCount: 0, layerLoadedCount: 0 });
  video.dispatchEvent(new Event('loadeddata'));
  expect(getVideoPoolStats()).toMatchObject({ layerHeldCount: 1, layerPlayingCount: 0, layerLoadedCount: 1 });
  held.release();
  created.mockClear();
  const missing = retainVideoSource('missing.mp4', options);
  expect(getVideoPoolStats().layerHeldCount).toBe(1);
  (created.mock.results[0]!.value as HTMLVideoElement).dispatchEvent(new Event('error'));
  expect(getVideoPoolStats().layerHeldCount).toBe(0);
  missing.release();
  warm.release();
});
