import { describe, expect, it } from 'vitest';
import { projectMediaClockTime, shouldSeekMediaClock, type MediaClockProjectionInput } from '../../../../packages/playback/src/media-clock';

const clock: MediaClockProjectionInput = {
  currentTime: 8,
  playing: true,
  ended: false,
  loop: false,
  playbackRate: 1.5,
  observedAtMs: 10_000,
};

describe('media clock projection', () => {
  it('projects playing samples by elapsed wall-clock time and playback rate', () => {
    expect(projectMediaClockTime(clock, 12_000, 30)).toBe(11);
    expect(projectMediaClockTime(clock, 9_000, 30)).toBe(8);
  });

  it('keeps paused and ended samples fixed, and clamps non-looping duration', () => {
    expect(projectMediaClockTime({ ...clock, playing: false }, 20_000, 30)).toBe(8);
    expect(projectMediaClockTime({ ...clock, ended: true }, 20_000, 30)).toBe(8);
    expect(projectMediaClockTime({ ...clock, currentTime: 29, playbackRate: 1 }, 12_000, 30)).toBe(30);
  });

  it('wraps with fractional rates across ordinary and very old samples', () => {
    const looping = { ...clock, currentTime: 9.5, loop: true };
    expect(projectMediaClockTime(looping, 12_000, 10)).toBeCloseTo(2.5);
    expect(projectMediaClockTime(looping, 22_000, 10)).toBeCloseTo(7.5);

    const oldClock = { ...clock, currentTime: 1, loop: true, observedAtMs: 0 };
    const projected = projectMediaClockTime(oldClock, Number.MAX_SAFE_INTEGER, 4.2);
    expect(projected).not.toBeNull();
    expect(projected!).toBeGreaterThanOrEqual(0);
    expect(projected!).toBeLessThan(4.2);
  });

  it('supports unknown duration while bounding projected media time', () => {
    expect(projectMediaClockTime(clock, 12_000, Number.NaN)).toBe(11);
    expect(projectMediaClockTime({ ...clock, currentTime: 1e9 }, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY)).toBe(1e9);
  });

  it('rejects malformed samples and wall-clock inputs without producing a target', () => {
    const malformed: MediaClockProjectionInput[] = [
      { ...clock, currentTime: Number.NaN },
      { ...clock, currentTime: -1 },
      { ...clock, currentTime: 1e9 + 1 },
      { ...clock, playing: 'yes' as never },
      { ...clock, ended: 'no' as never },
      { ...clock, loop: 1 as never },
      { ...clock, playbackRate: 0 },
      { ...clock, playbackRate: 17 },
      { ...clock, playbackRate: Number.POSITIVE_INFINITY },
      { ...clock, observedAtMs: -1 },
      { ...clock, observedAtMs: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const sample of malformed) expect(projectMediaClockTime(sample, 12_000, 30)).toBeNull();
    expect(projectMediaClockTime(clock, Number.NaN, 30)).toBeNull();
    expect(projectMediaClockTime(clock, Number.POSITIVE_INFINITY, 30)).toBeNull();
    expect(projectMediaClockTime(clock, Number.MAX_SAFE_INTEGER + 1, 30)).toBeNull();
    expect(projectMediaClockTime(null as never, 12_000, 30)).toBeNull();
  });
});

describe('media clock seek decision', () => {
  it('uses direct time distance unless a playing loop has a known duration', () => {
    expect(shouldSeekMediaClock(4.16, 0.02, true)).toBe(true);
    expect(shouldSeekMediaClock(4.16, 0.02, true, 4.2)).toBe(false);
    expect(shouldSeekMediaClock(4.1, 0.02, true, 4.2)).toBe(true);
    expect(shouldSeekMediaClock(4.16, 0.02, false, 4.2)).toBe(true);
  });

  it('preserves the established playing and paused tolerances', () => {
    expect(shouldSeekMediaClock(4, 4.079, true)).toBe(false);
    expect(shouldSeekMediaClock(4, 4.081, true)).toBe(true);
    expect(shouldSeekMediaClock(4, 4.0009, false)).toBe(false);
    expect(shouldSeekMediaClock(4, 4.0011, false)).toBe(true);
  });

  it('does not request a seek from malformed times or loop duration', () => {
    expect(shouldSeekMediaClock(Number.NaN, 4, true)).toBe(false);
    expect(shouldSeekMediaClock(4, Number.POSITIVE_INFINITY, true)).toBe(false);
    expect(shouldSeekMediaClock(4, 0.02, true, Number.NaN)).toBe(true);
  });
});
