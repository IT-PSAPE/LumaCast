// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { OnlineVideoState } from '@lumacast/stream-model';
import { useBrowserSessions } from '../../../packages/stream-studio/src/features/capture/use-browser-sessions';
import { onlineVideoState } from '../../../packages/stream-studio/src/source/online-video-playback';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it('fences cancelled pages immediately and accepts a replacement frame before load finishes', async () => {
  const first = deferred(), second = deferred();
  const createBrowserSource = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const api = { onOnlineVideoState: () => () => undefined, createBrowserSource, closeBrowserSource: vi.fn().mockResolvedValue(undefined),
    setBrowserSourceActivity: vi.fn().mockResolvedValue(undefined) };
  const source = { id: 'source', kind: 'browser', url: 'https://example.com/' };
  const options = { api: api as never, sources: [source] as never, activeSourceIds: new Set(['source']),
    playbackSourceIds: new Set<string>(), defaultViewport: { width: 1280, height: 720 }, frameRateForSource: () => 30, onError: vi.fn() };
  const { result, rerender, unmount } = renderHook((params) => useBrowserSessions(params), { initialProps: options });
  const oldToken = createBrowserSource.mock.calls[0][4] as string;
  expect(result.current.getFrameToken('source')).toBe(oldToken);
  expect(result.current.getReadySession('source')).toBeNull();
  act(() => result.current.reset());
  expect(result.current.getFrameToken('source')).toBeNull();
  rerender({ ...options, sources: [{ ...source }] as never });
  expect(result.current.getFrameToken('source')).toBeNull();
  await act(async () => { first.resolve(); await first.promise; });
  const newToken = createBrowserSource.mock.calls[1][4] as string;
  expect(newToken).not.toBe(oldToken);
  expect(result.current.getFrameToken('source')).toBe(newToken);
  expect(result.current.getReadySession('source')).toBeNull();
  await act(async () => { second.resolve(); await second.promise; });
  expect(result.current.getFrameToken('source')).toBe(newToken);
  expect(result.current.getReadySession('source')).not.toBeNull();
  unmount();
});

it('keeps an online video open when the canvas changes, and forgets its playback once it closes', async () => {
  let report!: (id: string, state: OnlineVideoState, token: string) => void;
  const api = { onOnlineVideoState: (listener: typeof report) => { report = listener; return () => undefined; },
    createBrowserSource: vi.fn().mockResolvedValue(undefined), closeBrowserSource: vi.fn().mockResolvedValue(undefined),
    setBrowserSourceActivity: vi.fn().mockResolvedValue(undefined) };
  const options = { api: api as never, sources: [{ id: 'video', kind: 'online-video', url: 'https://youtu.be/M7lc1UVf-VE' }] as never,
    activeSourceIds: new Set(['video']), playbackSourceIds: new Set(['video']), defaultViewport: { width: 1280, height: 720 },
    frameRateForSource: () => 30, onError: vi.fn() };
  const { rerender, unmount } = renderHook((params) => useBrowserSessions(params), { initialProps: options });
  await act(async () => undefined);
  act(() => report('video', { paused: false, ended: false, currentTime: 1, duration: 9 }, api.createBrowserSource.mock.calls[0][4]));
  await act(async () => rerender({ ...options, defaultViewport: { width: 1080, height: 1920 } }));
  expect(api.createBrowserSource).toHaveBeenCalledOnce();
  expect(api.closeBrowserSource).not.toHaveBeenCalled();
  expect(onlineVideoState('video')?.paused).toBe(false);
  await act(async () => rerender({ ...options, sources: [] as never }));
  expect(api.closeBrowserSource).toHaveBeenCalledWith('video');
  expect(onlineVideoState('video')).toBeNull();
  unmount();
});
