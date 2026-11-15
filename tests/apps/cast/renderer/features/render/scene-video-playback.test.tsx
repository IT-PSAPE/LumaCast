import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_PREVIEW_SLIDE, type SlideElement } from '@lumacast/composition';
import { buildRenderScene } from '../../../../../../apps/cast/renderer/rendering/build-render-scene';
import { getProgramSceneVideoClocks, SceneVideoPlayback, subscribeToProgramSceneVideoClockChanges } from '../../../../../../apps/cast/renderer/rendering/scene-video-playback';
import { collectSceneVideoSessions } from '../../../../../../apps/cast/renderer/rendering/scene-video-sessions';
import { useSceneVideoResource } from '../../../../../../packages/canvas/src/scene-video-resources';
import { buildVideoNodeClaimKey, warmVideoClaim } from '@lumacast/canvas';

const src = 'https://media.invalid/main.mp4';

function video(id: string, slideId: string, overrides: Partial<SlideElement['payload']> = {}): SlideElement {
  return {
    id, slideId, type: 'video', x: 0, y: 0, width: 200, height: 100, rotation: 0, opacity: 1,
    layer: 'content', zIndex: 1, createdAt: '', updatedAt: '',
    payload: { src, autoplay: true, muted: false, ...overrides },
  };
}

function group(id: string, slideId: string, children: SlideElement[], visible = true): SlideElement {
  return {
    ...video(id, slideId), type: 'group', payload: { children, visible },
  };
}

function scene(id: string, elements: SlideElement[] = [], background = false) {
  return buildRenderScene({ ...LAYER_PREVIEW_SLIDE, id, background: background ? { type: 'video', src, fit: 'contain', mediaAssetId: null } : null }, elements);
}

