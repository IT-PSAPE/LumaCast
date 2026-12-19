// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVideoFilmstrip } from '../../../apps/cast/renderer/features/playback/use-video-filmstrip';

const restoreProperties: Array<() => void> = [];
function defineProperty(object: object, name: string, descriptor: PropertyDescriptor) {
  const original = Object.getOwnPropertyDescriptor(object, name);
  Object.defineProperty(object, name, { configurable: true, ...descriptor });
  restoreProperties.push(() => {
    if (original) Object.defineProperty(object, name, original);
    else Reflect.deleteProperty(object, name);
  });
}

function installVideoDecoder() {
  const modes = new Map<string, 'error' | 'empty' | 'no-canvas' | 'seek-error' | 'hold'>();
  const loads: HTMLMediaElement[] = [];
  const pauses: HTMLMediaElement[] = [];
  const seekTimes = new WeakMap<HTMLMediaElement, number>();
  const drawImage = vi.fn();
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
    const video = [...loads].reverse().find((entry) => entry.getAttribute('src'));
    if (video && modes.get(video.getAttribute('src') ?? '') === 'no-canvas') return null;
    return { drawImage } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/jpeg;base64,${drawImage.mock.calls.length}`);
  defineProperty(HTMLVideoElement.prototype, 'videoWidth', { get: () => 1920 });
  defineProperty(HTMLVideoElement.prototype, 'videoHeight', { get: () => 1080 });
  defineProperty(HTMLMediaElement.prototype, 'duration', {
    get(this: HTMLMediaElement) { return modes.get(this.getAttribute('src') ?? '') === 'empty' ? 0 : 10; },
  });
  defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    get(this: HTMLMediaElement) { return seekTimes.get(this) ?? 0; },
    set(this: HTMLMediaElement, value: number) {
      seekTimes.set(this, value);
      const mode = modes.get(this.getAttribute('src') ?? '');
      queueMicrotask(() => this.dispatchEvent(new Event(mode === 'seek-error' ? 'error' : 'seeked')));
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    loads.push(this);
    const src = this.getAttribute('src');
    if (!src) return;
    const mode = modes.get(src);
    if (mode !== 'hold') queueMicrotask(() => this.dispatchEvent(new Event(mode === 'error' ? 'error' : 'loadeddata')));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { pauses.push(this); });
  return { modes, loads, pauses, drawImage, canvas };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const restore of restoreProperties.splice(0).reverse()) restore();
  vi.useRealTimers();
});

describe('video filmstrip extraction', () => {
  it('publishes frames progressively, shares extraction, and releases the decoder after completion', async () => {
    const decoder = installVideoDecoder();
    const first = renderHook(() => useVideoFilmstrip('video:shared'));
    const second = renderHook(() => useVideoFilmstrip('video:shared'));
    expect(first.result.current.status).toBe('loading');
    first.unmount();
    await waitFor(() => expect(second.result.current.status).toBe('ready'));
    expect(second.result.current.frames).toHaveLength(12);
    expect(second.result.current.frames[0]).toBe('data:image/jpeg;base64,1');
    expect(decoder.drawImage).toHaveBeenCalledTimes(12);
    expect(decoder.drawImage.mock.calls[0].slice(1)).toEqual([0, 0, 160, 90]);
    expect(decoder.pauses).toHaveLength(1);
    expect(decoder.pauses[0].hasAttribute('src')).toBe(false);
    expect(decoder.loads).toHaveLength(2);
    second.unmount();
    const remount = renderHook(() => useVideoFilmstrip('video:shared'));
    expect(remount.result.current.status).toBe('ready');
    expect(decoder.loads).toHaveLength(2);
  });

  it.each(['error', 'empty', 'no-canvas', 'seek-error'] as const)('reports %s and retries on a later selection', async (mode) => {
    const decoder = installVideoDecoder();
    const src = `video:failure-${mode}`;
    decoder.modes.set(src, mode);
    const hook = renderHook(({ source }) => useVideoFilmstrip(source), { initialProps: { source: src as string | undefined } });
    await waitFor(() => expect(hook.result.current.status).toBe('unavailable'));
    expect(hook.result.current.frames.length).toBe(mode === 'seek-error' ? 1 : 0);
    expect(decoder.pauses[0].hasAttribute('src')).toBe(false);
    hook.rerender({ source: undefined });
    expect(hook.result.current.status).toBe('unavailable');
    decoder.modes.delete(src);
    hook.rerender({ source: src });
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    expect(hook.result.current.frames).toHaveLength(12);
  });

  it('aborts an evicted pending decoder and ignores its late events', async () => {
    const decoder = installVideoDecoder();
    decoder.modes.set('video:held', 'hold');
    const held = renderHook(() => useVideoFilmstrip('video:held'));
    const video = decoder.loads[0];
    held.unmount();
    const hook = renderHook(({ source }) => useVideoFilmstrip(source), { initialProps: { source: 'video:evict-1' } });
    for (const source of ['video:evict-2', 'video:evict-3', 'video:evict-4', 'video:evict-5']) {
      await waitFor(() => expect(hook.result.current.status).toBe('ready'));
      hook.rerender({ source });
    }
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    expect(decoder.pauses).toContain(video);
    expect(video.hasAttribute('src')).toBe(false);
    await act(async () => { video.dispatchEvent(new Event('loadeddata')); });
    expect(hook.result.current.src).toBe('video:evict-5');
  });

  it('cleans up after a video load times out', async () => {
    vi.useFakeTimers();
    const decoder = installVideoDecoder();
    decoder.modes.set('video:timeout', 'hold');
    const hook = renderHook(() => useVideoFilmstrip('video:timeout'));
    await act(async () => { vi.advanceTimersByTime(4000); });
    expect(hook.result.current.status).toBe('unavailable');
    expect(decoder.pauses).toHaveLength(1);
    expect(decoder.pauses[0].hasAttribute('src')).toBe(false);
  });
});
