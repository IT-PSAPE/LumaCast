// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { useAudioPlayback } from '../../../apps/cast/renderer/contexts/playback/use-audio-playback';
import { useVideoPlayback } from '../../../apps/cast/renderer/contexts/playback/use-video-playback';
import { isAudioElementRunning } from '../../../apps/cast/renderer/contexts/playback/audio-element-clock';
import { addNdiAudioElement, removeNdiAudioElement } from '../../../apps/cast/renderer/runtime/ndi-audio-capture';

const pool = vi.hoisted(() => ({
  elements: new Map<string, HTMLVideoElement>(),
  broken: new Set<string>(),
  resuming: false,
  listeners: new Set<() => void>(),
  handles: [] as { release: ReturnType<typeof vi.fn>; setOptions: ReturnType<typeof vi.fn> }[],
}));

vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: vi.fn(),
  removeNdiAudioElement: vi.fn(),
}));

vi.mock('@lumacast/playback', async (original) => ({ ...await original<typeof import('@lumacast/playback')>(), isMediaResuming: () => pool.resuming }));
vi.mock('@lumacast/canvas', () => ({
  getLayerVideoElement: (src: string) => pool.elements.get(src) ?? null,
  isLayerVideoBroken: (src: string) => pool.broken.has(src),
  retryLayerVideo: (src: string) => {
    if (!pool.broken.delete(src)) return;
    pool.elements.set(src, document.createElement('video'));
    for (const listener of pool.listeners) listener();
  },
  subscribeToVideoPool: (listener: () => void) => {
    pool.listeners.add(listener);
    return () => { pool.listeners.delete(listener); };
  },
  retainVideoSource: (src: string, initial: { loop: boolean; muted: boolean; volume: number }) => {
    const element = document.createElement('video');
    element.src = src;
    pool.elements.set(src, element);
    const setOptions = vi.fn((options: typeof initial) => {
      element.loop = options.loop;
      element.muted = options.muted;
      element.volume = options.volume;
    });
    setOptions(initial);
    const release = vi.fn(() => { pool.elements.delete(src); });
    // The real one waits until the next source can play.
    const handOver = vi.fn((_next: string, onReleased?: () => void) => { release(); onReleased?.(); });
    const handle = { release, handOver, setOptions };
    pool.handles.push(handle);
    return handle;
  },
}));

const assets: MediaAsset[] = [
  ['a', 'audio'], ['b', 'audio'], ['v', 'video'], ['w', 'video'], ['i', 'image'],
].map(([id, type], order) => ({
  id, type: type as MediaAsset['type'], name: id.toUpperCase(), src: `/${id}`,
  width: null, height: null, duration: null, codec: null, order, createdAt: '', updatedAt: '',
}));

