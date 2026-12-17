import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  FRAME_RATE_BURST_MS,
  SYSTEM_FIGURES_INTERVAL_MS,
  measureFrameRate,
  publishStreamFigures,
  useStatusFigures,
} from '../../../../../../apps/cast/renderer/features/observability/status-figures';

const getSystemFigures = vi.fn();
let frameCallbacks: Array<(timestamp: number) => void> = [];
let visibility: DocumentVisibilityState = 'visible';

// Runs one animation frame per call at the given timestamp.
function frame(timestamp: number) {
  const pending = frameCallbacks;
  frameCallbacks = [];
  for (const callback of pending) callback(timestamp);
}

// One burst at 60 Hz, a little longer than the burst window.
function runBurst() {
  for (let t = 0; t <= FRAME_RATE_BURST_MS + 40; t += 1000 / 60) frame(t);
}

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  frameCallbacks = [];
  visibility = 'visible';
  getSystemFigures.mockResolvedValue({ cpuPercent: 7, memoryBytes: 2 ** 30, diskFreeBytes: null });
  (window as unknown as { castApi: unknown }).castApi = { getSystemFigures };
  vi.stubGlobal('requestAnimationFrame', (callback: (timestamp: number) => void) => { frameCallbacks.push(callback); return frameCallbacks.length; });
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  publishStreamFigures(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getSystemFigures.mockReset();
});

describe('measureFrameRate', () => {
  it('counts frames over one burst', async () => {
    const result = measureFrameRate(FRAME_RATE_BURST_MS);
    runBurst();
    const fps = await result;
    expect(fps).toBeGreaterThan(58);
    expect(fps).toBeLessThan(62);
  });

  it('gives up when hidden or cancelled', async () => {
    const hidden = measureFrameRate(FRAME_RATE_BURST_MS);
    visibility = 'hidden';
    frame(0);
    expect(await hidden).toBeNull();
    visibility = 'visible';
    const cancelled = measureFrameRate(FRAME_RATE_BURST_MS, () => true);
    frame(0);
    expect(await cancelled).toBeNull();
  });
});

describe('useStatusFigures', () => {
  it('starts with nothing measured but the network, then fills in CPU, memory and frame rate', async () => {
    const { result } = renderHook(() => useStatusFigures());
    expect(result.current).toMatchObject({ network: 'online', cpuPercent: undefined, memoryBytes: undefined, fps: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current).toMatchObject({ cpuPercent: 7, memoryBytes: 2 ** 30 });
    await act(async () => { runBurst(); });
    expect(Math.round(result.current.fps ?? 0)).toBe(60);
  });

  it('polls about every two seconds and pauses while the window is hidden', async () => {
    renderHook(() => useStatusFigures());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSystemFigures).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(SYSTEM_FIGURES_INTERVAL_MS); });
    expect(getSystemFigures).toHaveBeenCalledTimes(2);

    act(() => setVisibility('hidden'));
    await act(async () => { await vi.advanceTimersByTimeAsync(SYSTEM_FIGURES_INTERVAL_MS * 5); });
    expect(getSystemFigures).toHaveBeenCalledTimes(2);
    // A burst that was in flight ends at its next frame and no new one starts.
    frame(0);
    expect(frameCallbacks).toHaveLength(0);

    act(() => setVisibility('visible'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSystemFigures).toHaveBeenCalledTimes(3);
  });

  it('only runs animation frames during a burst, not between bursts', async () => {
    renderHook(() => useStatusFigures());
    await act(async () => { runBurst(); });
    expect(frameCallbacks).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(SYSTEM_FIGURES_INTERVAL_MS / 2); });
    expect(frameCallbacks).toHaveLength(0);
  });

  it('follows online and offline events', () => {
    const { result } = renderHook(() => useStatusFigures());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(result.current.network).toBe('offline');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(result.current.network).toBe('online');
  });

  it('lets a later slice supply bitrate, dropped frames and recording disk space', async () => {
    const { result } = renderHook(() => useStatusFigures());
    act(() => publishStreamFigures({ bitrateKbps: 6000, droppedFrames: 3, droppedPercent: 0.1, diskFreeBytes: 214e9 }));
    expect(result.current).toMatchObject({ bitrateKbps: 6000, droppedFrames: 3, droppedPercent: 0.1, diskFreeBytes: 214e9 });
    act(() => publishStreamFigures(null));
    expect(result.current.bitrateKbps).toBeUndefined();
    expect(result.current.diskFreeBytes).toBeUndefined();
  });

  it('survives a failing poll', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getSystemFigures.mockRejectedValue(new Error('gone'));
    const { result } = renderHook(() => useStatusFigures());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.cpuPercent).toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
