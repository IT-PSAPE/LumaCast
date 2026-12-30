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

it('keeps a video on until the one that replaces it has started', async () => {
  vi.useFakeTimers();
  for (const method of ['load', 'pause'] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const created = vi.spyOn(document, 'createElement');
  const playing = { ...options, autoplay: true };
  const retain = (src: string) => {
    created.mockClear();
    const handle = retainVideoSource(src, playing);
    return { handle, video: created.mock.results[0]!.value as HTMLVideoElement };
  };
  const loads = (video: HTMLVideoElement) => video.dispatchEvent(new Event('loadeddata'));
  const released = vi.fn();
  try {
    const first = retain('first.mp4');
    loads(first.video);
    first.handle.handOver('second.mp4', released);
    const second = retain('second.mp4');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(released).not.toHaveBeenCalled();
    // Another is chosen before the second could play, so the first waits for that one.
    second.handle.handOver('third.mp4');
    const third = retain('third.mp4');
    await vi.advanceTimersByTimeAsync(100);
    expect(released).not.toHaveBeenCalled();
    loads(third.video);
    await vi.advanceTimersByTimeAsync(100);
    expect(released).not.toHaveBeenCalled();
    third.video.currentTime = 0.02;
    await vi.advanceTimersByTimeAsync(20);
    expect(released).toHaveBeenCalledOnce();
    expect(getVideoPoolStats().layerHeldCount).toBe(1);

    // One that cannot be opened, or does not start, holds nothing up.
    const thirdReleased = vi.fn();
    third.handle.handOver('missing.mp4', thirdReleased);
    const missing = retain('missing.mp4');
    await vi.advanceTimersByTimeAsync(0);
    missing.video.dispatchEvent(new Event('error'));
    expect(thirdReleased).toHaveBeenCalledOnce();
    missing.handle.release();
  } finally { vi.useRealTimers(); }
});
