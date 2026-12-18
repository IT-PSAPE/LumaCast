// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRef, Slide, SlideElement } from '@lumacast/composition';
import type { AudioSlideMarker, PlaybackSchedule } from '@lumacast/automation';
import {
  assignUnassignedMarkers, buildAudioSyncScheduleId, canEnableAudioSync,
  reassignMarkersForSlides, useAudioSync,
} from '../../../apps/cast/renderer/features/playback/audio-sync-editor';
import { buildTimedCues, slideText } from '../../../apps/cast/renderer/features/playback/audio-sync-export';

const fixture = vi.hoisted(() => ({
  asset: 'audio-a' as string | null,
  time: 0,
  schedules: [] as PlaybackSchedule[],
  save: vi.fn<(schedule: PlaybackSchedule) => Promise<void>>(),
  remove: vi.fn<(id: string) => Promise<void>>(),
  seek: vi.fn(),
  resume: vi.fn(),
  suspended: false,
}));
const lyric: ItemRef = { type: 'lyric', id: 'lyric' };
const presentation: ItemRef = { type: 'presentation', id: 'presentation' };
const slides = [{ id: 'slide-1' }, { id: 'slide-2' }] as Slide[];
const otherSlides = [{ id: 'slide-3' }] as Slide[];
const slidesForItemRef = (item: ItemRef) => item.id === lyric.id ? slides : item.id === presentation.id ? otherSlides : [];
const lyrics = [{ id: lyric.id, title: 'Song' }];
const presentations = [{ id: presentation.id, title: 'Deck' }];

vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({
    currentAudioAsset: fixture.asset ? { id: fixture.asset } : null,
    getCurrentTime: () => fixture.time, seekTo: fixture.seek,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback-schedules-context', () => ({
  usePlaybackSchedules: () => ({
    schedules: fixture.schedules, saveSchedule: fixture.save, deleteSchedule: fixture.remove,
    syncSuspended: fixture.suspended, resumeSync: fixture.resume,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ lyrics, presentations, slidesForItemRef }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {} }));

function marker(id: string, timeMs: number, slideId: string | null = null): AudioSlideMarker {
  return { id, timeMs, slideId };
}
function schedule(markers: AudioSlideMarker[], itemRef: ItemRef | null = lyric, enabled = false, asset = 'audio-a'): PlaybackSchedule {
  return { id: buildAudioSyncScheduleId(asset), kind: 'audio-sync', audioAssetId: asset, itemRef, enabled, markers };
}
function flush() { return act(async () => { await Promise.resolve(); }); }

beforeEach(() => {
  fixture.asset = 'audio-a';
  fixture.time = 0;
  fixture.schedules = [];
  fixture.suspended = false;
  vi.clearAllMocks();
  fixture.save.mockImplementation(async (next) => {
    fixture.schedules = [...fixture.schedules.filter((entry) => entry.id !== next.id), next];
  });
  fixture.remove.mockImplementation(async (id) => {
    fixture.schedules = fixture.schedules.filter((entry) => entry.id !== id);
  });
});
afterEach(cleanup);

