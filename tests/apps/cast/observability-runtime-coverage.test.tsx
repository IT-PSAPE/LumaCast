// @vitest-environment jsdom
import { useEffect, type ReactNode } from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObservabilityPortProvider, useObservabilityPort } from '@renderer/contexts/observability-port';
import { useMetricsStore, recordObsEvent, type VideoQualitySample } from '@renderer/features/observability/metrics-store';
import { useObservabilityRuntime } from '@renderer/features/observability/observability-runtime';
import { colorForLevel, describeDetails, formatDuration, hideAddresses, lineColor } from '@renderer/features/observability/observability-format';
import {
  useAudioHealthCollector, useRendererMemoryCollector, useSystemMetricsCollector,
  useVideoQualityCollector, useWindowRefreshCollector,
} from '@renderer/features/observability/observability-collectors';

const mocks = vi.hoisted(() => ({
  system: vi.fn(),
  audio: vi.fn(),
  workbench: { workbenchMode: 'show' },
  pool: [] as Array<{ src: string; video: HTMLVideoElement; use: 'layer' | 'slide' }>,
}));

vi.mock('@lumacast/canvas', () => ({ listPoolVideos: () => mocks.pool }));

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { obsGetSystemMetrics: mocks.system } }));
vi.mock('@renderer/runtime/ndi-audio-capture', () => ({ getActiveNdiAudioContext: mocks.audio }));
vi.mock('@renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: mocks.workbench }) }));

let frames: Map<number, FrameRequestCallback>;
let frameId: number;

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
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  mocks.system.mockReset().mockResolvedValue({ uptimeSeconds: 2 });
  mocks.audio.mockReset().mockReturnValue(null);
  mocks.workbench.workbenchMode = 'show';
  mocks.pool = [];
  window.localStorage.clear();
  useMetricsStore.setState({ events: [], videoQualities: {}, audioHealth: null, windowRefresh: {}, rendererMemory: null, systemMetrics: null, mirrorEventsToConsole: false });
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
    recordObsEvent('playback', 'late', undefined, 'warn');
    recordObsEvent('stream', 'failed', { reason: 'offline' }, 'error');
    expect(log).toHaveBeenCalledWith('[obs] ndi :: started {"output":"audience"}');
    expect(warn).toHaveBeenCalledWith('[obs] playback :: late');
    expect(error).toHaveBeenCalledWith('[obs] stream :: failed {"reason":"offline"}');
    useMetricsStore.getState().setMirrorEventsToConsole(false);
    for (let index = 0; index < 501; index++) recordObsEvent('slide', `take ${index}`);
    const events = useMetricsStore.getState().events;
    expect(events).toHaveLength(500);
    expect(events[0].message).toBe('take 1');
    expect(events.at(-1)).toMatchObject({ message: 'take 500', capturedAtMs: 10_000, level: 'info' });
    expect(window.localStorage.getItem('obs-mirror-events-to-logs')).toBe('0');
    useMetricsStore.getState().clearEvents();
    expect(useMetricsStore.getState().events).toEqual([]);
  });

  it('writes problems of streams and recordings to the log although the rest is not written', () => {
    const lines = (['log', 'warn', 'error'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    recordObsEvent('stream', 'Live');
    recordObsEvent('ndi', 'NDI broke', undefined, 'error');
    recordObsEvent('stream', 'Slow', { kbps: 2000 }, 'warn');
    recordObsEvent('recording', 'Failed', undefined, 'error');
    expect(lines.map((line) => line.mock.calls)).toEqual([[], [['[obs] stream :: Slow {"kbps":2000}']], [['[obs] recording :: Failed']]]);
  });

  it('collapses repeats in a row, whatever they measured, and keeps different events apart', () => {
    const freeze = (page: string, durationMs: number) => recordObsEvent('system', 'Froze', { page, durationMs }, 'warn');
    freeze('Show', 210);
    vi.setSystemTime(12_000);
    freeze('Show', 340);
    freeze('Edit', 340);
    recordObsEvent('slide', 'Slide shown', { slide: 1 });
    recordObsEvent('slide', 'Slide shown', { slide: 2 });
    freeze('Edit', 340);
    expect(useMetricsStore.getState().events.map(({ details, count }) => [details, count])).toEqual([
      [{ page: 'Show', durationMs: 340 }, 2], [{ page: 'Edit', durationMs: 340 }, 1], [{ slide: 1 }, 1], [{ slide: 2 }, 1], [{ page: 'Edit', durationMs: 340 }, 1],
    ]);
    expect(useMetricsStore.getState().events[0]).toMatchObject({ firstCapturedAtMs: 10_000, capturedAtMs: 12_000 });
  });

  it('keeps stream keys and passwords out of events and out of the log', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    useMetricsStore.getState().setMirrorEventsToConsole(true);
    recordObsEvent('stream', 'Lost rtmp://live.example/app/SECRET', { reason: 'Could not reach srt://user:SECRET@host.example:9000?streamid=SECRET.' });
    expect(JSON.stringify(useMetricsStore.getState().events)).not.toContain('SECRET');
    expect(log).toHaveBeenCalledWith('[obs] stream :: Lost rtmp://live.example/… {"reason":"Could not reach srt://host.example:9000/…"}');
    expect(hideAddresses('see https://example.com or C:\\clips\\a.mp4')).toBe('see https://example.com or C:\\clips\\a.mp4');
  });

  it('never throws into the code that records', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => { recordObsEvent('system', 'odd', { loop }); recordObsEvent('system', 'odd', { loop }); }).not.toThrow();
    expect(error).toHaveBeenCalledWith('[obs] event could not be recorded', expect.any(Error));
  });

  it('reads details as words and leaves identifiers out', () => {
    expect(describeDetails({ overlayId: 'a1', id: 'b2', name: 'Lower third', durationMs: 1500, kbps: 2500, output: 'aux-1', loopEnabled: true, gone: null })).toEqual([
      { label: 'Name', value: 'Lower third' }, { label: 'Lasted', value: '1.5 s' }, { label: 'Speed', value: '2,500 kbps' },
      { label: 'Output', value: 'NDI output 3' }, { label: 'Loop enabled', value: 'Yes' },
    ]);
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
    expect(useMetricsStore.getState().audioHealth).toMatchObject({ peakLevel: 0, clippingDetected: false, sampleRate: 48000 });
    const first = Object.values(useMetricsStore.getState().videoQualities)[0] as VideoQualitySample;
    expect(first).toMatchObject({ place: 'window', label: 'clip.mp4', decodedFps: 0, isPlaying: true, hasAudio: false, durationSeconds: 0 });
    decoded = 50;
    samples = new Float32Array(1024).fill(1);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(Object.values(useMetricsStore.getState().videoQualities)[0]).toMatchObject({ elementKey: first.elementKey, decodedFps: 30 });
    expect(useMetricsStore.getState().audioHealth).toMatchObject({ peakLevel: 1, rmsLevel: 1, clippingDetected: true });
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
      useWindowRefreshCollector(active);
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
    const hook = renderHook(() => {
      useVideoQualityCollector(true);
      useWindowRefreshCollector(true);
    });
    const samples = Object.values(useMetricsStore.getState().videoQualities);
    expect(samples.map((sample) => sample.label)).toEqual(['video-1', 'http://[', 'video-3']);
    expect(samples.every((sample) => sample.totalVideoFrames === 0 && !sample.isPlaying)).toBe(true);
    runFrame(10);
    runFrame(26);
    hook.unmount();
    expect(frames.size).toBe(0);
  });

  it('tells videos of the video layer, of slides and of Stream apart, and finds the ones outside the document', () => {
    const layer = document.createElement('video');
    const slide = document.createElement('video');
    mocks.pool = [{ src: 'https://example.invalid/layer.mp4', video: layer, use: 'layer' }, { src: 'https://example.invalid/slide.mp4', video: slide, use: 'slide' }];
    for (const [key, value] of [['stageRuntimeSource', 'runtime-1'], ['stagePreviewRuntimeSource', 'runtime-2']]) {
      const video = document.createElement('video');
      Object.assign(video.dataset, { testObserver: 'true', stageSource: 'camera', [key]: value });
      document.body.append(video);
    }
    const hook = renderHook(() => useVideoQualityCollector(true));
    expect(Object.values(useMetricsStore.getState().videoQualities).map(({ place, label, sourceId }) => [place, label, sourceId])).toEqual([
      ['video-layer', 'layer.mp4', undefined], ['slide', 'slide.mp4', undefined],
      ['stream', 'video-3', 'camera'], ['stream-preview', 'video-4', 'camera'],
    ]);
    hook.unmount();
  });

  it('counts redraws for the page that is open, reports a freeze once and ignores the time the window was hidden', () => {
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const hook = renderHook(() => useWindowRefreshCollector(true));
    runFrame(10);
    runFrame(26);
    runFrame(86);
    // Three redraws were skipped, but nobody would call that a freeze.
    expect(useMetricsStore.getState().events).toEqual([]);
    mocks.workbench.workbenchMode = 'item-editor';
    hook.rerender();
    act(() => { vi.advanceTimersByTime(1000); });
    runFrame(386);
    expect(useMetricsStore.getState().windowRefresh).toEqual({
      show: { frames: 2, totalMs: 76, slowFrames: 1, longestMs: 60 },
      'item-editor': { frames: 1, totalMs: 300, slowFrames: 1, longestMs: 300 },
    });
    runFrame(686);
    expect(useMetricsStore.getState().events).toMatchObject([
      { category: 'system', level: 'warn', message: 'The window froze for a moment', details: { page: 'Edit', durationMs: 300 }, count: 1 },
    ]);
    visible.mockReturnValue('hidden');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    runFrame(5000);
    visible.mockReturnValue('visible');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); vi.advanceTimersByTime(1000); });
    runFrame(9000);
    runFrame(9016);
    expect(useMetricsStore.getState().windowRefresh['item-editor']).toMatchObject({ frames: 3, longestMs: 300 });
    expect(useMetricsStore.getState().events).toHaveLength(1);
    hook.unmount();
    expect(frames.size).toBe(0);
  });
});
