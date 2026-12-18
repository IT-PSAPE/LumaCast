// @vitest-environment jsdom
import { useEffect, type ReactNode } from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObservabilityPortProvider, useObservabilityPort } from '@renderer/contexts/observability-port';
import { useMetricsStore, recordObsEvent, type VideoQualitySample } from '@renderer/features/observability/metrics-store';
import { useObservabilityRuntime } from '@renderer/features/observability/observability-runtime';
import { colorForLevel, formatDuration, lineColor } from '@renderer/features/observability/observability-format';
import {
  useAudioHealthCollector, useCanvasRenderCollector, useRendererMemoryCollector,
  useSystemMetricsCollector, useVideoQualityCollector,
} from '@renderer/features/observability/observability-collectors';

const mocks = vi.hoisted(() => ({
  system: vi.fn(),
  audio: vi.fn(),
  workbench: { workbenchMode: 'show', drawerTab: 'deck' },
}));

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { obsGetSystemMetrics: mocks.system } }));
vi.mock('@renderer/runtime/ndi-audio-capture', () => ({ getActiveNdiAudioContext: mocks.audio }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: mocks.workbench }) }));

let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let observerCallback: PerformanceObserverCallback | undefined;
let disconnect: ReturnType<typeof vi.fn>;
let observe: ReturnType<typeof vi.fn>;

