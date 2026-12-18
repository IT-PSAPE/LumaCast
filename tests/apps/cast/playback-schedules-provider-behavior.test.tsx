// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSchedule } from '@lumacast/automation';
import type { ItemRef } from '@lumacast/composition';
import { PlaybackSchedulesProvider, usePlaybackSchedules } from '../../../apps/cast/renderer/contexts/playback-schedules-context';
import { dispatchAutomationTriggerEvent } from '../../../apps/cast/renderer/utils/automation-events';

const backend = vi.hoisted(() => ({ savePlaybackSchedule: vi.fn(), deletePlaybackSchedule: vi.fn() }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: backend }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({
  snapshot: state.snapshot, mutatePatch: (operation: () => Promise<unknown>) => operation(),
}) }));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ currentOutputItemRef: state.output }) }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ liveSlide: state.liveSlide, activateScheduledSlide }) }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ useAudio: () => ({
  currentAudioAssetId: state.audioId, isPlaybackRunning: () => state.playing, getCurrentTime: () => state.time,
}) }));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({
  presentationsById: state.presentations, lyricsById: state.lyrics, mediaAssetsById: state.assets,
  slidesForItemRef: () => state.slides,
}) }));

const deck = { type: 'presentation', id: 'deck' } as const;
const timing: PlaybackSchedule = {
  id: 'timing', kind: 'slide-timing', enabled: true, itemRef: deck,
  steps: [{ slideId: 'one', durationMs: 100 }, { slideId: 'two', durationMs: 100 }, { slideId: 'three', durationMs: 100 }],
};
const audio: PlaybackSchedule = {
  id: 'sync', kind: 'audio-sync', enabled: true, itemRef: deck, audioAssetId: 'track',
  markers: [{ id: 'a', timeMs: 0, slideId: 'one' }, { id: 'b', timeMs: 1000, slideId: 'two' }, { id: 'c', timeMs: 2000, slideId: 'deleted' }],
};
const state = {
  snapshot: { playbackSchedules: [timing, audio] },
  output: deck as ItemRef | null, liveSlide: { id: 'one' } as { id: string } | null,
  audioId: null as string | null, playing: false, time: 0,
  slides: [{ id: 'one' }, { id: 'two' }, { id: 'three' }],
  presentations: new Map([['deck', {}]]), lyrics: new Map(), assets: new Map([['track', {}], ['other', {}]]),
};
const activateScheduledSlide = vi.fn((_ref: ItemRef, slideId: string) => {
  // Scheduled activation emits the same event as an operator action.
  dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: slideId });
});
function wrapper({ children }: { children: ReactNode }) { return <PlaybackSchedulesProvider>{children}</PlaybackSchedulesProvider>; }

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  state.snapshot = { playbackSchedules: [timing, audio] };
  state.output = deck;
  state.liveSlide = { id: 'one' };
  state.audioId = null;
  state.playing = false;
  state.time = 0;
  state.slides = [{ id: 'one' }, { id: 'two' }, { id: 'three' }];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('playback schedules provider', () => {
  it('advances timed slides, anchors manual takes, preserves timing through unrelated snapshots, and stops on unmount', () => {
    const view = renderHook(usePlaybackSchedules, { wrapper });
    act(() => vi.advanceTimersByTime(80));
    expect(activateScheduledSlide).not.toHaveBeenCalled();
    state.snapshot = { playbackSchedules: [{ ...timing }, { ...audio }] };
    view.rerender();
    act(() => vi.advanceTimersByTime(40));
    expect(activateScheduledSlide).toHaveBeenLastCalledWith(deck, 'two');
    expect(view.result.current.syncSuspended).toBe(false);
    state.liveSlide = { id: 'three' };
    act(() => dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: 'three' }));
    act(() => vi.advanceTimersByTime(300));
    expect(activateScheduledSlide).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('suspends audio sync on manual takes and clear, resumes at the playhead, and ignores its own activation', () => {
    state.audioId = 'track';
    state.playing = true;
    const view = renderHook(usePlaybackSchedules, { wrapper });
    act(() => vi.advanceTimersByTime(20));
    expect(activateScheduledSlide).toHaveBeenLastCalledWith(deck, 'one');
    expect(view.result.current.syncSuspended).toBe(false);
    act(() => dispatchAutomationTriggerEvent({ triggerType: 'slide.exit', sourceId: 'one' }));
    expect(view.result.current.syncSuspended).toBe(false);
    act(() => dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: 'two' }));
    expect(view.result.current.syncSuspended).toBe(true);
    state.time = 1.1;
    act(() => vi.advanceTimersByTime(80));
    expect(activateScheduledSlide).toHaveBeenCalledTimes(1);
    act(() => view.result.current.resumeSync());
    expect(view.result.current.syncSuspended).toBe(false);
    act(() => vi.advanceTimersByTime(20));
    expect(activateScheduledSlide).toHaveBeenLastCalledWith(deck, 'two');
    state.output = null;
    view.rerender();
    expect(view.result.current.syncSuspended).toBe(true);
    state.time = 2.1;
    act(() => vi.advanceTimersByTime(80));
    expect(activateScheduledSlide).toHaveBeenCalledTimes(2);
    // A deleted destination is filtered out before the runtime receives it.
    act(() => view.result.current.resumeSync());
    act(() => vi.advanceTimersByTime(20));
    expect(activateScheduledSlide).toHaveBeenCalledTimes(2);
  });

  it('keeps a manual clear suspended through edits and switches cleanly to a different track', () => {
    state.audioId = 'track';
    state.playing = true;
    const view = renderHook(usePlaybackSchedules, { wrapper });
    state.output = null;
    view.rerender();
    expect(view.result.current.syncSuspended).toBe(true);
    state.snapshot = { playbackSchedules: [timing, { ...audio, markers: [{ id: 'a', timeMs: 0, slideId: 'two' }] }] };
    view.rerender();
    expect(view.result.current.syncSuspended).toBe(true);
    const other: PlaybackSchedule = { ...audio, id: 'other-sync', audioAssetId: 'other' };
    state.snapshot = { playbackSchedules: [timing, audio, other] };
    state.audioId = 'other';
    view.rerender();
    expect(view.result.current.syncSuspended).toBe(false);
    act(() => vi.advanceTimersByTime(20));
    expect(activateScheduledSlide).toHaveBeenLastCalledWith(deck, 'one');
    state.audioId = null;
    state.snapshot = { playbackSchedules: [] };
    view.rerender();
    act(() => view.result.current.resumeSync());
    expect(view.result.current.syncSuspended).toBe(false);
  });

  it('persists schedules through the patch gateway and propagates failures', async () => {
    const view = renderHook(usePlaybackSchedules, { wrapper });
    backend.savePlaybackSchedule.mockResolvedValueOnce({});
    backend.deletePlaybackSchedule.mockRejectedValueOnce(new Error('offline'));
    await expect(view.result.current.saveSchedule(timing)).resolves.toBeUndefined();
    await expect(view.result.current.deleteSchedule('timing')).rejects.toThrow('offline');
    expect(backend.savePlaybackSchedule).toHaveBeenCalledWith(timing);
    expect(backend.deletePlaybackSchedule).toHaveBeenCalledWith('timing');
  });
});
