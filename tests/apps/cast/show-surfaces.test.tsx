// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import { ProgramModeHeader } from '../../../apps/cast/renderer/features/playback/program-mode-header';
import { SurfacesArea } from '../../../apps/cast/renderer/features/playback/surfaces-area';
import { ProgramVideoBoundary } from '../../../apps/cast/renderer/features/playback/program-video-boundary';
import { ShowFeedOutput } from '../../../apps/cast/renderer/features/playback/show-feed';
import { useStageScene, useLiveBindingValue, useProgramBindingValue } from '../../../apps/cast/renderer/features/playback/use-stage-scene';
import { useOutputChannelsStore } from '../../../apps/cast/renderer/contexts/output-channels/output-channels-store';
import type { RenderScene } from '@lumacast/composition';
import type { OutputChannel } from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const fixture = vi.hoisted(() => ({
  program: { slide: { background: { type: 'color', color: 'black' } }, nodes: [{ id: 'slide', element: { payload: {} } }, { id: 'overlay::0::text', element: { payload: {} } }], width: 1920, height: 1080 },
  preview: { slide: {}, nodes: [], width: 1920, height: 1080 },
  stageId: null as string | null,
  stages: new Map<string, object>(),
  live: null as null | { notes: string },
  next: null as null | { notes: string },
  elements: [] as object[],
  programBinding: { currentSlideText: 'Program text', nextSlideText: null, slideNotes: 'Program notes' },
  readings: { timer: { seconds: 12 } },
  alpha: false,
  audio: vi.fn(),
  retain: vi.fn(),
  display: vi.fn(),
}));
vi.mock('@lumacast/canvas', async () => {
  const { createElement, Fragment } = await import('react');
  return {
    ...await import('../../../packages/canvas/src/scene-video-resources'),
    BindingProvider: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
    SceneOutputStage: ({ scene, surface, redrawVersion, onFrame }: { onFrame: (canvas: HTMLCanvasElement) => void; scene: { nodes: { id: string }[] }; surface: string; redrawVersion: number }) =>
      createElement('canvas', { ref: (element: HTMLCanvasElement | null) => { if (element) onFrame(element); }, 'data-surface': surface, 'data-nodes': scene.nodes.map((node) => node.id).join(','), 'data-repaint': redrawVersion }),
  };
});
vi.mock('../../../apps/cast/renderer/rendering/scene-render-stage', async () => {
  const { createElement } = await import('react');
  return { SceneRenderStage: ({ surface, fixedViewport, ndiCaptureSource }: { surface: string; fixedViewport?: object; ndiCaptureSource?: string }) =>
    createElement('div', { 'data-testid': `scene-${surface}`, 'data-fixed': JSON.stringify(fixedViewport ?? null), 'data-source': ndiCaptureSource }) };
});
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useProgramScene: () => fixture.program,
  useShowScene: () => fixture.preview,
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/scene-contexts', () => ({
  useProgramSlideBinding: () => fixture.programBinding,
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useStagePlayback: () => ({ currentStageId: fixture.stageId }),
  useProgramOverlayPlayback: () => ({ activeOverlays: [] }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ stagesById: fixture.stages }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => new Map() }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({ liveSlide: fixture.live, liveElements: fixture.elements, nextLiveSlide: fixture.next, nextLiveElements: [] }),
}));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => ({ readings: fixture.readings }) }));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ currentOutputItemRef: null }) }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({ state: { outputConfigs: { audience: { withAlpha: fixture.alpha }, stage: { withAlpha: fixture.alpha } } } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/output-channels', async () => ({
  ...await import('../../../apps/cast/renderer/contexts/output-channels/output-channels'),
  ...await import('../../../apps/cast/renderer/contexts/output-channels/output-channels-store'),
  useDisplayOutput: (...args: unknown[]) => fixture.display(...args),
}));
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  openProgramAudioFeed: (onUnavailable: () => void) => fixture.audio(onUnavailable),
  retainNdiAudioElement: (...args: unknown[]) => fixture.retain(...args),
}));
vi.mock('../../../apps/cast/renderer/rendering/scene-video-playback', async () => {
  const { createElement } = await import('react');
  return { SceneVideoPlayback: ({ audible, retainAudioElement, children }: { audible: boolean; retainAudioElement: unknown; children: ReactNode }) =>
    createElement('div', { 'data-testid': 'video-boundary', 'data-audible': String(audible) },
      children,
      createElement('button', { onClick: () => (retainAudioElement as (video: HTMLVideoElement, connected: () => void) => void)(document.createElement('video'), () => {}) }, 'Retain video')) };
});