function runFrame(time: number) {
  const pending = [...frames.values()];
  frames.clear();
  act(() => { for (const callback of pending) callback(time); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  frames = new Map();
  frameId = 0;
  observerCallback = undefined;
  disconnect = vi.fn();
  observe = vi.fn();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.stubGlobal('PerformanceObserver', class {
    constructor(callback: PerformanceObserverCallback) { observerCallback = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  mocks.system.mockReset().mockResolvedValue({ uptimeSeconds: 2 });
  mocks.audio.mockReset().mockReturnValue(null);
  mocks.workbench.workbenchMode = 'show';
  mocks.workbench.drawerTab = 'deck';
  window.localStorage.clear();
  useMetricsStore.setState({ events: [], videoQualities: {}, audioHealth: null, canvasRender: null, rendererMemory: null, systemMetrics: null, mirrorEventsToConsole: false });
});
afterEach(() => {
  cleanup();
  document.querySelectorAll('[data-test-observer]').forEach((element) => element.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('observability event and port contracts', () => {
  it('formats elapsed time and distinguishes log severities', () => {
    expect(formatDuration(59_999)).toBe('0m 59s');
    expect(formatDuration(3_599_999)).toBe('59m 59s');
    expect(formatDuration(3_600_000)).toBe('1h 00m');
    expect(colorForLevel('info')).toBe('text-secondary');
    expect(colorForLevel('warn')).toBe('text-warning');
    expect(colorForLevel('error')).toBe('text-error');
    expect(lineColor('12:00 INFO ready')).toBe('');
    expect(lineColor('12:00 WARN late')).toBe('text-warning');
    expect(lineColor('12:00 ERROR failed')).toBe('text-error');
  });

  it('keeps the most recent events and mirrors each severity only when enabled', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    recordObsEvent('system', 'not mirrored');
    expect(log).not.toHaveBeenCalled();
    useMetricsStore.getState().setMirrorEventsToConsole(true);
    expect(window.localStorage.getItem('obs-mirror-events-to-logs')).toBe('1');
    recordObsEvent('ndi', 'started', { output: 'audience' });
    recordObsEvent('audio', 'late', undefined, 'warn');
    recordObsEvent('error', 'failed', { reason: 'offline' }, 'error');
    expect(log).toHaveBeenCalledWith('[obs] ndi :: started {"output":"audience"}');
    expect(warn).toHaveBeenCalledWith('[obs] audio :: late');
    expect(error).toHaveBeenCalledWith('[obs] error :: failed {"reason":"offline"}');
    useMetricsStore.getState().setMirrorEventsToConsole(false);
    for (let index = 0; index < 201; index++) recordObsEvent('slide', `take ${index}`);
    const events = useMetricsStore.getState().events;
    expect(events).toHaveLength(200);
    expect(events[0].message).toBe('take 1');
    expect(events.at(-1)).toMatchObject({ message: 'take 200', capturedAtMs: 10_000, level: 'info' });
    expect(window.localStorage.getItem('obs-mirror-events-to-logs')).toBe('0');
    useMetricsStore.getState().clearEvents();
    expect(useMetricsStore.getState().events).toEqual([]);
  });

  it('delivers the provided port and reports missing providers', () => {
    const record = vi.fn();
    const port = { record };
    function Consumer({ children }: { children?: ReactNode }) {
      const current = useObservabilityPort();
      useEffect(() => { current.record('layer', 'selected'); }, [current]);
      return children;
    }
    render(<ObservabilityPortProvider port={port}><Consumer /></ObservabilityPortProvider>);
    expect(record).toHaveBeenCalledWith('layer', 'selected');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Consumer />)).toThrow('ObservabilityPortProvider is missing');
  });
});

describe('always-on collectors', () => {
  it('samples IPC, heap, video and audio, then tears down polling', async () => {
    const memory = { usedJSHeapSize: 1024, totalJSHeapSize: 2048, jsHeapSizeLimit: 4096 };
    Object.defineProperty(performance, 'memory', { configurable: true, value: memory });
    let decoded = 20;
    const video = document.createElement('video');
    video.dataset.testObserver = 'true';
    video.src = 'https://example.invalid/media/clip.mp4';
    Object.defineProperties(video, {
      paused: { configurable: true, value: false },
      readyState: { configurable: true, value: 4 },
      duration: { configurable: true, value: Infinity },
      currentTime: { configurable: true, value: 3 },
      getVideoPlaybackQuality: { configurable: true, value: () => ({ totalVideoFrames: decoded, droppedVideoFrames: 2 }) },
      mozHasAudio: { configurable: true, value: false },
    });
    document.body.append(video);
    let samples = new Float32Array(1024);
    const ctx = { state: 'running', sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.02 };
    const analyser = { getFloatTimeDomainData: (buffer: Float32Array) => buffer.set(samples) };
    mocks.audio.mockReturnValue({ ctx, analyser });
    const hook = renderHook(() => useObservabilityRuntime());
    await act(async () => {});
    expect(useMetricsStore.getState().systemMetrics).toEqual({ uptimeSeconds: 2 });
    expect(useMetricsStore.getState().rendererMemory).toMatchObject({ jsHeapSizeBytes: 1024, totalJSHeapSizeBytes: 2048 });
    expect(useMetricsStore.getState().audioHealth).toMatchObject({ underrunCount: 1, clippingDetected: false, sampleRate: 48000 });
    const first = Object.values(useMetricsStore.getState().videoQualities)[0] as VideoQualitySample;
    expect(first).toMatchObject({ label: 'clip.mp4', decodedFps: 0, isPlaying: true, hasAudio: false, durationSeconds: 0 });
    decoded = 50;
    samples = new Float32Array(1024).fill(1);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(Object.values(useMetricsStore.getState().videoQualities)[0]).toMatchObject({ elementKey: first.elementKey, decodedFps: 30 });
    expect(useMetricsStore.getState().audioHealth).toMatchObject({ peakLevel: 1, rmsLevel: 1, clippingDetected: true, underrunCount: 1 });
    samples.fill(0);
    ctx.state = 'suspended';
    video.remove();
    mocks.audio.mockReturnValue(null);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(useMetricsStore.getState().videoQualities).toEqual({});
    expect(useMetricsStore.getState().audioHealth).toBeNull();
    expect(mocks.system).toHaveBeenCalledTimes(2);
    hook.unmount();
    expect(frames.size).toBe(0);
    expect(disconnect).toHaveBeenCalled();
    const count = mocks.system.mock.calls.length;
    act(() => { vi.advanceTimersByTime(5000); });
    expect(mocks.system).toHaveBeenCalledTimes(count);
    Reflect.deleteProperty(performance, 'memory');
  });

  it('handles missing metrics, failed IPC and stopping in-flight polling', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let resolve!: (value: unknown) => void;
    mocks.system.mockRejectedValueOnce(new Error('IPC unavailable')).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const hook = renderHook(({ active }) => {
      useSystemMetricsCollector(active);
      useRendererMemoryCollector(active);
      useVideoQualityCollector(active);
      useAudioHealthCollector(active);
      useCanvasRenderCollector(active);
    }, { initialProps: { active: false } });
    expect(mocks.system).not.toHaveBeenCalled();
    hook.rerender({ active: true });
    await act(async () => {});
    expect(error).toHaveBeenCalledWith('[obs] system metrics poll failed', expect.any(Error));
    expect(useMetricsStore.getState().rendererMemory).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2000); });
    hook.rerender({ active: false });
    await act(async () => { resolve({ uptimeSeconds: 100 }); });
    expect(useMetricsStore.getState().systemMetrics).toBeNull();
    expect(frames.size).toBe(0);
  });

  it('labels videos without usable URLs and samples without playback quality support', () => {
    for (const src of ['', 'http://[', 'https://example.invalid/']) {
      const video = document.createElement('video');
      video.dataset.testObserver = 'true';
      Object.defineProperties(video, {
        src: { configurable: true, value: src },
        currentSrc: { configurable: true, value: '' },
        getVideoPlaybackQuality: { configurable: true, value: undefined },
      });
      document.body.append(video);
    }
    vi.stubGlobal('PerformanceObserver', undefined);
    const hook = renderHook(() => {
      useVideoQualityCollector(true);
      useCanvasRenderCollector(true);
    });
    const samples = Object.values(useMetricsStore.getState().videoQualities);
    expect(samples.map((sample) => sample.label)).toEqual(['video-1', 'http://[', 'video-3']);
    expect(samples.every((sample) => sample.totalVideoFrames === 0 && !sample.isPlaying)).toBe(true);
    runFrame(10);
    runFrame(26);
    hook.unmount();
    expect(frames.size).toBe(0);
  });

  it('reports frame gaps and long tasks with current workbench context and resumes after visibility changes', () => {
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const canvas = document.createElement('canvas');
    canvas.dataset.testObserver = 'true';
    document.body.append(canvas);
    const video = document.createElement('video');
    video.dataset.testObserver = 'true';
    Object.defineProperties(video, {
      paused: { configurable: true, value: false },
      ended: { configurable: true, value: false },
      readyState: { configurable: true, value: 3 },
    });
    document.body.append(video);
    const hook = renderHook(() => useCanvasRenderCollector(true));
    expect(observe).toHaveBeenCalledWith({ entryTypes: ['longtask'] });
    runFrame(10);
    runFrame(70);
    mocks.workbench.workbenchMode = 'settings';
    mocks.workbench.drawerTab = 'image';
    hook.rerender();
    act(() => { vi.advanceTimersByTime(500); });
    runFrame(90);
    expect(useMetricsStore.getState().canvasRender).toMatchObject({
      p50FrameIntervalMs: 60, p95FrameIntervalMs: 60, overBudgetFrameCount: 1,
      mountedCanvasCount: 1, mountedVideoCount: 1, playingVideoCount: 1, workbenchMode: 'settings', drawerTab: 'image',
    });
    act(() => {
      observerCallback?.({ getEntries: () => [{ duration: 80 }, { duration: 60 }] } as unknown as PerformanceObserverEntryList, {} as PerformanceObserver);
    });
    expect(useMetricsStore.getState().events.map((event) => event.message)).toEqual([
      'Renderer rAF gap threshold exceeded', 'Renderer long task threshold exceeded',
    ]);
    visible.mockReturnValue('hidden');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    runFrame(500);
    act(() => { observerCallback?.({ getEntries: () => [{ duration: 100 }] } as unknown as PerformanceObserverEntryList, {} as PerformanceObserver); });
    visible.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    runFrame(1000);
    expect(useMetricsStore.getState().events).toHaveLength(2);
    hook.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it('continues sampling if long-task observation is unsupported', () => {
    observe.mockImplementation(() => { throw new Error('unsupported'); });
    const hook = renderHook(() => useCanvasRenderCollector(true));
    expect(disconnect).toHaveBeenCalled();
    runFrame(1);
    runFrame(17);
    hook.unmount();
    expect(frames.size).toBe(0);
  });
});
