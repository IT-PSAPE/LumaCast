import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_PREVIEW_SLIDE, type SlideElement } from '@lumacast/composition';
import { buildRenderScene } from '../../../../../../apps/cast/renderer/rendering/build-render-scene';
import { SceneVideoPlayback } from '../../../../../../apps/cast/renderer/rendering/scene-video-playback';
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