function ModeControls() {
  const { actions } = useWorkbench();
  return <><button onClick={() => actions.setWorkbenchMode('stream')}>Stream mode</button>
    <button onClick={() => actions.setWorkbenchMode('item-editor')}>Edit mode</button></>;
}

class TestStream {
  constructor(private tracks: MediaStreamTrack[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
}
const videoTrack = { kind: 'video', stop: vi.fn() } as unknown as MediaStreamTrack;
const audioTrack = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack;
const channel: OutputChannel = { id: 'feed', name: 'Feed', input: 'show-program', hiddenLayers: [], destination: { kind: 'stream' }, autoStart: false };
let capture: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  fixture.stageId = null;
  fixture.stages.clear();
  fixture.live = null;
  fixture.next = null;
  fixture.elements = [];
  fixture.alpha = false;
  fixture.audio.mockReset();
  fixture.retain.mockReset();
  fixture.display.mockReset();
  capture = vi.fn(() => new TestStream([videoTrack]));
  vi.stubGlobal('MediaStream', TestStream);
  Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', { configurable: true, value: capture });
});
afterEach(() => {
  cleanup();
  useOutputChannelsStore.getState().setStreamFeed('feed', null);
  useOutputChannelsStore.getState().report('feed', null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('show surfaces', () => {
  it('switches feed layouts and picks surfaces while controlling program audio visibility', async () => {
    render(<WorkbenchProvider><ProgramModeHeader /><SurfacesArea /><ProgramVideoBoundary><span>Playback</span></ProgramVideoBoundary><ModeControls /></WorkbenchProvider>);
    expect(await screen.findByTestId('scene-show')).toBeTruthy();
    expect(screen.getByTestId('scene-show').getAttribute('data-source')).toBe('audience');
    expect(screen.getByTestId('video-boundary').getAttribute('data-audible')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Retain video' }));
    expect(fixture.retain).toHaveBeenCalledWith(expect.any(HTMLVideoElement), { onCaptureConnected: expect.any(Function) });
    fireEvent.click(screen.getByRole('button', { name: 'Program' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    expect(await screen.findByTestId('scene-monitor')).toBeTruthy();
    expect(screen.getByTestId('video-boundary').getAttribute('data-audible')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Stage' }));
    expect((await screen.findByTestId('scene-stage')).getAttribute('data-source')).toBe('stage');
    fixture.alpha = true;
    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    const previewStage = await screen.findByTestId('scene-monitor');
    expect(previewStage.parentElement?.parentElement?.querySelector('[class*="repeating-conic-gradient"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Stage' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stacked feeds' }));
    expect(await screen.findByTestId('scene-show')).toBeTruthy();
    expect(screen.getByTestId('scene-monitor')).toBeTruthy();
    expect(screen.getByTestId('scene-stage')).toBeTruthy();
    expect(screen.getByTestId('video-boundary').getAttribute('data-audible')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Feed grid' }));
    expect(screen.getByText('Program')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Single feed' }));
    expect(await screen.findByTestId('scene-stage')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Feed grid' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit mode' }));
    expect(screen.getByTestId('video-boundary').getAttribute('data-audible')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Stream mode' }));
    expect(screen.getByTestId('video-boundary').getAttribute('data-audible')).toBe('true');
  }, 20000);

  it('projects selected stage geometry and live slide bindings, including missing stages', () => {
    const stage = { id: 'stage', width: 900, height: 500, background: { type: 'color', color: '#fff' }, elements: [] };
    const timed = { nodes: [{ element: { payload: { binding: { kind: 'timer', timerId: 'timer' } } } }] } as unknown as RenderScene;
    const hooks = renderHook(() => {
      const scene = useStageScene();
      return { scene, live: useLiveBindingValue(timed), program: useProgramBindingValue(timed) };
    });
    expect(hooks.result.current.live).toMatchObject({ currentSlideText: null, nextSlideText: null, slideNotes: null, timerReadings: fixture.readings });
    expect(hooks.result.current.program).toMatchObject({ ...fixture.programBinding, timerReadings: fixture.readings });
    fixture.stageId = 'stage';
    fixture.stages.set('stage', stage);
    fixture.live = { notes: 'Live notes' };
    fixture.next = { notes: 'Next notes' };
    hooks.rerender();
    expect(hooks.result.current.scene).toMatchObject({ width: 900, height: 500, slide: { id: 'stage' } });
    expect(hooks.result.current.live).toMatchObject({ currentSlideText: '', nextSlideText: '', slideNotes: 'Live notes' });
    fixture.stages.set('stage', { ...stage, background: null });
    hooks.rerender();
    expect(hooks.result.current.scene.slide.background).toBeNull();
    fixture.stageId = 'missing';
    hooks.rerender();
    expect(hooks.result.current.scene.width).not.toBe(900);
  });

  it('publishes program picture and audio, filters layers, repaints stills and releases resources', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    fixture.audio.mockResolvedValue({ stream: new TestStream([audioTrack]), close });
    const view = render(<ShowFeedOutput channel={{ ...channel, hiddenLayers: ['overlays'] }} />);
    const canvas = view.container.querySelector('canvas')!;
    expect(canvas.getAttribute('data-surface')).toBe('show');
    expect(canvas.getAttribute('data-nodes')).toBe('slide');
    expect(capture).toHaveBeenCalledWith();
    await act(async () => {});
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack, audioTrack]);
    expect(useOutputChannelsStore.getState().reports.feed).toEqual({ kind: 'live' });
    act(() => vi.advanceTimersByTime(1000));
    expect(canvas.getAttribute('data-repaint')).toBe('1');
    view.unmount();
    expect(videoTrack.stop).toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed).toBeUndefined();
    expect(useOutputChannelsStore.getState().reports.feed).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports unavailable program sound, retries and recovers without replacing the picture on each failure', async () => {
    vi.useFakeTimers();
    const closeEmpty = vi.fn();
    const close = vi.fn();
    fixture.audio
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('Audio device failed'))
      .mockResolvedValueOnce({ stream: new TestStream([]), close: closeEmpty })
      .mockResolvedValueOnce({ stream: new TestStream([audioTrack]), close })
      .mockResolvedValueOnce(null);

    const view = render(<ShowFeedOutput channel={channel} />);
    await act(async () => {});
    const pictureOnly = useOutputChannelsStore.getState().streamFeeds.feed;
    expect(pictureOnly.getTracks()).toEqual([videoTrack]);
    expect(useOutputChannelsStore.getState().reports.feed).toEqual({
      kind: 'unavailable', message: 'The picture is live, but program audio is unavailable. Retrying automatically.',
    });
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(useOutputChannelsStore.getState().streamFeeds.feed).toBe(pictureOnly);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(closeEmpty).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed).toBe(pictureOnly);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack, audioTrack]);
    expect(useOutputChannelsStore.getState().reports.feed).toEqual({ kind: 'live' });

    act(() => audioTrack.dispatchEvent(new Event('ended')));
    expect(close).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack]);
    expect(useOutputChannelsStore.getState().reports.feed.kind).toBe('unavailable');
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(fixture.audio).toHaveBeenCalledTimes(4);
  });

  it('drops an invalidated live audio feed and waits before retrying', async () => {
    vi.useFakeTimers();
    const firstClose = vi.fn();
    const nextClose = vi.fn();
    const replacementTrack = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack;
    fixture.audio
      .mockResolvedValueOnce({ stream: new TestStream([audioTrack]), close: firstClose })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ stream: new TestStream([replacementTrack]), close: nextClose });
    const view = render(<ShowFeedOutput channel={channel} />);
    await act(async () => {});
    const unavailable = fixture.audio.mock.calls[0]?.[0] as () => void;
    act(unavailable);
    expect(firstClose).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack]);
    expect(useOutputChannelsStore.getState().reports.feed.kind).toBe('unavailable');
    await act(async () => { vi.advanceTimersByTime(4999); });
    expect(fixture.audio).toHaveBeenCalledOnce();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(fixture.audio).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack, replacementTrack]);
    expect(useOutputChannelsStore.getState().reports.feed.kind).toBe('live');
    act(unavailable);
    expect(nextClose).not.toHaveBeenCalled();
    view.unmount();
    expect(nextClose).toHaveBeenCalledOnce();
    act(unavailable);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('discards audio invalidated before its opening promise settles', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    fixture.audio.mockImplementationOnce((onUnavailable: () => void) => {
      onUnavailable();
      return Promise.resolve({ stream: new TestStream([audioTrack]), close });
    });
    fixture.audio.mockResolvedValueOnce(null);
    const view = render(<ShowFeedOutput channel={channel} />);
    await act(async () => {});
    expect(close).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack]);
    expect(useOutputChannelsStore.getState().reports.feed.kind).toBe('unavailable');
    await act(async () => { vi.advanceTimersByTime(4999); });
    expect(fixture.audio).toHaveBeenCalledOnce();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps preview and stage feeds silent and closes audio that arrives after unmount', async () => {
    let resolveAudio!: (value: { stream: TestStream; close: () => void }) => void;
    fixture.audio.mockReturnValue(new Promise((resolve) => { resolveAudio = resolve; }));
    const program = render(<ShowFeedOutput channel={channel} />);
    program.unmount();
    const close = vi.fn();
    await act(async () => resolveAudio({ stream: new TestStream([audioTrack]), close }));
    expect(close).toHaveBeenCalledOnce();
    expect(useOutputChannelsStore.getState().streamFeeds.feed).toBeUndefined();
    const preview = render(<ShowFeedOutput channel={{ ...channel, input: 'show-preview' }} />);
    expect(preview.container.querySelector('canvas')?.getAttribute('data-surface')).toBe('monitor');
    expect(useOutputChannelsStore.getState().streamFeeds.feed.getTracks()).toEqual([videoTrack]);
    preview.unmount();
    capture.mockClear();
    const stage = render(<ShowFeedOutput channel={{ ...channel, input: 'show-stage', destination: { kind: 'display', displayId: 'x', displayName: null } }} />);
    expect(stage.container.querySelector('canvas')?.getAttribute('data-surface')).toBe('stage');
    expect(useOutputChannelsStore.getState().streamFeeds.feed).toBeUndefined();
    expect(fixture.audio).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
    const [, ref, subscribe] = fixture.display.mock.lastCall!;
    const canvas = stage.container.querySelector('canvas');
    expect(ref.current).toBe(canvas);
    const draw = vi.fn();
    const unsubscribe = subscribe(canvas, draw);
    stage.rerender(<ShowFeedOutput channel={{ ...channel, input: 'show-stage', destination: { kind: 'display', displayId: 'x', displayName: null } }} />);
    expect(draw).toHaveBeenCalled();
    unsubscribe();
    stage.unmount();
  });
});
