// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  measureFrameRate, publishStreamFigures, publishStreamSummary, useStatusFigures, useStreamSummary,
} from '@renderer/features/observability/status-figures';

const mocks = vi.hoisted(() => ({ figures: vi.fn() }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { getSystemFigures: mocks.figures } }));

let frames: FrameRequestCallback[];
function frame(time: number) {
  const pending = frames.splice(0);
  act(() => { pending.forEach((callback) => callback(time)); });
}

beforeEach(() => {
  frames = [];
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  mocks.figures.mockReset().mockResolvedValue({ cpuPercent: 12, memoryBytes: 2048, diskFreeBytes: 4096 });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  publishStreamFigures(null);
  publishStreamSummary(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('status figures', () => {
  it('polls while visible, measures frame rate, combines stream and system data, and stops when hidden', async () => {
    const visible = vi.spyOn(document, 'visibilityState', 'get');
    const online = vi.spyOn(navigator, 'onLine', 'get');
    const hook = renderHook(() => ({ figures: useStatusFigures(), summary: useStreamSummary() }));
    await act(async () => {});
    expect(hook.result.current.figures).toMatchObject({ network: 'online', cpuPercent: 12, memoryBytes: 2048, diskFreeBytes: 4096, fps: null });
    frame(10); frame(260); frame(510);
    await act(async () => {});
    expect(hook.result.current.figures.fps).toBe(4);
    act(() => {
      publishStreamFigures({ bitrateKbps: 5000, droppedFrames: 2, droppedPercent: 1, diskFreeBytes: 1024 });
      publishStreamSummary({ text: 'Recording', tone: 'success' });
      online.mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(hook.result.current.figures).toMatchObject({ network: 'offline', bitrateKbps: 5000, droppedFrames: 2, diskFreeBytes: 1024 });
    expect(hook.result.current.summary).toEqual({ text: 'Recording', tone: 'success' });
    act(() => {
      publishStreamSummary({ text: 'Recording', tone: 'success' });
      visible.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const count = mocks.figures.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(mocks.figures).toHaveBeenCalledTimes(count);
    act(() => {
      publishStreamFigures(null);
      publishStreamSummary(null);
      visible.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => {});
    expect(hook.result.current.figures).toMatchObject({ network: 'online', diskFreeBytes: 4096, bitrateKbps: undefined });
    expect(hook.result.current.summary).toBeNull();
    hook.unmount();
    const stopped = mocks.figures.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(4000); });
    expect(mocks.figures).toHaveBeenCalledTimes(stopped);
  });

  it('continues after polling errors and cancels measurements when hidden or disposed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.figures.mockRejectedValueOnce(new Error('IPC failed'));
    const hook = renderHook(() => useStatusFigures());
    await act(async () => {});
    expect(error).toHaveBeenCalledWith('[status] system figures poll failed', expect.any(Error));
    expect(hook.result.current.cpuPercent).toBeUndefined();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(hook.result.current.cpuPercent).toBe(12);
    hook.unmount();
    frame(100);
    const cancelled = measureFrameRate(100, () => true);
    frame(200);
    await expect(cancelled).resolves.toBeNull();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const hidden = measureFrameRate(100);
    frame(300);
    await expect(hidden).resolves.toBeNull();
  });
});
