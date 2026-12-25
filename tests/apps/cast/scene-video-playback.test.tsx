// @vitest-environment jsdom
import { useContext } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RenderScene, ResolvedMediaState } from '@lumacast/composition';
import type { NdiGpuAuthoredVideoClock } from '@lumacast/protocol';
import { SceneVideoPlayback, getProgramSceneVideoClocks, hasProgramSceneVideo, subscribeToProgramSceneVideoClockChanges } from '../../../apps/cast/renderer/rendering/scene-video-playback';
import { collectSceneVideoSessions } from '../../../apps/cast/renderer/rendering/scene-video-sessions';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { renderingElement, renderingSlide } from './fixtures/rendering-scenes';

const fixture = vi.hoisted(() => ({
  media: new Map<string, ResolvedMediaState>(),
  claims: [] as string[],
  loading: { status: 'loading' } as ResolvedMediaState,
}));
vi.mock('@lumacast/canvas', async () => {
  return {
    ...await import('../../../packages/canvas/src/scene-video-options'),
    ...await import('../../../packages/canvas/src/video-claim-keys'),
    ...await import('../../../packages/canvas/src/scene-video-resources'),
    useKVideo: (src: string, _options: unknown, _autoplay: boolean, key: string) => {
      fixture.claims.push(key);
      return fixture.media.get(src) ?? fixture.loading;
    },
  };
});
import { SceneVideoResourcesContext } from '@lumacast/canvas';

function Probe({ src = 'clip', location = 'video' }: { src?: string; location?: string | null }) {
  const resources = useContext(SceneVideoResourcesContext);
  return <output data-testid="resource">{resources?.getVideo(location, src)?.status ?? 'absent'}</output>;
}

function makeVideo(metadata = true) {
  const video = document.createElement('video');
  let paused = true;
  let ended = false;
  let readyState = metadata ? 1 : 0;
  let currentTime = 0;
  const play = vi.fn(() => { paused = false; return Promise.resolve(); });
  const pause = vi.fn(() => { paused = true; });
  Object.defineProperties(video, {
    paused: { get: () => paused, configurable: true },
    ended: { get: () => ended, configurable: true },
    readyState: { get: () => readyState, configurable: true },
    duration: { get: () => 20, configurable: true },
    currentTime: { get: () => currentTime, set: (value: number) => { currentTime = value; }, configurable: true },
    play: { value: play, configurable: true }, pause: { value: pause, configurable: true },
  });
  return {
    video, play, pause,
    metadata() { readyState = 1; video.dispatchEvent(new Event('loadedmetadata')); },
    end() { ended = true; paused = true; video.dispatchEvent(new Event('ended')); },
    setTime(value: number) { currentTime = value; },
  };
}

function scene(slideId = 'slide', nodeId = 'video', autoplay = true, muted = false): RenderScene {
  return buildRenderScene(renderingSlide(slideId), [
    renderingElement(nodeId, 'video', { src: 'clip', autoplay, loop: true, muted, playbackRate: 1.5 }, { slideId }),
  ]);
}
function clock(overrides: Partial<NdiGpuAuthoredVideoClock> = {}): NdiGpuAuthoredVideoClock {
  return {
    key: '["element","clip",0]', src: 'clip', currentTime: 4, playing: true, ended: false,
    loop: true, playbackRate: 1, observedAtMs: 10_000, ...overrides,
  };
}

afterEach(() => {
  cleanup();
  fixture.media.clear();
  fixture.claims = [];
  vi.restoreAllMocks();
});

it('knows that Program has a video while it loads or is paused, and not from an output or a broken file', () => {
  const show = (surface: 'show' | 'ndi-show', shown = scene('slide', 'video', false)) => <SceneVideoPlayback scene={shown} surface={surface} audible>{null}</SceneVideoPlayback>;
  const output = render(show('ndi-show'));
  expect(hasProgramSceneVideo()).toBe(false);
  output.unmount();
  const program = render(show('show'));
  expect(hasProgramSceneVideo()).toBe(true);
  const { video } = makeVideo();
  fixture.media.set('clip', { status: 'loaded', resource: video });
  program.rerender(show('show', scene('slide', 'video', false)));
  expect(video.paused).toBe(true);
  expect(hasProgramSceneVideo()).toBe(true);
  fixture.media.set('clip', { status: 'broken' });
  program.rerender(show('show', scene('slide', 'video', false)));
  expect(hasProgramSceneVideo()).toBe(false);
  program.unmount();
  const empty = render(show('show', buildRenderScene(renderingSlide('empty'), [])));
  expect(hasProgramSceneVideo()).toBe(false);
  empty.unmount();
});

