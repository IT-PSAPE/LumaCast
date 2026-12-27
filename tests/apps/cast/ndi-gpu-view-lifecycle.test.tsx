// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NdiGpuSceneSnapshot } from '@lumacast/protocol';
import { NdiGpuView, synchronizeLayerVideo } from '../../../apps/cast/renderer/output/ndi-gpu-view';

const bridge = vi.hoisted(() => ({
  stage: vi.fn(), standby: vi.fn(), playback: vi.fn(), retain: vi.fn(), retry: vi.fn(), release: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), ready: vi.fn(), remove: vi.fn(), onScene: vi.fn(),
  video: null as HTMLVideoElement | null,
}));
vi.mock('@lumacast/canvas', () => ({
  BindingProvider: ({ children }: { children: ReactNode }) => children,
  SceneOutputStage: (props: unknown) => { bridge.stage(props); return <div data-testid="stage" />; },
  retainVideoSource: (...args: unknown[]) => { bridge.retain(...args); return { release: bridge.release }; },
  getLayerVideoElement: () => bridge.video,
  retryLayerVideo: bridge.retry,
  useImageStandby: bridge.standby,
  subscribeToVideoPool: (callback: unknown) => { bridge.subscribe(callback); return bridge.unsubscribe; },
}));
vi.mock('../../../apps/cast/renderer/rendering/scene-video-playback', () => ({
  SceneVideoPlayback: ({ children, ...props }: { children: ReactNode }) => { bridge.playback(props); return children; },
}));

function video() {
  const element = document.createElement('video');
  let paused = true;
  Object.defineProperties(element, {
    readyState: { configurable: true, value: HTMLMediaElement.HAVE_METADATA },
    duration: { configurable: true, value: 30 },
    paused: { configurable: true, get: () => paused },
  });
  vi.spyOn(element, 'play').mockImplementation(async () => { paused = false; });
  vi.spyOn(element, 'pause').mockImplementation(() => { paused = true; });
  return element;
}
const clock = { src: 'clip.mp4', currentTime: 4, playing: true, loop: true, playbackRate: 2, observedAtMs: 1000 };
function snapshot(revisionId = 'rev-1'): NdiGpuSceneSnapshot {
  return { name: 'audience', surface: 'program', revisionId, scene: {} as NdiGpuSceneSnapshot['scene'], binding: {} as NdiGpuSceneSnapshot['binding'], layerVideo: clock };
}
beforeEach(() => {
  vi.clearAllMocks();
  bridge.video = null;
  vi.stubGlobal('ndiGpuApi', {
    onScene: (callback: unknown) => { bridge.onScene(callback); return bridge.remove; }, ready: bridge.ready,
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('NDI output window', () => {
  it('projects layer video clocks, waits for metadata, and honors paused playback', () => {
    const element = video();
    Object.defineProperty(element, 'readyState', { configurable: true, value: 0 });
    expect(synchronizeLayerVideo(element, clock, 2000)).toBe(false);
    expect(element.play).not.toHaveBeenCalled();
    Object.defineProperty(element, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_METADATA });
    expect(synchronizeLayerVideo(element, clock, 2000)).toBe(true);
    expect(element.currentTime).toBe(6);
    expect(element.playbackRate).toBe(2);
    expect(element.loop).toBe(true);
    expect(element.play).toHaveBeenCalledOnce();
    expect(synchronizeLayerVideo(element, { ...clock, playing: false, currentTime: 6 }, 3000)).toBe(false);
    expect(element.pause).toHaveBeenCalledOnce();
    element.currentTime = 29.99;
    expect(synchronizeLayerVideo(element, { ...clock, currentTime: 0.02, observedAtMs: 2000 }, 2000)).toBe(false);
    expect(element.currentTime).toBe(29.99);
  });

  it('keeps the pictures of the next overlays ready in its own image cache', () => {
    render(<NdiGpuView />);
    const onScene = bridge.onScene.mock.lastCall?.[0] as (scene: NdiGpuSceneSnapshot) => void;
    act(() => onScene({ ...snapshot(), standbyImages: ['lower.png'] }));
    expect(bridge.standby).toHaveBeenLastCalledWith(['lower.png']);
    act(() => onScene(snapshot('rev-2')));
    expect(bridge.standby).toHaveBeenLastCalledWith([]);
  });

  it('reads a video again when Program starts to play it, as it may have been unreadable before', () => {
    render(<NdiGpuView />);
    const onScene = bridge.onScene.mock.lastCall?.[0] as (scene: NdiGpuSceneSnapshot) => void;
    act(() => onScene({ ...snapshot(), layerVideo: { ...clock, playing: false } }));
    expect(bridge.retry).not.toHaveBeenCalled();
    act(() => onScene({ ...snapshot('rev-2'), layerVideo: { ...clock, playing: true } }));
    act(() => onScene({ ...snapshot('rev-3'), layerVideo: { ...clock, playing: true, currentTime: 9 } }));
    expect(bridge.retry).toHaveBeenCalledExactlyOnceWith('clip.mp4');
  });

  it('retains sources across clock updates, redraws after seeks, and releases on shutdown', () => {
    const view = render(<NdiGpuView />);
    expect(view.queryByTestId('stage')).toBeNull();
    expect(bridge.ready).toHaveBeenCalledWith();
    const onScene = bridge.onScene.mock.lastCall?.[0] as (scene: NdiGpuSceneSnapshot) => void;
    const initial = snapshot();
    act(() => onScene(initial));
    expect(bridge.retain).toHaveBeenCalledWith('clip.mp4', { autoplay: false, muted: true, loop: true, playbackRate: 2 });
    const element = video();
    bridge.video = element;
    const changed = bridge.subscribe.mock.lastCall?.[0] as () => void;
    act(changed);
    expect(element.play).toHaveBeenCalledOnce();
    const update = { ...initial, scene: {} as NdiGpuSceneSnapshot['scene'], layerVideo: { ...clock, currentTime: 9 } };
    act(() => onScene(update));
    expect(bridge.retain).toHaveBeenCalledTimes(1);
    expect(bridge.stage.mock.lastCall?.[0]).toMatchObject({ scene: initial.scene, surface: 'ndi-show' });
    fireEvent(element, new Event('seeked'));
    expect(bridge.stage.mock.lastCall?.[0]).toMatchObject({ redrawVersion: 1 });
    const onDraw = (bridge.stage.mock.lastCall?.[0] as { onDraw: () => void }).onDraw;
    onDraw();
    expect(bridge.ready).toHaveBeenLastCalledWith('rev-1');
    act(() => { window.innerWidth = 800; window.innerHeight = 600; fireEvent(window, new Event('resize')); });
    expect(bridge.stage.mock.lastCall?.[0]).toMatchObject({ width: 800, height: 600 });
    act(() => onScene({ ...snapshot('rev-2'), surface: 'stage', layerVideo: null }));
    expect(bridge.release).toHaveBeenCalledOnce();
    expect(bridge.stage.mock.lastCall?.[0]).toMatchObject({ surface: 'ndi-stage' });
    view.unmount();
    expect(bridge.remove).toHaveBeenCalledOnce();
    expect(bridge.unsubscribe).toHaveBeenCalled();
  });
});
