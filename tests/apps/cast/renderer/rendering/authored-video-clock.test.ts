import { describe, expect, it } from 'vitest';
import { resolveAuthoredVideoClockTarget, shouldSeekAuthoredVideoClock } from '../../../../../apps/cast/renderer/rendering/authored-video-clock';

const clock = {
  key: 'video-0', src: '/clip.mp4', currentTime: 8, playing: true, ended: false,
  loop: false, playbackRate: 1.5, observedAtMs: 10_000,
};

describe('authored video clock', () => {
  it('extrapolates a cached playing sample across renderer recovery', () => {
    expect(resolveAuthoredVideoClockTarget(clock, 16_000, 30)).toBeCloseTo(17);
  });

  it('wraps loops and clamps non-looping media at duration', () => {
    expect(resolveAuthoredVideoClockTarget({ ...clock, currentTime: 9.5, loop: true }, 12_000, 10)).toBeCloseTo(2.5);
    expect(resolveAuthoredVideoClockTarget({ ...clock, currentTime: 9.5, loop: true }, 22_000, 10)).toBeCloseTo(7.5);
    expect(resolveAuthoredVideoClockTarget({ ...clock, currentTime: 29, loop: false }, 12_000, 30)).toBe(30);
  });

  it('holds paused or ended samples and ignores a future observation timestamp', () => {
    expect(resolveAuthoredVideoClockTarget({ ...clock, playing: false }, 20_000, 30)).toBe(8);
    expect(resolveAuthoredVideoClockTarget({ ...clock, ended: true }, 20_000, 30)).toBe(8);
    expect(resolveAuthoredVideoClockTarget(clock, 9_000, 30)).toBe(8);
  });

  it('uses the established playing and paused seek tolerances', () => {
    expect(shouldSeekAuthoredVideoClock(4, 4.079, true)).toBe(false);
    expect(shouldSeekAuthoredVideoClock(4, 4.081, true)).toBe(true);
    expect(shouldSeekAuthoredVideoClock(4, 4.0009, false)).toBe(false);
    expect(shouldSeekAuthoredVideoClock(4, 4.0011, false)).toBe(true);
  });

  it('compares circular phase across a playing loop boundary only when duration is known', () => {
    expect(shouldSeekAuthoredVideoClock(4.16, 0.02, true, 4.2)).toBe(false);
    expect(shouldSeekAuthoredVideoClock(4.1, 0.02, true, 4.2)).toBe(true);
    expect(shouldSeekAuthoredVideoClock(4.16, 0.02, false, 4.2)).toBe(true);
    expect(shouldSeekAuthoredVideoClock(4.16, 0.02, true)).toBe(true);
  });
});