describe('scene video ownership', () => {
  it('publishes loaded resources and sparse Program clocks, preserving the decoder across slide IDs', () => {
    const decoder = makeVideo();
    const first = scene();
    const sessions = collectSceneVideoSessions(first);
    const changed = vi.fn();
    const unsubscribe = subscribeToProgramSceneVideoClockChanges(changed);
    const view = render(<SceneVideoPlayback scene={first} surface="show" audible><Probe /></SceneVideoPlayback>);
    expect(view.getByTestId('resource').textContent).toBe('loading');
    expect(getProgramSceneVideoClocks(sessions, 100)).toEqual([]);
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    view.rerender(<SceneVideoPlayback scene={first} surface="show" audible><Probe /></SceneVideoPlayback>);
    expect(view.getByTestId('resource').textContent).toBe('loaded');
    expect(decoder.play).toHaveBeenCalledOnce();
    expect(decoder.video).toMatchObject({ muted: false, loop: true, playbackRate: 1.5 });
    expect(changed).toHaveBeenCalled();
    decoder.setTime(3);
    act(() => { decoder.video.dispatchEvent(new Event('seeked')); });
    expect(getProgramSceneVideoClocks(sessions, 123)).toEqual([{
      key: sessions[0]!.key, src: 'clip', currentTime: 3, playing: true,
      ended: false, loop: true, playbackRate: 1.5, observedAtMs: 123, reason: 'seeked',
    }]);
    expect(getProgramSceneVideoClocks(sessions, 124)[0]?.reason).toBeUndefined();
    const count = changed.mock.calls.length;
    decoder.video.dispatchEvent(new Event('timeupdate'));
    expect(changed).toHaveBeenCalledTimes(count);
    const next = scene('next-slide', 'new-video');
    view.rerender(<SceneVideoPlayback scene={next} surface="show" audible><Probe location="new-video" /></SceneVideoPlayback>);
    expect(view.getByTestId('resource').textContent).toBe('loaded');
    expect(fixture.claims.every((claim) => claim === 'show:node:video')).toBe(true);
    expect(decoder.pause).not.toHaveBeenCalled();
    decoder.end();
    expect(getProgramSceneVideoClocks(collectSceneVideoSessions(next), 125)[0]).toMatchObject({ ended: true, playing: false, reason: 'ended' });
    decoder.setTime(Number.NaN);
    expect(getProgramSceneVideoClocks(sessions, 126)).toEqual([]);
    decoder.setTime(-1);
    expect(getProgramSceneVideoClocks(sessions, 126)).toEqual([]);
    view.unmount();
    expect(decoder.pause).toHaveBeenCalledOnce();
    expect(getProgramSceneVideoClocks(sessions, 127)).toEqual([]);
    unsubscribe();
  });

  it('seeds an Audience decoder after metadata and follows explicit transport events', () => {
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const decoder = makeVideo(false);
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    const current = scene();
    const renderClock = (value: NdiGpuAuthoredVideoClock) => (
      <SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[value]}><Probe /></SceneVideoPlayback>
    );
    const view = render(renderClock(clock()));
    expect(decoder.play).not.toHaveBeenCalled();
    act(() => decoder.metadata());
    expect(decoder.video.currentTime).toBe(4);
    expect(decoder.play).toHaveBeenCalledOnce();
    decoder.setTime(4.1);
    view.rerender(renderClock(clock({ currentTime: 9 })));
    expect(decoder.video.currentTime).toBe(4.1);
    view.rerender(renderClock(clock({ currentTime: 6, playing: false, reason: 'pause' })));
    expect(decoder.video.currentTime).toBe(6);
    expect(decoder.pause).toHaveBeenCalledOnce();
    view.rerender(renderClock(clock({ currentTime: 8, playing: true, reason: 'seeked' })));
    expect(decoder.video.currentTime).toBe(8);
    expect(decoder.play).toHaveBeenCalledTimes(2);
    view.rerender(renderClock(clock({ currentTime: 10, playing: false, ended: true, reason: 'ended' })));
    expect(decoder.video.currentTime).toBe(10);
    expect(decoder.pause).toHaveBeenCalledTimes(2);
    view.rerender(renderClock(clock({ reason: 'play' })));
    expect(decoder.play).toHaveBeenCalledTimes(3);
    expect(getProgramSceneVideoClocks(collectSceneVideoSessions(current), 10_000)).toEqual([]);
    view.unmount();
  });

  it('coordinates native muting with capture audio, releases leases, and tolerates rejected playback', async () => {
    const decoder = makeVideo();
    decoder.play.mockRejectedValueOnce(new Error('autoplay blocked'));
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    const lease = { setMonitorEnabled: vi.fn(), isCaptureConnected: () => false, release: vi.fn() };
    let connect = () => {};
    const retain = vi.fn((_video: HTMLVideoElement, onConnected: () => void) => {
      connect = onConnected;
      return lease;
    });
    const current = scene();
    const view = render(<SceneVideoPlayback scene={current} surface="show" audible={false} retainAudioElement={retain}><Probe /></SceneVideoPlayback>);
    expect(decoder.video.muted).toBe(true);
    expect(lease.setMonitorEnabled).toHaveBeenCalledWith(false);
    act(() => connect());
    expect(decoder.video.muted).toBe(false);
    view.rerender(<SceneVideoPlayback scene={current} surface="show" audible retainAudioElement={retain}><Probe /></SceneVideoPlayback>);
    expect(lease.setMonitorEnabled).toHaveBeenLastCalledWith(true);
    expect(retain).toHaveBeenCalledOnce();
    view.unmount();
    expect(lease.release).toHaveBeenCalledOnce();
    await Promise.resolve();
  });

  it('applies a late clock once and follows paused seeks and rate changes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const decoder = makeVideo();
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    const current = scene();
    const view = render(<SceneVideoPlayback scene={current} surface="ndi-show" audible><Probe /></SceneVideoPlayback>);
    expect(decoder.play).toHaveBeenCalledOnce();
    decoder.setTime(2);
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({ currentTime: 3 })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.video.currentTime).toBe(3);
    expect(decoder.play).toHaveBeenCalledOnce();
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({
      playing: false, currentTime: 7, loop: false, playbackRate: 2, reason: 'pause',
    })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.video).toMatchObject({ currentTime: 7, loop: false, playbackRate: 2, paused: true });
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({
      playing: true, currentTime: 8, reason: 'seeked',
    })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.video).toMatchObject({ currentTime: 8, paused: false });
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({
      playing: false, currentTime: 9, reason: 'seeked',
    })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.video).toMatchObject({ currentTime: 9, paused: true });
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({
      currentTime: 15, reason: 'ratechange', playbackRate: 0.5,
    })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.video).toMatchObject({ currentTime: 9, playbackRate: 0.5, paused: true });
  });

  it('ignores stale Program owners and waits for metadata before exposing clocks', () => {
    const first = makeVideo(false);
    const second = makeVideo();
    const current = scene();
    const sessions = collectSceneVideoSessions(current);
    const changed = vi.fn();
    const unsubscribe = subscribeToProgramSceneVideoClockChanges(changed);
    fixture.media.set('clip', { status: 'loaded', resource: first.video });
    const old = render(<SceneVideoPlayback scene={current} surface="show" audible><Probe /></SceneVideoPlayback>);
    expect(getProgramSceneVideoClocks(sessions, 10)).toEqual([]);
    act(() => first.metadata());
    expect(getProgramSceneVideoClocks(sessions, 11)).toHaveLength(1);
    fixture.media.set('clip', { status: 'loaded', resource: second.video });
    const latest = render(<SceneVideoPlayback scene={current} surface="show" audible><Probe /></SceneVideoPlayback>);
    const count = changed.mock.calls.length;
    first.video.dispatchEvent(new Event('pause'));
    old.unmount();
    expect(changed).toHaveBeenCalledTimes(count);
    expect(getProgramSceneVideoClocks(sessions, 12)).toHaveLength(1);
    latest.unmount();
    expect(getProgramSceneVideoClocks(sessions, 13)).toEqual([]);
    unsubscribe();
  });

  it('handles playback rejection on clock seeding and transport changes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const decoder = makeVideo();
    decoder.play.mockRejectedValue(new Error('Playback blocked'));
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    const current = scene();
    const view = render(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock()]}><Probe /></SceneVideoPlayback>);
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({ reason: 'play' })]}><Probe /></SceneVideoPlayback>);
    view.rerender(<SceneVideoPlayback scene={current} surface="ndi-show" audible authoredVideoClocks={[clock({ reason: 'seeked' })]}><Probe /></SceneVideoPlayback>);
    expect(decoder.play).toHaveBeenCalledTimes(3);
    await Promise.resolve();
  });

  it('keeps authored pauses and missing sources inactive and exposes background claims', () => {
    const decoder = makeVideo();
    fixture.media.set('clip', { status: 'loaded', resource: decoder.video });
    const current = scene('slide', 'video', false, true);
    const view = render(<SceneVideoPlayback scene={current} surface="show" audible><Probe src="wrong" /></SceneVideoPlayback>);
    expect(view.getByTestId('resource').textContent).toBe('absent');
    expect(decoder.play).not.toHaveBeenCalled();
    expect(decoder.video.muted).toBe(true);
    const background = buildRenderScene(renderingSlide('bg', { background: { type: 'video', src: 'back', mediaAssetId: null, fit: 'cover' } }), []);
    view.rerender(<SceneVideoPlayback scene={background} surface="show" audible><Probe location={null} src="back" /></SceneVideoPlayback>);
    expect(view.getByTestId('resource').textContent).toBe('loading');
    expect(fixture.claims).toContain('show:background:bg');
    expect(decoder.pause).toHaveBeenCalledOnce();
    view.unmount();
  });
});