describe('audio sync marker assignments', () => {
  it('preserves explicit bindings when filling markers and reassigns on item changes', () => {
    const markers = [marker('a', 100), marker('b', 200, 'explicit'), marker('c', 300)];
    expect(assignUnassignedMarkers(markers, [])).toEqual(markers);
    expect(assignUnassignedMarkers(markers, ['one', 'two'])).toEqual([
      marker('a', 100, 'one'), marker('b', 200, 'explicit'), marker('c', 300, 'one'),
    ]);
    expect(reassignMarkersForSlides(markers, ['new'])).toEqual([
      marker('a', 100, 'new'), marker('b', 200, 'new'), marker('c', 300, 'new'),
    ]);
    expect(reassignMarkersForSlides(markers, [])).toEqual(markers.map((entry) => ({ ...entry, slideId: null })));
    expect(canEnableAudioSync({ enabled: false, itemRef: null, markers }, slides)).toBe(false);
    expect(canEnableAudioSync({ enabled: false, itemRef: lyric, markers: [] }, slides)).toBe(false);
    expect(canEnableAudioSync({ enabled: false, itemRef: lyric, markers }, [])).toBe(false);
    expect(canEnableAudioSync({ enabled: false, itemRef: lyric, markers }, slides)).toBe(false);
    expect(canEnableAudioSync({ enabled: false, itemRef: lyric, markers: [marker('a', 100, 'slide-1')] }, slides)).toBe(true);
    expect(markers[1].slideId).toBe('explicit');
  });

  it('exports sorted text from bound slides and blanks missing bindings', () => {
    const text = {
      id: 'text', slideId: 'slide-1', type: 'text', x: 0, y: 0, width: 100, height: 50,
      rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
      payload: { text: 'First line', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
      createdAt: '', updatedAt: '',
    } satisfies SlideElement;
    expect(slideText([text])).toBe('First line');
    const markers = [marker('missing', 300, 'absent'), marker('first', 100, 'slide-1'), marker('unbound', 200)];
    expect(buildTimedCues(markers, new Map([['slide-1', { elements: [text] }]]))).toEqual([
      { order: 1, startMs: 100, endMs: null, text: 'First line' },
      { order: 2, startMs: 200, endMs: null, text: '' },
      { order: 3, startMs: 300, endMs: null, text: '' },
    ]);
    expect(markers[0].id).toBe('missing');
  });
});

describe('audio sync controller', () => {
  it('records, binds, edits, enables and removes markers and schedules', async () => {
    const { result, rerender } = renderHook(useAudioSync);
    expect(result.current.assetId).toBe('audio-a');
    expect(result.current.candidateItems.map((item) => item.title)).toEqual(['Song', 'Deck']);
    act(() => result.current.setEnabled(true));
    expect(result.current.error).toMatch(/Bind an item/);

    fixture.time = 2.1234;
    act(() => result.current.record());
    fixture.time = 1;
    act(() => result.current.record());
    await flush();
    act(() => result.current.record());
    expect(result.current.markers.map((entry) => entry.timeMs)).toEqual([1000, 2123]);
    await flush();
    rerender();
    expect(fixture.save).toHaveBeenCalledTimes(2);
    expect(result.current.hasSavedSchedule).toBe(true);

    act(() => result.current.setItemRef(lyric));
    expect(result.current.markers.map((entry) => entry.slideId)).toEqual(['slide-1', 'slide-2']);
    act(() => result.current.setEnabled(true));
    expect(result.current.enabled).toBe(true);
    const [first, second] = result.current.markers;
    act(() => result.current.setMarkerTime(first.id, 2.123));
    expect(result.current.error).toMatch(/already exists/);
    act(() => {
      result.current.setMarkerTime(first.id, -1);
      result.current.setMarkerTime(first.id, NaN);
      result.current.setMarkerTime(first.id, 3);
      result.current.setMarkerSlide(second.id, 'slide-1');
      result.current.seekToMarker(2123);
    });
    expect(fixture.seek).toHaveBeenCalledWith(2.123);
    expect(result.current.markers.map((entry) => entry.timeMs)).toEqual([2123, 3000]);
    expect(result.current.markers[0].slideId).toBe('slide-1');

    act(() => result.current.setItemRef(presentation));
    expect(result.current.markers.map((entry) => entry.slideId)).toEqual(['slide-3', 'slide-3']);
    expect(result.current.enabled).toBe(true);
    act(() => result.current.setItemRef(null));
    expect(result.current.enabled).toBe(false);
    act(() => result.current.setItemRef(lyric));
    act(() => result.current.setEnabled(true));
    act(() => result.current.removeMarker(first.id));
    act(() => result.current.removeMarker(second.id));
    expect(result.current.enabled).toBe(false);
    expect(result.current.markers).toEqual([]);
    await flush();
    act(() => result.current.removeSchedule());
    await flush();
    rerender();
    expect(fixture.remove).toHaveBeenCalledWith('audio:audio-a');
    expect(result.current.hasSavedSchedule).toBe(false);
  });

  it('serializes saves across asset switches and follows external changes', async () => {
    let release!: () => void;
    const firstWrite = new Promise<void>((resolve) => { release = resolve; });
    fixture.save.mockImplementationOnce(() => firstWrite);
    const { result, rerender } = renderHook(useAudioSync);
    fixture.time = 1;
    act(() => result.current.record());
    fixture.time = 2;
    act(() => result.current.record());
    await flush();
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(result.current.markers.map((entry) => entry.timeMs)).toEqual([1000, 2000]);
    fixture.asset = 'audio-b';
    fixture.schedules = [schedule([marker('b', 300, 'slide-1')], lyric, true, 'audio-b')];
    rerender();
    expect(result.current.markers[0].id).toBe('b');
    await act(async () => { release(); });
    expect(fixture.save).toHaveBeenCalledTimes(2);
    expect(fixture.save.mock.calls.map(([entry]) => entry.id)).toEqual(['audio:audio-a', 'audio:audio-a']);
    expect(result.current.markers[0].id).toBe('b');
    fixture.schedules = [schedule([marker('undo', 400)], null, false, 'audio-b')];
    rerender();
    expect(result.current.markers[0].id).toBe('undo');
    fixture.asset = null;
    rerender();
    expect(result.current.assetId).toBeNull();
    expect(result.current.markers).toEqual([]);
    act(() => { result.current.record(); result.current.removeSchedule(); result.current.setEnabled(true); result.current.setItemRef(lyric); });
    expect(fixture.remove).not.toHaveBeenCalled();
  });

  it('keeps failed drafts for retry and reports actionable save and delete errors', async () => {
    fixture.save.mockRejectedValueOnce(new Error("Error invoking remote method 'save': Error: Disk full"));
    const { result, rerender } = renderHook(useAudioSync);
    act(() => result.current.record());
    await flush();
    expect(result.current.error).toBe('Disk full');
    expect(result.current.hasSavedSchedule).toBe(false);
    expect(result.current.markers).toHaveLength(1);
    act(() => result.current.setItemRef(lyric));
    await flush();
    rerender();
    expect(result.current.error).toBeNull();
    expect(result.current.hasSavedSchedule).toBe(true);
    fixture.remove.mockRejectedValueOnce(new Error('No handler registered for PlaybackSchedule.delete'));
    act(() => result.current.removeSchedule());
    await flush();
    expect(result.current.error).toMatch(/Restart LumaCast/);
    fixture.asset = 'audio-b';
    rerender();
    expect(result.current.error).toBeNull();
    fixture.save.mockRejectedValueOnce('failure');
    act(() => result.current.record());
    await flush();
    expect(result.current.error).toBe('Could not save audio sync.');
  });

  it('assigns new markers to bound slides and handles missing items and no-op bindings', async () => {
    fixture.schedules = [schedule([marker('existing', 1000, 'slide-2')], lyric, true)];
    const { result, rerender } = renderHook(useAudioSync);
    act(() => result.current.setItemRef(lyric));
    await flush();
    expect(fixture.save).not.toHaveBeenCalled();
    fixture.time = 2;
    act(() => result.current.record());
    expect(result.current.markers.map((entry) => entry.slideId)).toEqual(['slide-2', 'slide-2']);
    act(() => result.current.setEnabled(false));
    expect(result.current.enabled).toBe(false);
    act(() => result.current.setItemRef({ type: 'lyric', id: 'missing' }));
    expect(result.current.markers.map((entry) => entry.slideId)).toEqual([null, null]);
    fixture.time = 3;
    act(() => result.current.record());
    expect(result.current.markers[2].slideId).toBeNull();
    await flush();
    rerender();
    expect(result.current.error).toBeNull();
  });

  it('ignores a failed write for the previous asset and retries a failed draft without duplicating markers', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, no) => { reject = no; });
    fixture.save.mockImplementationOnce(() => pending);
    const { result, rerender } = renderHook(useAudioSync);
    fixture.time = 1;
    act(() => result.current.record());
    await flush();
    fixture.asset = 'audio-b';
    rerender();
    await act(async () => reject(new Error('old asset failed')));
    expect(result.current.error).toBeNull();
    fixture.save.mockRejectedValueOnce(new Error('new asset failed'));
    act(() => result.current.record());
    await flush();
    expect(result.current.error).toBe('new asset failed');
    act(() => result.current.record());
    await flush();
    expect(result.current.error).toBeNull();
    expect(result.current.markers).toHaveLength(1);
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'audio:audio-b' }));
  });

});