let paused: WeakMap<HTMLMediaElement, boolean>;
const status = vi.fn();
beforeEach(() => {
  paused = new WeakMap();
  vi.mocked(addNdiAudioElement).mockClear();
  vi.mocked(removeNdiAudioElement).mockClear();
  status.mockClear();
  pool.elements.clear();
  pool.broken.clear();
  pool.resuming = false;
  pool.listeners.clear();
  pool.handles.length = 0;
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return paused.get(this) ?? true;
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false);
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    const wasPaused = paused.get(this) ?? true;
    paused.set(this, true);
    if (!wasPaused) this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mediaProperties(element: HTMLMediaElement, duration: number, readyState = 2) {
  Object.defineProperty(element, 'duration', { configurable: true, value: duration });
  Object.defineProperty(element, 'readyState', { configurable: true, value: readyState });
}

describe('audio transport', () => {
  it('says that a track cannot be played, and reads the file again when it is played again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useAudioPlayback({ mediaAssets: assets, setStatusText: status }));
    const audio = vi.mocked(addNdiAudioElement).mock.calls[0][0] as HTMLAudioElement;
    const load = vi.mocked(HTMLMediaElement.prototype.load);
    const breaks = (broken: boolean) => Object.defineProperty(audio, 'error', { configurable: true, value: broken ? { code: 4 } : null });
    act(() => result.current.armAudio('a'));
    act(() => { breaks(true); audio.dispatchEvent(new Event('error')); });
    expect(result.current).toMatchObject({ failed: true, isPlaying: false });
    expect(status).toHaveBeenLastCalledWith("A can't be played");
    for (const again of [() => result.current.togglePlayback(), () => result.current.play(), () => result.current.armAudio('a')]) {
      load.mockClear();
      act(again);
      expect(load).toHaveBeenCalledOnce();
      expect(result.current).toMatchObject({ failed: false, isPlaying: true });
      act(() => { audio.dispatchEvent(new Event('error')); });
      expect(result.current.failed).toBe(true);
    }
    act(() => result.current.armAudio('b'));
    expect(result.current.failed).toBe(false);
    // A track that works is never read twice.
    breaks(false);
    load.mockClear();
    act(() => { result.current.pause(); });
    act(() => { result.current.play(); });
    expect(load).not.toHaveBeenCalled();
  });

  it('synchronizes intent, source, controls and clock, and releases the element', async () => {
    const hook = renderHook(({ media }) => useAudioPlayback({ mediaAssets: media, setStatusText: status }), {
      initialProps: { media: assets },
    });
    const audio = vi.mocked(addNdiAudioElement).mock.calls[0][0] as HTMLAudioElement;
    expect(audio.crossOrigin).toBe('anonymous');
    expect(audio.preload).toBe('auto');
    expect(audio.loop).toBe(true);
    act(() => {
      hook.result.current.play();
      hook.result.current.playNext();
      hook.result.current.armAudio('i');
      hook.result.current.selectAudio('missing');
      hook.result.current.togglePlayback();
    });
    expect(hook.result.current.currentAudioAsset).toBeNull();
    act(() => hook.result.current.selectAudio('a'));
    expect(hook.result.current.isPlaying).toBe(false);
    expect(audio.dataset.assetId).toBe('a');
    mediaProperties(audio, 90);
    act(() => hook.result.current.play());
    expect(hook.result.current.isPlaying).toBe(true);
    expect(hook.result.current.isPlaybackRunning()).toBe(true);
    expect(audio.paused).toBe(false);
    act(() => {
      audio.currentTime = 12;
      audio.dispatchEvent(new Event('timeupdate'));
      audio.dispatchEvent(new Event('durationchange'));
    });
    expect(hook.result.current).toMatchObject({ currentTime: 12, duration: 90 });
    expect(hook.result.current.getCurrentTime()).toBe(12);
    act(() => {
      hook.result.current.seekTo(120);
      hook.result.current.setVolume(2);
      hook.result.current.toggleMuted();
      hook.result.current.toggleLoop();
    });
    expect(hook.result.current).toMatchObject({ currentTime: 90, volume: 1, muted: true, loopEnabled: false });
    expect(audio).toMatchObject({ currentTime: 90, volume: 1, muted: true, loop: false });
    act(() => {
      hook.result.current.seekTo(-3);
      hook.result.current.setVolume(-2);
      hook.result.current.setVolume(NaN);
    });
    expect(hook.result.current).toMatchObject({ currentTime: 0, volume: 0 });
    act(() => hook.result.current.seekTo(NaN));
    expect(audio.currentTime).toBe(0);
    act(() => hook.result.current.pause());
    expect(hook.result.current.isPlaybackRunning()).toBe(false);
    expect(audio.paused).toBe(true);
    act(() => hook.result.current.armAudio('b'));
    expect(status).toHaveBeenCalledWith('Audio: B');
    expect(audio.dataset.assetId).toBe('b');
    expect(hook.result.current.isPlaying).toBe(true);
    act(() => hook.result.current.playNext());
    expect(hook.result.current.currentAudioAssetId).toBe('a');
    act(() => hook.result.current.playPrevious());
    expect(hook.result.current.currentAudioAssetId).toBe('b');
    act(() => {
      audio.currentTime = 90;
      audio.dispatchEvent(new Event('ended'));
    });
    expect(hook.result.current).toMatchObject({ isPlaying: false, currentTime: 0 });
    act(() => hook.result.current.togglePlayback());
    expect(hook.result.current.isPlaying).toBe(true);
    hook.rerender({ media: assets.filter((asset) => asset.id !== 'b') });
    expect(hook.result.current.currentAudioAssetId).toBeNull();
    expect(audio.hasAttribute('src')).toBe(false);
    expect(audio.dataset.assetId).toBeUndefined();
    act(() => hook.result.current.clearAudio());
    hook.unmount();
    expect(removeNdiAudioElement).toHaveBeenCalledWith(audio);
  });

  it('keeps play intent after an interrupted play and clears it on a real failure or element error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('interrupted', 'AbortError'));
    const { result } = renderHook(() => useAudioPlayback({ mediaAssets: assets, setStatusText: status }));
    const audio = vi.mocked(addNdiAudioElement).mock.calls[0][0] as HTMLAudioElement;
    await act(async () => result.current.armAudio('a'));
    expect(result.current.isPlaying).toBe(true);
    expect(error).not.toHaveBeenCalled();
    act(() => result.current.pause());
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error('unsupported'));
    await act(async () => result.current.play());
    expect(result.current.isPlaying).toBe(false);
    expect(error).toHaveBeenCalledWith('[Audio] Play failed:', expect.any(Error));
    act(() => result.current.play());
    const mediaError = { code: 3 };
    Object.defineProperty(audio, 'error', { configurable: true, value: mediaError });
    act(() => audio.dispatchEvent(new Event('error')));
    expect(result.current.isPlaying).toBe(false);
    expect(error).toHaveBeenCalledWith('[Audio] Element error:', mediaError);
  });

  it('ignores a stale play failure after switching to a new track', async () => {
    let rejectPlay!: (reason: Error) => void;
    const pendingPlay = new Promise<void>((_resolve, reject) => { rejectPlay = reject; });
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(function (this: HTMLMediaElement) {
      paused.set(this, false);
      return pendingPlay;
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useAudioPlayback({ mediaAssets: assets, setStatusText: status }));
    act(() => result.current.armAudio('a'));
    act(() => result.current.armAudio('b'));
    expect(result.current.currentAudioAssetId).toBe('b');
    await act(async () => rejectPlay(new Error('Old source failed')));
    expect(result.current).toMatchObject({ currentAudioAssetId: 'b', isPlaying: true });
    expect(error).not.toHaveBeenCalled();
  });

  it('preserves the current source on project refresh and handles unknown durations', () => {
    const hook = renderHook(({ media }) => useAudioPlayback({ mediaAssets: media, setStatusText: status }), {
      initialProps: { media: assets },
    });
    const audio = vi.mocked(addNdiAudioElement).mock.calls[0][0] as HTMLAudioElement;
    act(() => hook.result.current.armAudio('a'));
    mediaProperties(audio, Infinity);
    act(() => {
      audio.dispatchEvent(new Event('durationchange'));
      hook.result.current.seekTo(7);
    });
    expect(hook.result.current).toMatchObject({ currentTime: 7, duration: 0 });
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    const calls = pause.mock.calls.length;
    hook.rerender({ media: assets.map((asset) => ({ ...asset })) });
    expect(pause).toHaveBeenCalledTimes(calls);
    expect(audio.currentTime).toBe(7);
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: Infinity });
    expect(hook.result.current.getCurrentTime()).toBe(0);
    act(() => hook.result.current.clearAudio());
    expect(hook.result.current).toMatchObject({ currentAudioAssetId: null, isPlaying: false });
  });

  it('reloads a replaced source for the same asset while preserving play intent', () => {
    const hook = renderHook(({ media }) => useAudioPlayback({ mediaAssets: media, setStatusText: status }), {
      initialProps: { media: assets },
    });
    const audio = vi.mocked(addNdiAudioElement).mock.calls[0][0] as HTMLAudioElement;
    act(() => hook.result.current.armAudio('a'));
    audio.currentTime = 10;
    hook.rerender({ media: assets.map((asset) => asset.id === 'a' ? { ...asset, src: '/replacement' } : asset) });
    expect(audio.getAttribute('src')).toBe('/replacement');
    expect(audio.currentTime).toBe(0);
    expect(audio.paused).toBe(false);
    expect(hook.result.current.isPlaying).toBe(true);
  });

  it('reads only the requested, matching, ready and running element', () => {
    const audio = document.createElement('audio');
    audio.dataset.assetId = 'a';
    paused.set(audio, false);
    mediaProperties(audio, 10);
    expect(isAudioElementRunning(audio, 'a', true)).toBe(true);
    expect(isAudioElementRunning(audio, 'b', true)).toBe(false);
    expect(isAudioElementRunning(audio, 'a', false)).toBe(false);
    expect(isAudioElementRunning(null, 'a', true)).toBe(false);
    expect(isAudioElementRunning(audio, null, true)).toBe(false);
    paused.set(audio, true);
    expect(isAudioElementRunning(audio, 'a', true)).toBe(false);
    paused.set(audio, false);
    Object.defineProperty(audio, 'ended', { configurable: true, value: true });
    expect(isAudioElementRunning(audio, 'a', true)).toBe(false);
    Object.defineProperty(audio, 'ended', { configurable: true, value: false });
    mediaProperties(audio, 10, 1);
    expect(isAudioElementRunning(audio, 'a', true)).toBe(false);
  });
});

