import { describe, expect, it } from 'vitest';
import {
  activateOverlayPlayback, advanceOverlayPlayback, clearAllOverlayPlayback, clearOverlayPlayback, collapseOverlayPlaybackToSingle,
  getNextOverlayPlaybackDelay, getOverlayRenderLayers, planStandbyMedia, projectMediaClockTime, shouldSeekMediaClock, startWaitingOverlay,
  type ActiveOverlayEntry,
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

  describe('an overlay that waits for its pictures', () => {
    const overlays = new Map([
      { id: 'old', animation: { kind: 'dissolve' as const, durationMs: 100 } },
      { id: 'new', animation: { kind: 'dissolve' as const, durationMs: 100, autoClearDurationMs: 500 } },
      { id: 'cut', animation: { kind: 'none' as const, durationMs: 0 } },
    ].map((overlay) => [overlay.id, overlay]));
    const take = (entries: ActiveOverlayEntry[], id: string, now: number, startAt = now) => (
      activateOverlayPlayback(entries, overlays, id, 'single', now, startAt)
    );
    const step = (entries: ActiveOverlayEntry[], now: number) => (
      advanceOverlayPlayback(collapseOverlayPlaybackToSingle(entries, overlays, now), overlays, now)
    );
    const shown = (entries: ActiveOverlayEntry[], now: number) => (
      getOverlayRenderLayers(entries, overlays, now).map(({ overlayId, opacityMultiplier }) => [overlayId, opacityMultiplier])
    );
    const old = step(take([], 'old', 0), 100);

    it('shows nothing and leaves the previous overlay up until it starts, then plays from the beginning', () => {
      const waiting = take(old, 'new', 1000, 2500);
      expect(shown(step(waiting, 1400), 1400)).toEqual([['old', 1], ['new', 0]]);
      expect(getNextOverlayPlaybackDelay(waiting, overlays, 1400)).toBe(1100);

      const started = step(startWaitingOverlay(waiting, overlays, 'new', 1400), 1400);
      expect(shown(started, 1450)).toEqual([['old', 0.5], ['new', 0.5]]);
      expect(started.find(({ overlayId }) => overlayId === 'new')?.autoClearAt).toBe(1900);
    });

    it('starts by itself after the longest wait, and taking it again does not prolong it', () => {
      const waiting = take(take(old, 'new', 1000, 2500), 'new', 2000, 3500);
      expect(shown(step(waiting, 2550), 2550)).toEqual([['old', 1], ['new', 0.5]]);
      expect(step(waiting, 2550).map(({ state }) => state)).toEqual(['exiting', 'entering']);
    });

    it('keeps one without an animation hidden as well, and shows it whole', () => {
      const waiting = take(old, 'cut', 1000, 2500);
      expect(shown(waiting, 1400)).toEqual([['old', 1], ['cut', 0]]);
      expect(step(waiting, 2500).find(({ overlayId }) => overlayId === 'cut')?.state).toBe('live');
      expect(getNextOverlayPlaybackDelay(waiting, overlays, 2500)).toBe(33);
    });

    it('is dropped when it is cleared or replaced before it starts', () => {
      const waiting = take(old, 'new', 1000, 2500);
      expect(clearOverlayPlayback(waiting, overlays, 'new', 1100)).toEqual(old);
      expect(clearAllOverlayPlayback(waiting, overlays, 1100).map(({ overlayId, state }) => [overlayId, state])).toEqual([['old', 'exiting']]);
      expect(take(waiting, 'cut', 1100).map(({ overlayId, state }) => [overlayId, state])).toEqual([['old', 'exiting'], ['cut', 'live']]);
      expect(take(waiting, 'old', 1100)).toEqual(old);
    });

    it('goes above what it replaces when it was already leaving', () => {
      const leaving = take(take([], 'new', 0), 'old', 50);
      const started = step(startWaitingOverlay(take(leaving, 'new', 60, 1560), overlays, 'new', 70), 70);
      expect(started.map(({ overlayId, state }) => [overlayId, state])).toEqual([['old', 'exiting'], ['new', 'entering']]);
    });
  });

  it('keeps standby media in order while it fits, each candidate whole and shared media once', () => {
    const bytes: Record<string, number> = { a: 4, b: 4, huge: 50, c: 3, d: 2 };
    expect(planStandbyMedia([['a'], ['a', 'b'], ['huge', 'c'], ['b', 'd'], ['c']], (key) => bytes[key], 10)).toEqual(['a', 'b', 'd']);
    expect(planStandbyMedia([['a']], (key) => bytes[key], -1)).toEqual([]);
  });

  it('projects looping media across the boundary without seeking on a small phase difference', () => {
    const clock = { currentTime: 9.5, playing: true, loop: true, playbackRate: 2, observedAtMs: 1000 };
    expect(projectMediaClockTime(clock, 1500, 10)).toBe(0.5);
    expect(shouldSeekMediaClock(9.98, 0.02, true, 10)).toBe(false);
    expect(shouldSeekMediaClock(9.8, 0.2, true, 10)).toBe(true);
    expect(projectMediaClockTime({ ...clock, playbackRate: NaN }, 1500, 10)).toBeNull();
  });
});
