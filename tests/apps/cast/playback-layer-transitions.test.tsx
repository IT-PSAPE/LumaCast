// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import type { ActiveOverlayEntry } from '@lumacast/playback';
import { useLayerPlayback } from '../../../apps/cast/renderer/contexts/playback/use-layer-playback';
import {
  buildOverlayPlaybackSnapshot, overlayEntriesEqual, overlayMembershipEntriesEqual,
  overlayPlaybackSnapshotsEqual, overlayRenderLayersEqual,
} from '../../../apps/cast/renderer/contexts/playback/overlay-playback-snapshot';
import { renderingElement } from './fixtures/rendering-scenes';

const pictures = vi.hoisted(() => ({ settled: new Set<string>(), waiting: new Map<() => void, readonly string[]>() }));
vi.mock('@lumacast/canvas', async (original) => ({
  ...await original<object>(),
  areImagesSettled: (sources: readonly string[]) => sources.every((src) => pictures.settled.has(src)),
  whenImagesSettle: (sources: readonly string[], onSettled: () => void) => {
    pictures.waiting.set(onSettled, sources);
    return () => { pictures.waiting.delete(onSettled); };
  },
}));
function settle(...sources: string[]) {
  for (const src of sources) pictures.settled.add(src);
  act(() => pictures.waiting.forEach((needed, onSettled) => { if (needed.every((src) => pictures.settled.has(src))) onSettled(); }));
}

const image: MediaAsset = {
  id: 'image', name: 'Backdrop', type: 'image', src: '/image', width: null, height: null,
  duration: null, codec: null, order: 0, createdAt: '', updatedAt: '',
};
const video: MediaAsset = { ...image, id: 'video', name: 'Loop', type: 'video', src: '/video' };
const overlay: Overlay = {
  id: 'overlay', name: 'Logo', slideId: 'slide', enabled: true, order: 0, elements: [],
  animation: { kind: 'dissolve', durationMs: 100, autoClearDurationMs: 200 }, createdAt: '', updatedAt: '',
};
const other: Overlay = { ...overlay, id: 'other', name: 'Caption', animation: { kind: 'none', durationMs: 0 } };
const media = new Map([[image.id, image], [video.id, video]]);
const overlays = new Map([[overlay.id, overlay], [other.id, other]]);
const status = vi.fn();
const record = vi.fn();
const clearOutput = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 33));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  pictures.settled.clear();
  pictures.waiting.clear();
  status.mockClear();
  record.mockClear();
  clearOutput.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function advanceFrames(count: number) {
  for (let index = 0; index < count; index++) act(() => vi.advanceTimersByTime(33));
}

function renderLayers() {
  return renderHook(({ mediaById, overlaysById, output, version }) => useLayerPlayback({
    setStatusText: status, record, clearOutputItem: clearOutput,
    currentOutputItemRef: output, outputArmVersion: version, mediaAssetsById: mediaById, overlaysById,
  }), { initialProps: { mediaById: media, overlaysById: overlays, output: null as object | null, version: 0 } });
}

