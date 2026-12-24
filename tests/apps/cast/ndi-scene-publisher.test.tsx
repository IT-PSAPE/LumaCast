// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_VIDEO_NODE_ID, type BindingValue, type RenderScene } from '@lumacast/composition';
import { decodeNdiGpuSceneSnapshot } from '@lumacast/protocol';
import { useNdiGpuScenePublisher } from '../../../apps/cast/renderer/features/playback/ndi-gpu-scene-publisher';
import {
  claimNdiTakeCorrelation, hasPendingNdiTakeCorrelation, noteNdiTakeCorrelation, resetNdiTakeCorrelationsForTest,
} from '../../../apps/cast/renderer/utils/ndi-take-correlation';

const bridge = vi.hoisted(() => ({
  publish: vi.fn(), release: vi.fn(), unsubscribe: vi.fn(),
  video: null as { currentTime: number; paused: boolean; ended: boolean; loop: boolean; playbackRate: number } | null,
  clockSubscribe: vi.fn(), clockUnsubscribe: vi.fn(),
}));
vi.mock('@lumacast/canvas', () => ({ getLayerVideoElement: () => bridge.video }));
vi.mock('../../../apps/cast/renderer/rendering/scene-video-sessions', () => ({ collectSceneVideoSessions: () => [] }));
vi.mock('../../../apps/cast/renderer/rendering/scene-video-playback', () => ({
  getProgramSceneVideoClocks: () => [],
  subscribeToProgramSceneVideoClockChanges: (callback: () => void) => { bridge.clockSubscribe(callback); return bridge.clockUnsubscribe; },
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({
  castApi: { onNdiFrameReleased: (callback: unknown) => { bridge.release(callback); return bridge.unsubscribe; }, publishNdiGpuScene: bridge.publish },
}));

const binding = {} as BindingValue;
function scene(id = 'slide-a', withVideo = false): RenderScene {
  return { slide: { id }, nodes: withVideo ? [{ element: { id: LAYER_VIDEO_NODE_ID, type: 'video', payload: { src: 'video.mp4' } } }] : [] } as unknown as RenderScene;
}
function release(attemptId: string, name = 'audience', accepted = true) {
  const callback = bridge.release.mock.lastCall?.[0] as (release: { name: string; accepted: boolean; attemptId: string }) => void;
  callback({ name, accepted, attemptId });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  bridge.video = null;
  resetNdiTakeCorrelationsForTest();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('NDI scene publication', () => {
  it('publishes a video source before decoding and updates playback and clock changes', () => {
    const current = scene('slide-a', true);
    const { rerender, unmount } = renderHook(({ enabled }: { enabled: boolean }) =>
      useNdiGpuScenePublisher('audience', 'program', enabled, current, binding, 'entry:a'), { initialProps: { enabled: false } });
    expect(bridge.publish).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(bridge.publish).toHaveBeenLastCalledWith(expect.objectContaining({
      surface: 'program', scene: current, layerVideo: expect.objectContaining({ src: 'video.mp4', playing: false, currentTime: 0 }),
      authoredVideoClocks: [],
    }));
    bridge.video = { currentTime: 12, paused: false, ended: false, loop: true, playbackRate: 1.5 };
    act(() => vi.advanceTimersByTime(100));
    expect(bridge.publish).toHaveBeenLastCalledWith(expect.objectContaining({
      layerVideo: expect.objectContaining({ currentTime: 12, playing: true, loop: true, playbackRate: 1.5 }),
    }));
    const clockChanged = bridge.clockSubscribe.mock.lastCall?.[0] as () => void;
    act(clockChanged);
    expect(bridge.publish).toHaveBeenCalledTimes(3);
    rerender({ enabled: false });
    expect(bridge.clockUnsubscribe).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(500));
    expect(bridge.publish).toHaveBeenCalledTimes(3);
    unmount();
    expect(bridge.unsubscribe).toHaveBeenCalledOnce();
  });

  it('tells the output window which pictures to keep ready', () => {
    const current = { ...scene(), width: 1920, height: 1080 };
    const timed = { currentSlideText: null, nextSlideText: null, slideNotes: null, stageMessage: '', timerReadings: {} } as unknown as BindingValue;
    const { rerender } = renderHook(({ images }: { images: string[] }) =>
      useNdiGpuScenePublisher('audience', 'program', true, current, timed, 'entry:a', images), { initialProps: { images: ['lower.png'] } });
    const published = () => decodeNdiGpuSceneSnapshot(bridge.publish.mock.lastCall?.[0])?.standbyImages;
    expect(published()).toEqual(['lower.png']);
    rerender({ images: ['title.png', 'lower.png'] });
    expect(published()).toEqual(['title.png', 'lower.png']);
    rerender({ images: [] });
    expect(bridge.publish.mock.lastCall?.[0]).not.toHaveProperty('standbyImages');
    expect(decodeNdiGpuSceneSnapshot({ ...bridge.publish.mock.lastCall?.[0], standbyImages: [1] })).toBeNull();
  });

  it('consumes take correlation only for an accepted frame of the current output scope', () => {
    const sequence = noteNdiTakeCorrelation({ kind: 'take', slideId: 'slide-a', outputScopeKey: 'entry:a' });
    const a = scene();
    const b = scene('slide-b');
    const { rerender } = renderHook(({ current, scope }: { current: RenderScene; scope: string }) =>
      useNdiGpuScenePublisher('audience', 'program', true, current, binding, scope), { initialProps: { current: a, scope: 'entry:a' } });
    const snapshot = bridge.publish.mock.lastCall?.[0] as { revisionId: string; telemetry: { takeSequenceId: number } };
    expect(snapshot.telemetry.takeSequenceId).toBe(sequence);
    act(() => { release(snapshot.revisionId + ':1', 'stage'); release(snapshot.revisionId + ':1', 'audience', false); });
    expect(claimNdiTakeCorrelation('audience', 'slide-a', 'entry:a')).not.toBeNull();
    rerender({ current: b, scope: 'entry:b' });
    act(() => release(snapshot.revisionId + ':1'));
    expect(hasPendingNdiTakeCorrelation('audience', 'slide-a', 'entry:a')).toBe(true);
    rerender({ current: a, scope: 'entry:a' });
    const latest = bridge.publish.mock.lastCall?.[0] as { revisionId: string };
    act(() => release(latest.revisionId + ':2'));
    expect(hasPendingNdiTakeCorrelation('audience', 'slide-a', 'entry:a')).toBe(false);
    expect(hasPendingNdiTakeCorrelation('stage', 'slide-a', 'entry:a')).toBe(true);
  });

  it('publishes stage without Program clocks and keeps pending takes retrying', () => {
    noteNdiTakeCorrelation({ kind: 'take', slideId: 'slide-a', outputScopeKey: 'entry:a' });
    renderHook(() => useNdiGpuScenePublisher('stage', 'stage', true, scene(), binding, 'entry:a'));
    expect(bridge.clockSubscribe).not.toHaveBeenCalled();
    const first = bridge.publish.mock.lastCall?.[0] as { revisionId: string; authoredVideoClocks?: unknown };
    expect(first.authoredVideoClocks).toBeUndefined();
    act(() => vi.advanceTimersByTime(100));
    expect(bridge.publish).toHaveBeenCalledTimes(2);
    act(() => release(first.revisionId + ':1', 'stage'));
    act(() => vi.advanceTimersByTime(500));
    expect(bridge.publish).toHaveBeenCalledTimes(2);
  });
});
