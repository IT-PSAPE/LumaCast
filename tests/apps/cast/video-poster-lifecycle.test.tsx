// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVideoPoster } from '../../../apps/cast/renderer/hooks/use-video-poster';

let videos: HTMLVideoElement[];
let drawImage: ReturnType<typeof vi.fn>;
let contextAvailable: boolean;
let videoSize: { width: number; height: number };

beforeEach(() => {
  videos = [];
  drawImage = vi.fn();
  contextAvailable = true;
  videoSize = { width: 1920, height: 1080 };
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this.getAttribute('src')) {
      const video = this as HTMLVideoElement;
      Object.defineProperties(video, { videoWidth: { value: videoSize.width }, videoHeight: { value: videoSize.height } });
      videos.push(video);
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    contextAvailable ? { drawImage } as unknown as CanvasRenderingContext2D : null);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,cG9zdGVy');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function emit(video: HTMLVideoElement, event: 'loadeddata' | 'error') {
  await act(async () => { video.dispatchEvent(new Event(event)); });
}

describe('video poster lifecycle', () => {
  it('starts without a source and recovers when a source becomes available', async () => {
    const hook = renderHook(({ src }) => useVideoPoster(src), { initialProps: { src: null as string | null } });
    expect(hook.result.current).toEqual({ posterSrc: null, status: 'error' });
    expect(videos).toHaveLength(0);
    hook.rerender({ src: 'video:available' });
    expect(hook.result.current.status).toBe('loading');
    await emit(videos[0], 'loadeddata');
    expect(hook.result.current.status).toBe('ready');
  });

  it('shares extraction between viewers, scales the frame and reuses the cached poster', async () => {
    const first = renderHook(() => useVideoPoster('video:shared'));
    const second = renderHook(() => useVideoPoster('video:shared'));
    expect(first.result.current.status).toBe('loading');
    expect(videos).toHaveLength(1);
    expect(videos[0].muted).toBe(true);
    expect(videos[0].crossOrigin).toBe('anonymous');
    first.unmount();
    expect(videos[0].getAttribute('src')).toBe('video:shared');
    await emit(videos[0], 'loadeddata');
    expect(second.result.current).toEqual({ posterSrc: 'data:image/jpeg;base64,cG9zdGVy', status: 'ready' });
    const canvas = (drawImage.mock.calls[0][0] as HTMLVideoElement);
    expect(canvas.getAttribute('src')).toBeNull();
    expect(drawImage).toHaveBeenCalledWith(videos[0], 0, 0, 480, 270);
    second.unmount();
    const cached = renderHook(() => useVideoPoster('video:shared', false));
    expect(cached.result.current.status).toBe('ready');
    expect(videos).toHaveLength(1);
  });

  it('limits concurrent decodes and removes an abandoned queued request', async () => {
    const one = renderHook(() => useVideoPoster('video:queue-one'));
    const two = renderHook(() => useVideoPoster('video:queue-two'));
    const queued = renderHook(() => useVideoPoster('video:queue-abandoned'));
    const next = renderHook(() => useVideoPoster('video:queue-next'));
    expect(videos.map((v) => v.getAttribute('src'))).toEqual(['video:queue-one', 'video:queue-two']);
    queued.unmount();
    await emit(videos[0], 'loadeddata');
    expect(videos.map((v) => v.getAttribute('src'))).toEqual([null, 'video:queue-two', 'video:queue-next']);
    await emit(videos[1], 'loadeddata');
    await emit(videos[2], 'loadeddata');
    expect(one.result.current.status).toBe('ready');
    expect(two.result.current.status).toBe('ready');
    expect(next.result.current.status).toBe('ready');
  });

  it('aborts a changed or hidden source and ignores late events', async () => {
    const hook = renderHook(({ src, enabled }) => useVideoPoster(src, enabled), {
      initialProps: { src: 'video:old' as string | null, enabled: true },
    });
    const old = videos[0];
    hook.rerender({ src: 'video:new', enabled: false });
    expect(old.getAttribute('src')).toBeNull();
    expect(hook.result.current).toEqual({ posterSrc: null, status: 'loading' });
    await emit(old, 'loadeddata');
    expect(hook.result.current.posterSrc).toBeNull();
    hook.rerender({ src: 'video:new', enabled: true });
    await emit(videos[1], 'loadeddata');
    expect(hook.result.current.status).toBe('ready');
    hook.rerender({ src: null, enabled: true });
    expect(hook.result.current).toEqual({ posterSrc: null, status: 'error' });
  });

  it('keeps a replacement request when an earlier request for the same source is aborted', async () => {
    const old = renderHook(() => useVideoPoster('video:replacement'));
    old.unmount();
    const replacement = renderHook(() => useVideoPoster('video:replacement'));
    await act(async () => {});
    const shared = renderHook(() => useVideoPoster('video:replacement'));
    expect(videos).toHaveLength(2);
    expect(videos[0].getAttribute('src')).toBeNull();
    replacement.unmount();
    await emit(videos[1], 'loadeddata');
    expect(shared.result.current.status).toBe('ready');
  });

  it('scales portrait frames and leaves small frames at their original size', async () => {
    videoSize = { width: 1080, height: 1920 };
    const portrait = renderHook(() => useVideoPoster('video:portrait'));
    await emit(videos[0], 'loadeddata');
    expect(drawImage).toHaveBeenLastCalledWith(videos[0], 0, 0, 152, 270);
    expect(portrait.result.current.status).toBe('ready');
    videoSize = { width: 32, height: 64 };
    const small = renderHook(() => useVideoPoster('video:small'));
    await emit(videos[1], 'loadeddata');
    expect(drawImage).toHaveBeenLastCalledWith(videos[1], 0, 0, 32, 64);
    expect(small.result.current.status).toBe('ready');
  });

  it('handles non-Error canvas failures and retries successfully', async () => {
    drawImage.mockImplementationOnce(() => { throw 'draw failed'; });
    const hook = renderHook(() => useVideoPoster('video:draw-retry'));
    await emit(videos[0], 'loadeddata');
    expect(hook.result.current.status).toBe('loading');
    await emit(videos[1], 'loadeddata');
    expect(hook.result.current.status).toBe('ready');
    expect(videos.every((video) => !video.getAttribute('src'))).toBe(true);
  });

  it('retries decode failures once and permits a later retry after failure', async () => {
    const hook = renderHook(() => useVideoPoster('video:retry'));
    await emit(videos[0], 'error');
    expect(videos).toHaveLength(2);
    await emit(videos[1], 'error');
    expect(hook.result.current.status).toBe('error');
    hook.unmount();
    const retry = renderHook(() => useVideoPoster('video:retry'));
    expect(videos).toHaveLength(3);
    await emit(videos[2], 'loadeddata');
    expect(retry.result.current.status).toBe('ready');
  });

  it('handles missing canvas and repeated timeouts without leaving work running', async () => {
    vi.useFakeTimers();
    contextAvailable = false;
    const noCanvas = renderHook(() => useVideoPoster('video:no-canvas'));
    await emit(videos[0], 'loadeddata');
    await emit(videos[1], 'loadeddata');
    expect(noCanvas.result.current.status).toBe('error');
    contextAvailable = true;
    const timeout = renderHook(() => useVideoPoster('video:timeout'));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_100); });
    expect(timeout.result.current.status).toBe('error');
    expect(videos).toHaveLength(4);
    expect(videos.every((video) => !video.getAttribute('src'))).toBe(true);
  });

  it('releases decode slots when canvas serialization throws', async () => {
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(() => { throw new Error('tainted canvas'); });
    const failed = renderHook(() => useVideoPoster('video:tainted'));
    await emit(videos[0], 'loadeddata');
    await emit(videos[1], 'loadeddata');
    expect(failed.result.current.status).toBe('error');
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue('data:image/jpeg;base64,bmV3');
    const next = renderHook(() => useVideoPoster('video:after-tainted'));
    await emit(videos[2], 'loadeddata');
    expect(next.result.current).toEqual({ status: 'ready', posterSrc: 'data:image/jpeg;base64,bmV3' });
  });

  it('evicts the least recently used poster after reaching the cache limit', async () => {
    const hook = renderHook(({ src }) => useVideoPoster(src), { initialProps: { src: 'video:lru-0' } });
    await emit(videos[0], 'loadeddata');
    for (let index = 1; index < 64; index += 1) {
      hook.rerender({ src: `video:lru-${index}` });
      await emit(videos[index], 'loadeddata');
      expect(hook.result.current.status).toBe('ready');
    }
    hook.rerender({ src: 'video:lru-0' });
    expect(videos).toHaveLength(64);
    hook.rerender({ src: 'video:lru-64' });
    await emit(videos[64], 'loadeddata');
    hook.rerender({ src: 'video:lru-0' });
    expect(hook.result.current.status).toBe('ready');
    expect(videos).toHaveLength(65);
    hook.rerender({ src: 'video:lru-1' });
    expect(videos).toHaveLength(66);
    await emit(videos[65], 'loadeddata');
    expect(hook.result.current.status).toBe('ready');
  });
});