describe('presentation layers', () => {
  it('routes assets, clears individual layers and restores content on a new take', () => {
    const hook = renderLayers();
    act(() => {
      hook.result.current.mediaLayer.setMediaLayerAsset('missing');
      hook.result.current.mediaLayer.setMediaLayerAsset('image');
      hook.result.current.mediaLayer.setMediaLayerAsset('video');
    });
    expect(hook.result.current.mediaLayer).toMatchObject({
      mediaLayerAsset: image, mediaLayerAssetId: 'image', videoLayerAsset: video, videoLayerAssetId: 'video',
    });
    expect(record).toHaveBeenCalledWith('layer', 'Media layer set', { assetId: 'image', name: 'Backdrop', type: 'image' });
    expect(record).toHaveBeenCalledWith('layer', 'Video layer set', { assetId: 'video', name: 'Loop' });
    act(() => hook.result.current.layerActions.clearLayer('content'));
    expect(hook.result.current.contentLayerVisible).toBe(false);
    expect(clearOutput).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith('Content layer cleared');
    hook.rerender({ mediaById: media, overlaysById: overlays, output: { id: 'slide' }, version: 1 });
    expect(hook.result.current.contentLayerVisible).toBe(true);
    act(() => hook.result.current.layerActions.clearLayer('media'));
    expect(hook.result.current.mediaLayer.mediaLayerAsset).toBeNull();
    expect(hook.result.current.mediaLayer.videoLayerAsset).toBe(video);
    act(() => hook.result.current.layerActions.clearLayer('video'));
    expect(hook.result.current.mediaLayer.videoLayerAsset).toBeNull();
    act(() => hook.result.current.layerActions.showContentLayer());
    hook.rerender({ mediaById: media, overlaysById: overlays, output: null, version: 2 });
    act(() => {
      hook.result.current.mediaLayer.setMediaLayerAsset('image');
      hook.result.current.mediaLayer.setMediaLayerAsset('video');
    });
    hook.rerender({ mediaById: new Map(), overlaysById: overlays, output: null, version: 2 });
    expect(hook.result.current.mediaLayer).toMatchObject({ mediaLayerAssetId: null, videoLayerAssetId: null });
  });

  it('animates overlays, preserves membership across frames, and clears on schedule', () => {
    const hook = renderLayers();
    act(() => hook.result.current.overlayLayer.activateOverlay('missing'));
    expect(hook.result.current.overlayLayer.activeOverlayIds).toEqual([]);
    act(() => hook.result.current.overlayLayer.activateOverlay('overlay'));
    expect(hook.result.current.activeOverlayPlayback[0]).toMatchObject({ state: 'entering', opacityMultiplier: 0, remainingAutoClearMs: 200 });
    const membership = hook.result.current.overlayLayer.activeOverlays;
    advanceFrames(2);
    expect(hook.result.current.overlayLayer.activeOverlays).toBe(membership);
    expect(hook.result.current.activeOverlayPlayback[0].opacityMultiplier).toBeCloseTo(0.66);
    advanceFrames(2);
    expect(hook.result.current.activeOverlayPlayback[0]).toMatchObject({ state: 'live', opacityMultiplier: 1 });
    act(() => vi.advanceTimersByTime(68));
    expect(hook.result.current.activeOverlayPlayback[0]).toMatchObject({ state: 'exiting', remainingAutoClearMs: null });
    advanceFrames(4);
    expect(hook.result.current.overlayLayer.activeOverlayIds).toEqual([]);
    expect(hook.result.current.activeOverlayPlayback).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('supports multiple, single, reactivation and clear plans while cancelling pending work', () => {
    const hook = renderLayers();
    act(() => {
      hook.result.current.overlayLayer.setOverlayMode('multiple');
      hook.result.current.overlayLayer.activateOverlay('overlay');
      hook.result.current.overlayLayer.activateOverlay('other');
    });
    expect(hook.result.current.overlayLayer.activeOverlayIds).toEqual(['overlay', 'other']);
    expect(status).toHaveBeenCalledWith('Overlay mode: multiple');
    act(() => hook.result.current.overlayLayer.setOverlayMode('single'));
    expect(hook.result.current.activeOverlayPlayback[0].state).toBe('exiting');
    act(() => hook.result.current.overlayLayer.activateOverlay('overlay'));
    expect(hook.result.current.activeOverlayPlayback.find((entry) => entry.overlayId === 'overlay')?.state).toBe('entering');
    act(() => hook.result.current.overlayLayer.clearOverlay('missing'));
    act(() => hook.result.current.overlayLayer.clearOverlay('overlay'));
    expect(hook.result.current.activeOverlayPlayback.find((entry) => entry.overlayId === 'overlay')?.state).toBe('exiting');
    expect(status).toHaveBeenCalledWith('Overlay cleared: Logo');
    act(() => hook.result.current.layerActions.clearLayer('overlay'));
    advanceFrames(5);
    expect(hook.result.current.activeOverlayPlayback).toEqual([]);
    act(() => {
      hook.result.current.overlayLayer.activateOverlay('other');
      hook.result.current.overlayLayer.clearAllOverlays();
    });
    expect(hook.result.current.activeOverlayPlayback).toEqual([]);
    act(() => {
      hook.result.current.mediaLayer.setMediaLayerAsset('image');
      hook.result.current.mediaLayer.setMediaLayerAsset('video');
      hook.result.current.overlayLayer.activateOverlay('overlay');
      hook.result.current.layerActions.clearAllLayers();
    });
    expect(hook.result.current).toMatchObject({ contentLayerVisible: false, mediaLayerAsset: null, videoLayerAsset: null });
    expect(hook.result.current.activeOverlayPlayback).toEqual([]);
    expect(status).toHaveBeenCalledWith('All layers cleared');
    expect(clearOutput).toHaveBeenCalled();
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reconciles overlays when project data changes', () => {
    const hook = renderLayers();
    act(() => hook.result.current.overlayLayer.activateOverlay('overlay'));
    const renamed = { ...overlay, name: 'Updated logo' };
    hook.rerender({ mediaById: media, overlaysById: new Map([[renamed.id, renamed]]), output: null, version: 0 });
    expect(hook.result.current.overlayLayer.activeOverlays[0].name).toBe('Updated logo');
    hook.rerender({ mediaById: media, overlaysById: new Map(), output: null, version: 0 });
    expect(hook.result.current.activeOverlayPlayback).toEqual([]);
    expect(hook.result.current.overlayLayer.activeOverlayIds).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('an overlay whose picture is not ready', () => {
  const lowerThird: Overlay = {
    ...overlay, id: 'lower', name: 'Lower third', elements: [renderingElement('picture', 'image', { src: '/lower' })],
  };
  const withPicture = new Map([...overlays, [lowerThird.id, lowerThird]]);
  const open = () => {
    const hook = renderLayers();
    hook.rerender({ mediaById: media, overlaysById: withPicture, output: null, version: 0 });
    return hook;
  };
  const shown = (hook: ReturnType<typeof open>) => (
    hook.result.current.activeOverlayPlayback.map(({ overlayId, state, opacityMultiplier }) => [overlayId, state, opacityMultiplier])
  );

  it('waits for it out of sight, keeps the previous overlay up, then plays its whole animation and full time', () => {
    const hook = open();
    act(() => hook.result.current.overlayLayer.activateOverlay('other'));
    act(() => hook.result.current.overlayLayer.activateOverlay('lower'));
    act(() => vi.advanceTimersByTime(700));
    expect(hook.result.current.overlayLayer.activeOverlayIds).toEqual(['other', 'lower']);
    expect(shown(hook)).toEqual([['other', 'live', 1], ['lower', 'entering', 0]]);
    settle('/lower');
    // Two frames in which the picture is drawn for the first time, still out of sight.
    advanceFrames(2);
    expect(shown(hook)).toEqual([['lower', 'entering', 0]]);
    expect(hook.result.current.activeOverlayPlayback[0].remainingAutoClearMs).toBe(200);
    advanceFrames(2);
    expect(hook.result.current.activeOverlayPlayback[0].opacityMultiplier).toBeCloseTo(0.66);
  });

  it('shows it without its picture after the longest wait', () => {
    const hook = open();
    act(() => hook.result.current.overlayLayer.activateOverlay('lower'));
    act(() => vi.advanceTimersByTime(1400));
    expect(shown(hook)).toEqual([['lower', 'entering', 0]]);
    act(() => vi.advanceTimersByTime(100));
    advanceFrames(4);
    expect(shown(hook)).toEqual([['lower', 'live', 1]]);
    settle('/lower');
    advanceFrames(2);
    expect(shown(hook)[0]?.[1]).not.toBe('entering');
  });

  it('is dropped when it is cleared first, and never waits for a picture that has loaded or failed', () => {
    const hook = open();
    act(() => hook.result.current.overlayLayer.activateOverlay('lower'));
    act(() => hook.result.current.overlayLayer.clearOverlay('lower'));
    expect(shown(hook)).toEqual([]);
    settle('/lower');
    advanceFrames(3);
    expect(shown(hook)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    act(() => hook.result.current.overlayLayer.activateOverlay('lower'));
    advanceFrames(2);
    expect(hook.result.current.activeOverlayPlayback[0].opacityMultiplier).toBeCloseTo(0.66);
  });
});

describe('overlay snapshots', () => {
  it('reuses unchanged data and detects changes to membership, animation and overlay identity', () => {
    const empty = { entries: [], membershipEntries: [], renderLayers: [] };
    const entry: ActiveOverlayEntry = {
      overlayId: 'overlay', state: 'entering', startedAt: 100, exitStartedAt: null,
      exitStartOpacity: 1, stackOrder: 0, autoClearAt: 300,
    };
    const snapshot = buildOverlayPlaybackSnapshot(empty, [entry], overlays, 120);
    expect(snapshot.renderLayers[0].opacityMultiplier).toBeCloseTo(0.2);
    const same = buildOverlayPlaybackSnapshot(snapshot, [{ ...entry }], overlays, 120);
    expect(same).toBe(snapshot);
    const frame = buildOverlayPlaybackSnapshot(snapshot, [entry], overlays, 150);
    expect(frame.entries).toBe(snapshot.entries);
    expect(frame.membershipEntries).toBe(snapshot.membershipEntries);
    expect(frame.renderLayers).not.toBe(snapshot.renderLayers);
    expect(overlayPlaybackSnapshotsEqual(snapshot, frame)).toBe(false);
    expect(overlayEntriesEqual([entry], [])).toBe(false);
    expect(overlayEntriesEqual([entry], [{ ...entry, autoClearAt: 400 }])).toBe(false);
    expect(overlayEntriesEqual([entry], [{ ...entry, exitStartOpacity: 0.4 }])).toBe(false);
    expect(overlayEntriesEqual([entry], [{ ...entry, exitStartedAt: 140 }])).toBe(false);
    expect(overlayEntriesEqual([entry], [{ ...entry, state: 'live' }])).toBe(false);
    expect(overlayMembershipEntriesEqual(snapshot.membershipEntries, [])).toBe(false);
    expect(overlayMembershipEntriesEqual(snapshot.membershipEntries, [{ overlayId: 'overlay', startedAt: 100, stackOrder: 1 }])).toBe(false);
    expect(overlayRenderLayersEqual(snapshot.renderLayers, [])).toBe(false);
    const replacement = buildOverlayPlaybackSnapshot(snapshot, [entry], new Map([['overlay', { ...overlay }]]), 120);
    expect(replacement.renderLayers).not.toBe(snapshot.renderLayers);
    expect(overlayRenderLayersEqual(snapshot.renderLayers, [{ ...snapshot.renderLayers[0], remainingAutoClearMs: null }])).toBe(false);
    expect(buildOverlayPlaybackSnapshot(snapshot, [entry], new Map(), 120).renderLayers).toEqual([]);
  });
});