describe('video transport', () => {
  it('retains sources, updates options in place, mirrors events and releases on switches', () => {
    const hook = renderHook(() => {
      const [id, setId] = useState<string | null>(null);
      const value = useVideoPlayback({
        mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null,
        videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: status,
      });
      return { ...value, id };
    });
    act(() => {
      hook.result.current.video.armVideo('a');
      hook.result.current.video.play();
      hook.result.current.video.togglePlayback();
      hook.result.current.video.seekTo(3);
    });
    expect(hook.result.current.id).toBeNull();
    act(() => hook.result.current.video.playPrevious());
    expect(hook.result.current.id).toBe('w');
    expect(status).toHaveBeenCalledWith('Video layer: W');
    const video = pool.elements.get('/w')!;
    mediaProperties(video, 100);
    expect(addNdiAudioElement).toHaveBeenCalledWith(video);
    expect(hook.result.current.video.isPlaying).toBe(true);
    const handle = pool.handles[0];
    act(() => {
      hook.result.current.video.toggleLoop();
      hook.result.current.video.toggleMuted();
      hook.result.current.video.setVolume(0.4);
      hook.result.current.video.seekTo(120);
    });
    expect(pool.handles).toHaveLength(1);
    expect(handle.setOptions).toHaveBeenLastCalledWith(expect.objectContaining({ loop: false, muted: true, volume: 0.4 }));
    expect(hook.result.current.video.currentTime).toBe(100);
    expect(video.currentTime).toBe(100);
    act(() => {
      video.currentTime = 15;
      video.dispatchEvent(new Event('timeupdate'));
      video.dispatchEvent(new Event('durationchange'));
      hook.result.current.video.pause();
    });
    expect(hook.result.current.video).toMatchObject({ currentTime: 15, duration: 100, isPlaying: false });
    act(() => hook.result.current.video.play());
    expect(hook.result.current.video.isPlaying).toBe(true);
    act(() => video.dispatchEvent(new Event('ended')));
    expect(hook.result.current.video.isPlaying).toBe(false);
    act(() => hook.result.current.video.togglePlayback());
    expect(hook.result.current.video.isPlaying).toBe(true);
    act(() => {
      hook.result.current.video.setVolume(5);
      hook.result.current.video.setVolume(NaN);
      hook.result.current.video.seekTo(-10);
      hook.result.current.video.playNext();
    });
    expect(hook.result.current.id).toBe('v');
    expect(handle.release).toHaveBeenCalledTimes(1);
    expect(removeNdiAudioElement).toHaveBeenCalledWith(video);
    expect(hook.result.current.video.volume).toBe(1);
    act(() => hook.result.current.video.clearVideo());
    expect(hook.result.current.id).toBeNull();
    expect(hook.result.current.video).toMatchObject({ currentTime: 0, duration: 0, isPlaying: false });
    hook.unmount();
    expect(pool.listeners.size).toBe(0);
  });

  it('pauses an externally playing video when transport is paused and ignores an empty playlist', () => {
    const empty = renderHook(() => useVideoPlayback({
      mediaAssets: [], videoLayerAsset: null, videoLayerAssetId: null,
      setVideoLayerAssetId: vi.fn(), setStatusText: status,
    }));
    act(() => {
      empty.result.current.video.playNext();
      empty.result.current.video.playPrevious();
    });
    expect(status).not.toHaveBeenCalled();
    empty.unmount();

    const hook = renderHook(() => useVideoPlayback({
      mediaAssets: assets, videoLayerAsset: assets[2], videoLayerAssetId: 'v',
      setVideoLayerAssetId: vi.fn(), setStatusText: status,
    }));
    const replacement = document.createElement('video');
    paused.set(replacement, false);
    act(() => {
      pool.elements.set('/v', replacement);
      for (const listener of pool.listeners) listener();
    });
    expect(replacement.paused).toBe(true);
    expect(hook.result.current.video.isPlaying).toBe(false);
  });

  it('can retry a rejected video play with one toggle', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error('blocked'));
    const hook = renderHook(() => {
      const [id, setId] = useState<string | null>(null);
      return useVideoPlayback({
        mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null,
        videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: status,
      });
    });
    await act(async () => hook.result.current.video.armVideo('v'));
    expect(hook.result.current.video.isPlaying).toBe(false);
    act(() => hook.result.current.video.togglePlayback());
    expect(hook.result.current.video.isPlaying).toBe(true);
  });

  it('ignores a rejected play from a released video', async () => {
    let rejectPlay!: (reason: Error) => void;
    const pendingPlay = new Promise<void>((_resolve, reject) => { rejectPlay = reject; });
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(function (this: HTMLMediaElement) {
      paused.set(this, false);
      return pendingPlay;
    });
    const hook = renderHook(() => {
      const [id, setId] = useState<string | null>(null);
      return useVideoPlayback({
        mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null,
        videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: status,
      });
    });
    act(() => hook.result.current.video.armVideo('v'));
    act(() => hook.result.current.video.armVideo('w'));
    await act(async () => rejectPlay(new Error('Old source failed')));
    expect(hook.result.current.video).toMatchObject({ currentVideoAssetId: 'w', isPlaying: true });
    act(() => hook.result.current.video.togglePlayback());
    expect(hook.result.current.video.isPlaying).toBe(false);
  });

  it('refreshes a replaced pool element and tolerates a rejected play', async () => {
    const hook = renderHook(() => {
      const [id, setId] = useState<string | null>(null);
      return useVideoPlayback({
        mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null,
        videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: status,
      });
    });
    act(() => hook.result.current.video.armVideo('v'));
    const original = pool.elements.get('/v')!;
    const replacement = document.createElement('video');
    mediaProperties(replacement, Infinity);
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error('blocked'));
    await act(async () => {
      pool.elements.set('/v', replacement);
      for (const listener of pool.listeners) listener();
    });
    expect(removeNdiAudioElement).toHaveBeenCalledWith(original);
    expect(addNdiAudioElement).toHaveBeenCalledWith(replacement);
    expect(hook.result.current.video.duration).toBe(0);
    act(() => hook.result.current.video.seekTo(7));
    expect(replacement.currentTime).toBe(7);
    act(() => {
      replacement.dispatchEvent(new Event('playing'));
      replacement.dispatchEvent(new Event('pause'));
    });
    expect(hook.result.current.video.isPlaying).toBe(false);
  });

  function renderVideo() {
    const hook = renderHook(() => {
      const [id, setId] = useState<string | null>(null);
      return useVideoPlayback({
        mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null,
        videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: status,
      });
    });
    act(() => hook.result.current.video.armVideo('v'));
    return hook;
  }
  function breakVideo() {
    act(() => {
      pool.elements.delete('/v');
      pool.broken.add('/v');
      for (const listener of pool.listeners) listener();
    });
  }

  it('keeps the length and the play intent while the pool loads a file again to get past an error', async () => {
    let rejectPlay!: (reason: Error) => void;
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(function (this: HTMLMediaElement) {
      paused.set(this, false);
      return new Promise<void>((_resolve, reject) => { rejectPlay = reject; });
    });
    const hook = renderVideo();
    const element = pool.elements.get('/v')!;
    mediaProperties(element, 100);
    act(() => { element.dispatchEvent(new Event('durationchange')); });
    mediaProperties(element, NaN, 0);
    await act(async () => {
      element.dispatchEvent(new Event('durationchange'));
      rejectPlay(new DOMException('Interrupted by a load', 'AbortError'));
    });
    expect(hook.result.current.video).toMatchObject({ duration: 100, requestedPlay: true, failed: false });
  });

  it('says when a file cannot be played, and reads it again from Play or its tile', () => {
    const hook = renderVideo();
    breakVideo();
    expect(hook.result.current.video).toMatchObject({ failed: true, isPlaying: false, requestedPlay: false, duration: 0 });
    act(() => hook.result.current.video.togglePlayback());
    expect(hook.result.current.video).toMatchObject({ failed: false, isPlaying: true });
    breakVideo();
    act(() => hook.result.current.video.armVideo('v'));
    expect(hook.result.current.video).toMatchObject({ failed: false, isPlaying: true });
    breakVideo();
    act(() => hook.result.current.video.armVideo('w'));
    expect(hook.result.current.video).toMatchObject({ failed: false, isPlaying: true });
  });
});
