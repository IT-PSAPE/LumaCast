// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ndiOutputRecord, NDI_FRAME_DROP_REASONS, type NdiActiveSenderDiagnostics, type NdiDiagnostics, type SystemMetricsSnapshot } from '@lumacast/protocol';
import { ObservabilityPanel } from '@renderer/features/observability/observability-panel';
import { useMetricsStore, recordObsEvent } from '@renderer/features/observability/metrics-store';

const mocks = vi.hoisted(() => ({
  diagnostics: null as NdiDiagnostics | null,
  list: vi.fn(), read: vi.fn(), folder: vi.fn(), clipboard: vi.fn(),
}));
vi.mock('@renderer/contexts/app-context', () => ({ useNdiDiagnostics: () => mocks.diagnostics }));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: { obsListLogSessions: mocks.list, obsReadLogSession: mocks.read, obsOpenLogFolder: mocks.folder, writeClipboardText: mocks.clipboard },
  guarded: async (_label: string, call: () => Promise<unknown>) => call(),
}));

const current = { path: '/logs/current.log', fileName: 'current.log', sizeBytes: 1024, modifiedAtMs: 10000, isCurrent: true };
const old = { path: '/logs/old.log', fileName: 'old.log', sizeBytes: 512, modifiedAtMs: 9000, isCurrent: false };
const stageStats = { p50: 4, p95: 55, lastMs: 8, count: 1 };
const emptyStats = { p50: 0, p95: 0, lastMs: 0, count: 0 };
const pipeline = {
  frameAgeAtNativeSend: stageStats, signatureToNativeSend: stageStats, activateToNativeSend: emptyStats,
  takeToNativeSend: stageStats, captureToRendererSend: stageStats, rendererToMainIpc: stageStats,
  mainHandler: stageStats, mainToHostIpc: stageStats, directWorkerToHostIpc: emptyStats, hostToNative: stageStats,
  takeReasonToNativeSend: { sequential: stageStats, jump: emptyStats, crossItem: emptyStats, automation: emptyStats },
};
const sender: NdiActiveSenderDiagnostics = {
  senderName: 'Studio', width: 1920, height: 1080, withAlpha: true, asyncVideoSend: true,
  connectionCount: 0, tally: { onProgram: true, onPreview: false }, startedAtMs: 1000,
  performance: {
    framesCaptured: 100, framesSent: 95, framesReplayed: 2, framesRejected: 1, skippedCaptures: 3,
    framesDroppedBackpressure: 5, correctiveFrameRetries: 1,
    frameDrops: Object.fromEntries(NDI_FRAME_DROP_REASONS.map((key) => [key, key === 'backpressure' ? 5 : 0])) as NdiActiveSenderDiagnostics['performance']['frameDrops'],
    bytesReceived: 4096, cacheCopyBytes: 0, avgCaptureDurationMs: 2, avgReadbackDurationMs: 3, avgSendDurationMs: 4,
    p50SendDurationMs: 5, p95SendDurationMs: 17, p99SendDurationMs: 34, sendIntervalJitterMs: 6,
    lastFrameBytes: 1024, minFrameBytes: 0, maxFrameBytes: 2048, blackoutFramesSent: 1, pipeline,
  },
  audio: { audioFramesReceived: 4, audioFramesSent: 3, audioFramesDropped: 7, audioFramesRejected: 1, audioSamplesSent: 1024, audioSilenceFramesSent: 2, lastSampleRate: 48000, lastChannels: 2 },
};
const system: SystemMetricsSnapshot = {
  capturedAtMs: 10000, uptimeSeconds: 3660,
  main: { rssBytes: 4096, heapUsedBytes: 2048, heapTotalBytes: 4096, externalBytes: 1024, cpuPercent: 65,
    eventLoopLag: { lastMs: 1, p95Ms: 30, maxMs: 55, count: 3 } },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  mocks.diagnostics = null;
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.read.mockReset();
  mocks.folder.mockReset().mockResolvedValue(undefined);
  mocks.clipboard.mockReset().mockResolvedValue(undefined);
  window.localStorage.clear();
  useMetricsStore.setState({ events: [], videoQualities: {}, audioHealth: null, canvasRender: null, rendererMemory: null, systemMetrics: null, mirrorEventsToConsole: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const flush = async () => { await act(async () => {}); };
function stat(label: string) {
  const node = screen.getByText(label);
  return node.parentElement?.textContent;
}

describe('observability dashboard', () => {
  it('shows unavailable data then updates with live sender, playback, audio, render and memory metrics', async () => {
    const view = render(<ObservabilityPanel />);
    await flush();
    expect(screen.getByText('Waiting for NDI diagnostics.')).toBeTruthy();
    expect(screen.getByText('No video elements in the DOM.')).toBeTruthy();
    expect(screen.getByText(/Audio capture not initialized/)).toBeTruthy();
    expect(screen.getByText('performance.memory unavailable in this context.')).toBeTruthy();

    mocks.diagnostics = {
      runtimeLoaded: true, runtimePath: null, sourceStatus: 'live', lastError: 'Receiver disconnected',
      senders: { ...ndiOutputRecord(() => null), audience: sender },
      availabilityDrops: ndiOutputRecord((name) => ({ outputDisabled: name === 'stage' ? 3 : 0, senderUnavailable: 0 })),
    } as unknown as NdiDiagnostics;
    act(() => {
      useMetricsStore.getState().setVideoQualities([{ capturedAtMs: 10000, elementKey: 'video-1', src: '/clip.mp4', label: 'clip.mp4',
        droppedVideoFrames: 3, totalVideoFrames: 100, decodedFps: 23, isPlaying: true, hasAudio: true,
        readyState: 4, currentTimeSeconds: 3, durationSeconds: 10 }]);
      useMetricsStore.getState().setAudioHealth({ contextState: 'suspended', sampleRate: 48000, baseLatencyMs: 4, outputLatencyMs: 5, peakLevel: 1, rmsLevel: 0.5, clippingDetected: true, underrunCount: 2 });
      useMetricsStore.getState().setCanvasRender({ capturedAtMs: 10000, p50FrameIntervalMs: 16, p95FrameIntervalMs: 30, lastFrameIntervalMs: 20, overBudgetFrameCount: 2, mountedCanvasCount: 1, mountedVideoCount: 1, playingVideoCount: 1, visibilityState: 'visible', workbenchMode: 'show', drawerTab: 'deck', longTaskCount: 1, longTaskTotalMs: 70, lastLongTaskMs: 70, worstLongTaskMs: 70 });
      useMetricsStore.getState().setRendererMemory({ capturedAtMs: 10000, jsHeapSizeBytes: 1024, totalJSHeapSizeBytes: 2048, jsHeapLimitBytes: 4096 });
      useMetricsStore.getState().setSystemMetrics(system);
    });
    view.rerender(<ObservabilityPanel />);
    expect(screen.getByText('Audience · Studio')).toBeTruthy();
    expect(screen.getByText('Stage sender: inactive')).toBeTruthy();
    expect(screen.getByText('Receiver disconnected')).toBeTruthy();
    expect(screen.getByText('outputDisabled:3')).toBeTruthy();
    expect(screen.getByText('backpressure:5')).toBeTruthy();
    expect(stat('Backpressure drops')).toContain('5 (5.0%)');
    expect(stat('Frame age at native send')).toContain('4.0 / 55.0 · 8.0');
    expect(stat('Activate → native send')).toContain('—');
    expect(stat('Tally')).toContain('PGM · —');
    expect(stat('Audio format')).toContain('48000 Hz × 2ch');
    expect(stat('Audio frames submitted')).toContain('3');
    expect(stat('Audio queue drops')).toContain('7');
    expect(screen.getByText('clip.mp4')).toBeTruthy();
    expect(stat('Dropped')).toContain('3 (3.00%)');
    expect(stat('Clipping')).toContain('yes');
    expect(stat('Frame interval p95')).toContain('30.00 ms');
    expect(stat('CPU')).toContain('65.0%');
    expect(stat('Uptime')).toContain('1h 01m');
  });

  it('filters and clears timeline events and toggles log mirroring', async () => {
    render(<ObservabilityPanel />);
    await flush();
    act(() => { recordObsEvent('ndi', 'Sender started', { name: 'Studio' }); recordObsEvent('error', 'Disconnected', undefined, 'error'); });
    const timeline = screen.getByRole('heading', { name: 'Event timeline' }).closest('section')!;
    expect(within(timeline).getByText('Disconnected')).toBeTruthy();
    expect(within(timeline).getByText('{"name":"Studio"}')).toBeTruthy();
    fireEvent.click(within(timeline).getByRole('button', { name: 'NDI' }));
    expect(within(timeline).queryByText('Disconnected')).toBeNull();
    expect(within(timeline).getByText('Sender started')).toBeTruthy();
    fireEvent.click(within(timeline).getByRole('button', { name: 'Slides' }));
    expect(within(timeline).getByText('No events yet.')).toBeTruthy();
    fireEvent.click(within(timeline).getByRole('button', { name: 'Mirror to logs: off' }));
    expect(window.localStorage.getItem('obs-mirror-events-to-logs')).toBe('1');
    fireEvent.click(within(timeline).getByRole('button', { name: 'Clear' }));
    expect(useMetricsStore.getState().events).toEqual([]);
  });

  it('tails the current log, filters levels, switches to history and uses folder and clipboard actions', async () => {
    mocks.list.mockResolvedValue([old, current]);
    mocks.read.mockImplementation(async (path: string, offset: number) => path === old.path
      ? { lines: ['12:00 INFO archived'], nextOffset: 50 }
      : offset === -1 ? { lines: ['12:00 INFO started', '12:01 WARN slow'], nextOffset: 20 }
      : { lines: ['12:02 ERROR failed'], nextOffset: 40 });
    render(<ObservabilityPanel />);
    await flush();
    const logs = screen.getByRole('heading', { name: 'Logs' }).closest('section')!;
    expect(within(logs).getByText('12:00 INFO started')).toBeTruthy();
    expect(mocks.read).toHaveBeenCalledWith(current.path, -1, 2000);
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(mocks.read).toHaveBeenCalledWith(current.path, 20, 1000);
    expect(within(logs).getByText('12:02 ERROR failed')).toBeTruthy();
    fireEvent.click(within(logs).getByRole('button', { name: 'Warn' }));
    expect(within(logs).getByText('12:01 WARN slow')).toBeTruthy();
    expect(within(logs).queryByText('12:00 INFO started')).toBeNull();
    fireEvent.click(within(logs).getByRole('button', { name: /old.log/ }));
    await flush();
    fireEvent.click(within(logs).getByRole('button', { name: 'All' }));
    expect(within(logs).getByText('12:00 INFO archived')).toBeTruthy();
    fireEvent.click(within(logs).getByRole('button', { name: 'Copy path' }));
    fireEvent.click(within(logs).getByRole('button', { name: 'Open folder' }));
    expect(mocks.clipboard).toHaveBeenCalledWith(old.path);
    expect(mocks.folder).toHaveBeenCalled();
    const calls = mocks.read.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(mocks.read).toHaveBeenCalledTimes(calls);
  });

  it('recovers from an unreadable log after refresh and reports list and tail failures', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.list.mockRejectedValueOnce(new Error('list failed')).mockResolvedValue([current]);
    mocks.read.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce({ lines: ['12:00 INFO recovered'], nextOffset: 10 })
      .mockRejectedValueOnce(new Error('tail failed'));
    render(<ObservabilityPanel />);
    await flush();
    const logs = screen.getByRole('heading', { name: 'Logs' }).closest('section')!;
    expect(within(logs).getByRole('alert').textContent).toContain('Could not list log sessions');
    expect(within(logs).queryByText('No log sessions found.')).toBeNull();
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' }));
    await flush();
    expect(within(logs).getByRole('alert').textContent).toContain('Could not read');
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' }));
    await flush();
    expect(within(logs).getByText('12:00 INFO recovered')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(within(logs).getByRole('alert').textContent).toContain('Could not update live logs');
    mocks.read.mockResolvedValueOnce({ lines: ['12:01 INFO resumed'], nextOffset: 20 });
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(within(logs).queryByRole('alert')).toBeNull();
    expect(within(logs).getByText('12:01 INFO resumed')).toBeTruthy();
    mocks.list.mockRejectedValueOnce(new Error('list failed again'));
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).getByRole('alert').textContent).toContain('Could not list log sessions');
    expect(within(logs).getByText('12:01 INFO resumed')).toBeTruthy();
    mocks.read.mockResolvedValueOnce({ lines: ['12:02 INFO refreshed'], nextOffset: 30 });
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).queryByRole('alert')).toBeNull();
    expect(within(logs).getByText('12:02 INFO refreshed')).toBeTruthy();
    expect(error).toHaveBeenCalledWith('[obs] failed to list log sessions', expect.any(Error));
    expect(error).toHaveBeenCalledWith('[obs] failed to read log session', expect.any(Error));
    expect(error).toHaveBeenCalledWith('[obs] log tail failed', expect.any(Error));
  });

  it('keeps the log position while reading older lines and follows new lines at the bottom', async () => {
    mocks.list.mockResolvedValue([current]);
    let line = 0;
    mocks.read.mockImplementation(async () => ({ lines: [`12:00 INFO line ${++line}`], nextOffset: line * 10 }));
    render(<ObservabilityPanel />);
    await flush();
    const first = screen.getByText(/12:00 INFO line/);
    const container = first.parentElement!;
    let height = 100;
    Object.defineProperties(container, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 20 },
    });
    container.scrollTop = 10;
    fireEvent.scroll(container);
    height = 150;
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(container.scrollTop).toBe(10);
    container.scrollTop = 130;
    fireEvent.scroll(container);
    height = 180;
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(container.scrollTop).toBe(180);
  }, 15000);

  it('selects an available session after log rotation and clears removed sessions', async () => {
    const rotated = { ...current, path: '/logs/next.log', fileName: 'next.log' };
    mocks.list.mockResolvedValueOnce([current]).mockResolvedValueOnce([rotated]).mockResolvedValueOnce([]);
    mocks.read.mockImplementation(async (path: string) => ({ lines: [path], nextOffset: 10 }));
    render(<ObservabilityPanel />);
    await flush();
    const logs = screen.getByRole('heading', { name: 'Logs' }).closest('section')!;
    expect(within(logs).getByText(current.path)).toBeTruthy();
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).getByText(rotated.path)).toBeTruthy();
    expect(within(logs).queryByText(current.path)).toBeNull();
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).getByText('No log sessions found.')).toBeTruthy();
    expect(within(logs).getByText('No log lines.')).toBeTruthy();
    expect(within(logs).getByRole('button', { name: 'Copy path' }).hasAttribute('disabled')).toBe(true);
  }, 15000);
});
