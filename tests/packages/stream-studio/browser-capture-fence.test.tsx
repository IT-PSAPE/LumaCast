// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBrowserCapture } from '../../../packages/stream-studio/src/features/capture/use-browser-capture';

afterEach(() => vi.unstubAllGlobals());

it('acknowledges late workspace frames and presents the first replacement frame before mounting', async () => {
  let listener!: (id: string, frame: ArrayBuffer, sequence: number, token: string) => void;
  let token: string | null = 'old';
  const ackBrowserSourceFrame = vi.fn();
  const api = { onBrowserSourceFrame: (callback: typeof listener) => { listener = callback; return () => {}; }, ackBrowserSourceFrame };
  const createUrl = vi.fn(() => 'blob:frame');
  const revokeUrl = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
  vi.stubGlobal('Image', class {
    constructor() {
      const image = document.createElement('img');
      Object.defineProperties(image, {
        naturalWidth: { value: 320 }, naturalHeight: { value: 180 }, decode: { value: () => Promise.resolve() },
      });
      return image;
    }
  });
  const images = { current: new Map<string, HTMLImageElement>() };
  const active = new Set(['source']);
  const status = vi.fn();
  const options = {
    api, allSources: [], allSourcesRef: { current: [] }, activeSourceIds: active, activeSourceIdsRef: { current: active },
    imageElements: images, runtimes: { current: new Map() }, runtimeRevision: 0, browserSessionRevision: 0,
    getReadyBrowserSession: () => null, getBrowserFrameToken: () => token, captureSessionGeneration: { current: 0 },
    attachRuntime: vi.fn(), stopRuntimeRaw: vi.fn(), setSourceStatus: status,
  };
  const { result, unmount } = renderHook(() => useBrowserCapture(options as never));
  act(() => result.current.resetBrowserCapture());
  token = 'new';
  act(() => {
    listener('source', new ArrayBuffer(1), 1, 'old');
    listener('source', new ArrayBuffer(1), 2, 'new');
    listener('source', new ArrayBuffer(1), 3, 'old');
  });
  expect(ackBrowserSourceFrame.mock.calls).toEqual([['source', 1], ['source', 3]]);
  const initial = document.createElement('img');
  images.current.set('source', initial);
  let dispose!: () => void;
  await act(async () => {
    dispose = result.current.onBrowserElement('source', initial);
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
  });
  expect(images.current.get('source')).not.toBe(initial);
  expect(status).toHaveBeenCalledWith('source', { state: 'ready' });
  expect(ackBrowserSourceFrame).toHaveBeenCalledWith('source', 2);
  dispose();
  unmount();
});
