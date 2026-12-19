import { describe, expect, it } from 'vitest';
import {
  activateOverlayPlayback, advanceOverlayPlayback, getOverlayRenderLayers,
  projectMediaClockTime, shouldSeekMediaClock,
} from '../../../packages/playback/src/index';

describe('playback transitions', () => {
  it('fades the previous overlay from its current opacity when taking another', () => {
    const overlays = new Map(['first', 'second'].map((id) => [id, {
      id, animation: { kind: 'dissolve' as const, durationMs: 100 },
    }]));
    const first = activateOverlayPlayback([], overlays, 'first', 'single', 0);
    const taking = activateOverlayPlayback(first, overlays, 'second', 'single', 50);
    expect(getOverlayRenderLayers(taking, overlays, 100).map(({ overlayId, opacityMultiplier }) => [overlayId, opacityMultiplier]))
      .toEqual([['first', 0.25], ['second', 0.5]]);
    const settled = advanceOverlayPlayback(taking, overlays, 150);
    expect(settled.map(({ overlayId, state }) => [overlayId, state])).toEqual([['second', 'live']]);
  });

  it('projects looping media across the boundary without seeking on a small phase difference', () => {
    const clock = { currentTime: 9.5, playing: true, loop: true, playbackRate: 2, observedAtMs: 1000 };
    expect(projectMediaClockTime(clock, 1500, 10)).toBe(0.5);
    expect(shouldSeekMediaClock(9.98, 0.02, true, 10)).toBe(false);
    expect(shouldSeekMediaClock(9.8, 0.2, true, 10)).toBe(true);
    expect(projectMediaClockTime({ ...clock, playbackRate: NaN }, 1500, 10)).toBeNull();
  });
});