describe('authored scene video playback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(HTMLMediaElement.HAVE_CURRENT_DATA);
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
      return this.dataset.playing !== 'true';
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      this.dataset.playing = 'true';
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      this.dataset.playing = 'false';
    });
  });
  afterEach(() => {
    cleanup();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retains a paused same-source decoder and applies playback settings across slides', () => {
    let resource: HTMLMediaElement | undefined;
    function Consumer({ id }: { id: string }) {
      const media = useSceneVideoResource('show', id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLMediaElement : undefined;
      return null;
    }
    const warm = warmVideoClaim(buildVideoNodeClaimKey('show', 'a1'), src);
    function tree(id: string, nodeId: string | null, audible: boolean, playbackRate: number): ReactNode {
      return <StrictMode><SceneVideoPlayback scene={scene(id, nodeId ? [video(nodeId, id, { playbackRate })] : [])} surface="show" audible={audible}>
        <Consumer key={id} id={nodeId ?? 'missing'} />
      </SceneVideoPlayback></StrictMode>;
    }
    const view = render(tree('a', 'a1', true, 1));
    warm.release();
    const original = resource!;
    expect(original.paused).toBe(false);
    original.currentTime = 3.25;
    original.pause();

    const repeatedWarm = warmVideoClaim(buildVideoNodeClaimKey('show', 'a1'), src);
    view.rerender(tree('b', 'b1', false, 1.25));
    repeatedWarm.release();
    expect(resource).toBe(original);
    expect(original.currentTime).toBe(3.25);
    expect(original.paused).toBe(true);
    expect(original.muted).toBe(true);
    expect(original.playbackRate).toBe(1.25);

    void original.play();
    view.rerender(tree('c', null, true, 1));
    expect(resource).toBeUndefined();
    expect(original.paused).toBe(true);
    view.rerender(tree('a', 'a1', true, 1));
    expect(resource).toBeInstanceOf(HTMLMediaElement);
    expect(resource).not.toBe(original);
    expect(resource?.currentTime).toBe(0);
  });

  it('matches visible authored occurrences by original source and keeps backgrounds independent', () => {
    const collect = (id: string) => collectSceneVideoSessions(scene(id, [
      group(`${id}-hidden-group`, id, [video(`${id}-hidden-child`, id)], false),
      group(`${id}-visible-group`, id, [video(`${id}-visible-child`, id)]),
      video(`${id}-second`, id),
      video(`${id}-overlay`, '__overlay__'),
    ], true));
    const before = collect('a');
    const after = collect('b');
    expect(before.map(({ node }) => node?.id ?? null)).toEqual([null, 'a-visible-child', 'a-second']);
    expect(after.map(({ key }) => key)).toEqual(before.map(({ key }) => key));
    expect(new Set(after.map(({ key }) => key)).size).toBe(3);
    const different = collectSceneVideoSessions(scene('c', [video('c-video', 'c', { src: 'https://media.invalid/other.mp4' })]));
    expect(before.some(({ key }) => key === different[0]?.key)).toBe(false);
  });

  it('keeps the Program audio route across same-source takes and gates only its local monitor', () => {
    let resource: HTMLMediaElement | undefined;
    let retainedVideo: HTMLVideoElement | undefined;
    let captureReady: (() => void) | undefined;
    const release = vi.fn();
    const setMonitorEnabled = vi.fn();
    const retainAudioElement = vi.fn((element: HTMLVideoElement, onCaptureConnected: () => void) => {
      retainedVideo = element;
      captureReady = onCaptureConnected;
      return { setMonitorEnabled, isCaptureConnected: () => false, release };
    });
    function Consumer({ id }: { id: string }) {
      const media = useSceneVideoResource('show', id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLMediaElement : undefined;
      return null;
    }
    function tree(id: string, nodeId: string | null, audible: boolean, overrides: Partial<SlideElement['payload']> = {}) {
      return <SceneVideoPlayback
        scene={scene(id, nodeId ? [video(nodeId, id, overrides)] : [])}
        surface="show"
        audible={audible}
        retainAudioElement={retainAudioElement}
      ><Consumer id={nodeId ?? 'missing'} /></SceneVideoPlayback>;
    }

    const view = render(tree('a', 'a1', true));
    const original = resource!;
    expect(retainedVideo).toBe(original);
    expect(retainAudioElement).toHaveBeenCalledOnce();
    expect(original.muted).toBe(false);
    expect(setMonitorEnabled).toHaveBeenLastCalledWith(true);

    view.rerender(tree('b', 'b1', false));
    expect(resource).toBe(original);
    expect(retainAudioElement).toHaveBeenCalledOnce();
    expect(original.muted).toBe(true);
    expect(setMonitorEnabled).toHaveBeenLastCalledWith(false);

    act(() => captureReady?.());
    expect(original.muted).toBe(false);
    expect(setMonitorEnabled).toHaveBeenLastCalledWith(false);

    view.rerender(tree('c', 'c1', true, { muted: true, loop: true, playbackRate: 1.5 }));
    expect(resource).toBe(original);
    expect(original.muted).toBe(true);
    expect(original.loop).toBe(true);
    expect(original.playbackRate).toBe(1.5);
    expect(setMonitorEnabled).toHaveBeenLastCalledWith(true);
    expect(retainAudioElement).toHaveBeenCalledOnce();

    view.rerender(tree('d', null, true));
    expect(release).toHaveBeenCalledOnce();
  });

  it('leaves the offscreen Audience video clone muted and outside the Program audio lease', () => {
    let resource: HTMLMediaElement | undefined;
    function Consumer() {
      const media = useSceneVideoResource('ndi-show', 'audience-video', src);
      resource = media?.status === 'loaded' ? media.resource as HTMLMediaElement : undefined;
      return null;
    }

    render(<SceneVideoPlayback scene={scene('audience', [video('audience-video', 'audience')])} surface="ndi-show" audible={false}>
      <Consumer />
    </SceneVideoPlayback>);

    expect(resource?.muted).toBe(true);
  });

  it('seeds a fresh Audience decoder once and preserves it across a same-source take', () => {
    let resource: HTMLVideoElement | undefined;
    function Consumer({ id, surface }: { id: string; surface: 'show' | 'ndi-show' }) {
      const media = useSceneVideoResource(surface, id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLVideoElement : undefined;
      return null;
    }
    const key = collectSceneVideoSessions(scene('program', [video('program-video', 'program')]))[0]!.key;
    const firstClock = { key, src, currentTime: 5, playing: true, ended: false, loop: false,
      playbackRate: 1, observedAtMs: Date.now() - 500 };
    const consumer = (id: string) => <Consumer id={id} surface="ndi-show" />;
    const tree = (slideId: string, elementId: string, clock: typeof firstClock) => <SceneVideoPlayback
      scene={scene(slideId, [video(elementId, slideId)])} surface="ndi-show" audible={false} authoredVideoClocks={[clock]}>
      {consumer(elementId)}
    </SceneVideoPlayback>;

    const view = render(tree('a', 'a-video', firstClock));
    const original = resource!;
    expect(original.currentTime).toBeCloseTo(5.5);
    expect(original.paused).toBe(false);
    expect(original.muted).toBe(true);

    view.rerender(tree('b', 'b-video', { ...firstClock, currentTime: 1, observedAtMs: Date.now() }));
    expect(resource).toBe(original);
    expect(original.currentTime).toBeCloseTo(5.5);
  });

  it('does not add a corrective seek for a sub-tolerance Program loop-wrap event', () => {
    let resource: HTMLVideoElement | undefined;
    vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(4.2);
    function Consumer({ id }: { id: string }) {
      const media = useSceneVideoResource('ndi-show', id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLVideoElement : undefined;
      return null;
    }
    const key = collectSceneVideoSessions(scene('program', [video('program-video', 'program')]))[0]!.key;
    const initialClock = { key, src, currentTime: 2, playing: true, ended: false, loop: true,
      playbackRate: 1, observedAtMs: Date.now() };
    const audienceScene = (slideId: string, elementId: string) => scene(slideId, [video(elementId, slideId)]);
    const view = render(<SceneVideoPlayback scene={audienceScene('a', 'loop-video')} surface="ndi-show" audible={false} authoredVideoClocks={[initialClock]}>
      <Consumer id="loop-video" />
    </SceneVideoPlayback>);
    const original = resource!;
    expect(original.currentTime).toBeCloseTo(2);
    original.currentTime = 4.16;
    const seek = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set');

    view.rerender(<SceneVideoPlayback scene={audienceScene('b', 'loop-video-b')} surface="ndi-show" audible={false} authoredVideoClocks={[{
      ...initialClock, currentTime: 0.02, observedAtMs: Date.now(), reason: 'seeked',
    }]}>
      <Consumer id="loop-video-b" />
    </SceneVideoPlayback>);

    expect(resource).toBe(original);
    expect(original.currentTime).toBeCloseTo(4.16);
    expect(original.paused).toBe(false);
    expect(seek).not.toHaveBeenCalled();
  });

  it('applies an event-delivered clock while the Audience decoder is still loading', () => {
    let resource: HTMLVideoElement | undefined;
    const pendingVideos: HTMLVideoElement[] = [];
    const readyState = vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockImplementation(function (this: HTMLMediaElement) {
      return this.dataset.metadataReady === 'true' ? HTMLMediaElement.HAVE_CURRENT_DATA : HTMLMediaElement.HAVE_NOTHING;
    });
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
      pendingVideos.push(this as HTMLVideoElement);
    });
    function Consumer() {
      const media = useSceneVideoResource('ndi-show', 'audience-video', src);
      resource = media?.status === 'loaded' ? media.resource as HTMLVideoElement : undefined;
      return null;
    }
    const key = collectSceneVideoSessions(scene('program', [video('program-video', 'program')]))[0]!.key;
    const clock = { key, src, currentTime: 2, playing: true, ended: false, loop: false,
      playbackRate: 1, observedAtMs: Date.now() };

    const audienceScene = scene('audience', [video('audience-video', 'audience')]);
    const view = render(<SceneVideoPlayback scene={audienceScene} surface="ndi-show" audible={false}>
      <Consumer />
    </SceneVideoPlayback>);
    const pendingVideo = pendingVideos[0]!;
    expect(resource).toBeUndefined();
    expect(pendingVideo.play).not.toHaveBeenCalled();
    expect(pendingVideo.currentTime).toBe(0);

    view.rerender(<SceneVideoPlayback scene={audienceScene} surface="ndi-show" audible={false} authoredVideoClocks={[clock]}>
      <Consumer />
    </SceneVideoPlayback>);
    expect(pendingVideo.play).not.toHaveBeenCalled();

    act(() => {
      pendingVideo.dataset.metadataReady = 'true';
      pendingVideo.dispatchEvent(new Event('loadeddata'));
    });
    expect(readyState).toHaveBeenCalled();
    expect(resource).toBe(pendingVideo);
    expect(pendingVideo.currentTime).toBeCloseTo(2);
    expect(pendingVideo.play).toHaveBeenCalledOnce();
  });

  it('applies one late first clock to a naturally-started decoder, then keeps same-source takes seek-free', () => {
    let resource: HTMLVideoElement | undefined;
    function Consumer({ id }: { id: string }) {
      const media = useSceneVideoResource('ndi-show', id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLVideoElement : undefined;
      return null;
    }
    const key = collectSceneVideoSessions(scene('program', [video('program-video', 'program')]))[0]!.key;
    const tree = (slideId: string, elementId: string, clock?: { key: string; src: string; currentTime: number; playing: boolean; ended: boolean; loop: boolean; playbackRate: number; observedAtMs: number }) =>
      <SceneVideoPlayback scene={scene(slideId, [video(elementId, slideId)])} surface="ndi-show" audible={false} authoredVideoClocks={clock ? [clock] : undefined}>
        <Consumer id={elementId} />
      </SceneVideoPlayback>;
    const view = render(tree('a', 'a-video'));
    const original = resource!;
    expect(original.paused).toBe(false);
    original.currentTime = 0.5;
    const seek = vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set');
    const firstClock = { key, src, currentTime: 7, playing: true, ended: false, loop: false, playbackRate: 1, observedAtMs: Date.now() };
    view.rerender(tree('a', 'a-video', firstClock));
    expect(resource).toBe(original);
    expect(original.currentTime).toBeCloseTo(7);
    expect(original.paused).toBe(false);
    expect(seek).toHaveBeenCalledOnce();

    view.rerender(tree('b', 'b-video', { ...firstClock, currentTime: 1, observedAtMs: Date.now() }));
    expect(resource).toBe(original);
    expect(original.currentTime).toBeCloseTo(7);
    expect(seek).toHaveBeenCalledOnce();
  });

  it('publishes loaded visible Program clocks on sparse media state changes', () => {
    let resource: HTMLVideoElement | undefined;
    function Consumer() {
      const media = useSceneVideoResource('show', 'program-video', src);
      resource = media?.status === 'loaded' ? media.resource as HTMLVideoElement : undefined;
      return null;
    }
    const programScene = scene('program', [video('program-video', 'program')]);
    const sessions = collectSceneVideoSessions(programScene);
    const listener = vi.fn();
    const unsubscribe = subscribeToProgramSceneVideoClockChanges(listener);
    render(<SceneVideoPlayback scene={programScene} surface="show" audible>
      <Consumer />
    </SceneVideoPlayback>);
    listener.mockClear();
    resource!.currentTime = 4.25;
    act(() => {
      resource!.dataset.playing = 'false';
      resource!.dispatchEvent(new Event('pause'));
    });
    expect(listener).toHaveBeenCalledOnce();
    expect(getProgramSceneVideoClocks(sessions, 1234)).toEqual([expect.objectContaining({
      key: sessions[0]!.key, src, currentTime: 4.25, playing: false, reason: 'pause', observedAtMs: 1234,
    })]);
    expect(getProgramSceneVideoClocks(sessions, 1235)[0]).not.toHaveProperty('reason');
    unsubscribe();
  });

  it('keeps one Program audio lease under StrictMode across a same-source take', () => {
    let resource: HTMLMediaElement | undefined;
    const leases: Array<{ setMonitorEnabled: ReturnType<typeof vi.fn>; isCaptureConnected: () => boolean; release: ReturnType<typeof vi.fn> }> = [];
    const retainAudioElement = vi.fn(() => {
      const lease = { setMonitorEnabled: vi.fn(), isCaptureConnected: () => false, release: vi.fn() };
      leases.push(lease);
      return lease;
    });
    function Consumer({ id }: { id: string }) {
      const media = useSceneVideoResource('show', id, src);
      resource = media?.status === 'loaded' ? media.resource as HTMLMediaElement : undefined;
      return null;
    }
    function tree(id: string, nodeId: string) {
      return <StrictMode><SceneVideoPlayback scene={scene(id, [video(nodeId, id)])} surface="show" audible={true} retainAudioElement={retainAudioElement}>
        <Consumer id={nodeId} />
      </SceneVideoPlayback></StrictMode>;
    }

    const view = render(tree('a', 'a1'));
    expect(retainAudioElement).toHaveBeenCalledOnce();
    expect(leases[0]?.release).not.toHaveBeenCalled();

    view.rerender(tree('b', 'b1'));
    expect(resource).toBeInstanceOf(HTMLMediaElement);
    expect(retainAudioElement).toHaveBeenCalledOnce();
    view.unmount();
    expect(leases[0]?.release).toHaveBeenCalledOnce();
  });
});
