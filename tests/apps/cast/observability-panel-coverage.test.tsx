// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ndiOutputRecord, NDI_FRAME_DROP_REASONS, type NdiActiveSenderDiagnostics, type NdiDiagnostics, type SystemMetricsSnapshot } from '@lumacast/protocol';
import { ObservabilityPanel } from '@renderer/features/observability/observability-panel';
import { publishStreamFigures, publishStreamSourceNames, publishStreamSummary } from '@renderer/features/observability/status-figures';
import { useMetricsStore, recordObsEvent } from '@renderer/features/observability/metrics-store';

const mocks = vi.hoisted(() => ({
  diagnostics: null as NdiDiagnostics | null,
  status: {} as Record<string, { kind: string }>,
  list: vi.fn(), read: vi.fn(), folder: vi.fn(), clipboard: vi.fn(),
}));
vi.mock('@renderer/contexts/app-context', () => ({ useNdiDiagnostics: () => mocks.diagnostics, useNdiOutputStatus: () => mocks.status }));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ mediaAssets: [{ src: 'cast-media://clip', name: 'Welcome clip' }] }) }));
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
    frameDrops: Object.fromEntries(NDI_FRAME_DROP_REASONS.map((key) => [key, key === 'backpressure' ? 5 : key === 'captureFailed' ? 2 : 0])) as NdiActiveSenderDiagnostics['performance']['frameDrops'],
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
  mocks.status = ndiOutputRecord(() => ({ kind: 'off' }));
  publishStreamSummary(null);
  publishStreamFigures(null);
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.read.mockReset();
  mocks.folder.mockReset().mockResolvedValue(undefined);
  mocks.clipboard.mockReset().mockResolvedValue(undefined);
  window.localStorage.clear();
  useMetricsStore.setState({ events: [], videoQualities: {}, audioHealth: null, windowRefresh: {}, rendererMemory: null, systemMetrics: null, mirrorEventsToConsole: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const flush = async () => { await act(async () => {}); };
const open = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
const stat = (label: string) => screen.getByText(label).parentElement?.textContent;
const row = (table: string, name: RegExp) => within(screen.getByRole('table', { name: table })).getByRole('row', { name }).textContent;
const eventRows = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

describe('observability dashboard', () => {
  it('shows what is sent and saved, and the NDI senders with their details folded away', async () => {
    const view = render(<ObservabilityPanel />);
    await flush();
    expect(screen.getByText('Waiting for NDI…')).toBeTruthy();
    expect(screen.getByText('Nothing is streaming or recording.')).toBeTruthy();

    mocks.diagnostics = {
      runtimeLoaded: true, runtimePath: '/opt/ndi.so', sourceStatus: 'live', lastError: 'Receiver disconnected',
      senders: { ...ndiOutputRecord(() => null), audience: sender },
      availabilityDrops: ndiOutputRecord(() => ({ outputDisabled: 3, senderUnavailable: 0 })),
    } as unknown as NdiDiagnostics;
    mocks.status = { ...mocks.status, audience: { kind: 'ready' } };
    act(() => {
      publishStreamSummary({ text: 'Live · Recording', tone: 'success' });
      publishStreamFigures({ bitrateKbps: 4500, recordingDroppedFrames: 2 });
    });
    view.rerender(<ObservabilityPanel />);
    expect(screen.getByText('Live · Recording')).toBeTruthy();
    expect(stat('Sending')).toContain('4,500 kbps');
    expect(stat('Frames missed by the recording')).toContain('2');
    // Not measured is not zero.
    expect(screen.queryByText('Frames missed by the replay')).toBeNull();

    expect(screen.getByRole('alert').textContent).toContain('Receiver disconnected');
    expect(within(screen.getByRole('group', { name: 'Stage NDI output' })).getByText('Off')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'NDI output 3 NDI output' })).toBeNull();
    const audience = within(screen.getByRole('group', { name: 'Audience NDI output' }));
    expect(audience.getByText('Studio')).toBeTruthy();
    expect(audience.getByText('Ready, nobody is watching')).toBeTruthy();
    expect(stat('At the receiver')).toContain('On program');
    expect(stat('Frames missed')).toContain('7 (6.9%)');
    expect(stat('Sound')).toContain('48,000 Hz, 2 ch');
    expect(stat('Audio queue drops')).toContain('7');
    expect(screen.queryByText('Send, p99')).toBeNull();
    fireEvent.click(audience.getByRole('button', { name: 'Technical details' }));
    expect(stat('Send, p99')).toContain('34.0 ms');
    expect(stat('Why frames were missed:')).toContain('Still sending the last frame: 5, Picture not captured: 2');
    expect(row('Delay', /^Frame age when sent/)).toBe('Frame age when sent4.055.08.0');
    expect(row('Delay', /^Slide activated/)).toBe('Slide activated to sentNot measured');
  });

  it('says which page and which video each performance figure is about', async () => {
    render(<ObservabilityPanel />);
    await flush();
    open('Performance');
    for (const page of ['Show', 'Stream', 'Edit']) expect(row('Window refresh by page', new RegExp(`^${page}`))).toBe(`${page}Not opened yet`);
    expect(screen.getByText('No video is open.')).toBeTruthy();
    expect(screen.getByText('No sound or video has been opened in Show yet.')).toBeTruthy();
    const video = { capturedAtMs: 10000, droppedVideoFrames: 3, totalVideoFrames: 100, decodedFps: 24.6, isPlaying: true, hasAudio: true, readyState: 4, currentTimeSeconds: 63, durationSeconds: 3700 };
    act(() => {
      publishStreamSourceNames({ cam: 'Front camera' });
      useMetricsStore.getState().setVideoQualities([
        { ...video, elementKey: 'v1', place: 'stream', sourceId: 'cam', src: '', label: 'video-1', durationSeconds: 0, isPlaying: false },
        { ...video, elementKey: 'v2', place: 'video-layer', src: 'cast-media://clip', label: 'clip' },
      ]);
      useMetricsStore.getState().setAudioHealth({ contextState: 'suspended', sampleRate: 48000, baseLatencyMs: 4, outputLatencyMs: 5, peakLevel: 1, rmsLevel: 0.5, clippingDetected: true });
      useMetricsStore.getState().setWindowRefresh({ show: { frames: 600, totalMs: 10_000, slowFrames: 60, longestMs: 1200 }, settings: { frames: 60, totalMs: 1000, slowFrames: 0, longestMs: 17 } });
      useMetricsStore.getState().setRendererMemory({ capturedAtMs: 10000, jsHeapSizeBytes: 1024, totalJSHeapSizeBytes: 2048, jsHeapLimitBytes: 4096 });
      useMetricsStore.getState().setSystemMetrics(system);
    });
    expect(row('Window refresh by page', /^Show/)).toBe('Show60/s60 (10.0%)1.2 s');
    expect(row('Window refresh by page', /^Settings/)).toBe('Settings60/s0 (0.0%)17 ms');
    expect(row('Videos', /^Welcome clip/)).toBe('Welcome clipShow, video layer1:03 / 1:01:4025/s3 of 100');
    expect(row('Videos', /^Front camera/)).toBe('Front cameraStreamLiveNot playing3 of 100');
    expect(stat('State')).toContain('Paused');
    expect(stat('Clipping')).toContain('Yes');
    expect(stat('Delay')).toContain('9 ms');
    expect(stat('Background CPU')).toContain('65.0%');
    expect(stat('Open for')).toContain('1h 01m');
  });

  it('finds an error under its category and among the errors, counts repeats and clears', async () => {
    render(<ObservabilityPanel />);
    await flush();
    open('Events');
    expect(screen.getByText('No events yet')).toBeTruthy();
    act(() => {
      recordObsEvent('ndi', 'NDI sender started', { output: 'stage', senderName: 'Studio' });
      recordObsEvent('stream', 'Stream is live', { output: 'YouTube' });
      recordObsEvent('stream', 'Stream failed', { output: 'YouTube', reason: 'Refused' }, 'error');
      recordObsEvent('stream', 'Stream failed', { output: 'YouTube', reason: 'Refused' }, 'error');
    });
    expect(eventRows()).toHaveLength(3);
    expect(eventRows()[0]).toMatch(/Stream failed2 times since .*Output: YouTubeReason: Refused$/);
    expect(eventRows()[2]).toMatch(/NDI sender startedOutput: StageSender: Studio$/);

    const choose = async (name: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Show events from' }));
      await flush();
      const option = screen.getByRole('option', { name });
      fireEvent.pointerDown(option, { pointerType: 'mouse' });
      fireEvent.click(option);
      await flush();
    };
    await choose('Stream');
    expect(eventRows()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Error' }));
    expect(eventRows()).toHaveLength(1);
    await choose('Automations');
    expect(screen.getByText('No matching events')).toBeTruthy();
    await choose('Everything');
    expect(eventRows()).toHaveLength(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Write every event to the log file' }));
    expect(window.localStorage.getItem('obs-mirror-events-to-logs')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(useMetricsStore.getState().events).toEqual([]);
  });

  it('tails the current log, filters levels, switches to history and uses folder and clipboard actions', async () => {
    mocks.list.mockResolvedValue([old, current]);
    mocks.read.mockImplementation(async (path: string, offset: number) => path === old.path
      ? { lines: ['12:00 INFO archived'], nextOffset: 50 }
      : offset === -1 ? { lines: ['12:00 INFO started', '12:01 WARN slow'], nextOffset: 20 }
      : { lines: ['12:02 ERROR failed'], nextOffset: 40 });
    render(<ObservabilityPanel />);
    open('Logs');
    await flush();
    const logs = screen.getByRole('tabpanel', { name: 'Logs' });
    expect(within(logs).getByText('12:00 INFO started')).toBeTruthy();
    expect(mocks.read).toHaveBeenCalledWith(current.path, -1, 2000);
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(mocks.read).toHaveBeenCalledWith(current.path, 20, 1000);
    expect(within(logs).getByText('12:02 ERROR failed')).toBeTruthy();
    fireEvent.click(within(logs).getByRole('button', { name: 'Warning' }));
    expect(within(logs).getByText('12:01 WARN slow')).toBeTruthy();
    expect(within(logs).queryByText('12:00 INFO started')).toBeNull();
    fireEvent.click(within(logs).getByRole('combobox', { name: 'Log session' }));
    await flush();
    const earlier = screen.getByRole('option', { name: new Date(old.modifiedAtMs).toLocaleString() });
    fireEvent.pointerDown(earlier, { pointerType: 'mouse' });
    fireEvent.click(earlier);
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
    open('Logs');
    await flush();
    const logs = screen.getByRole('tabpanel', { name: 'Logs' });
    expect(within(logs).getByRole('alert').textContent).toContain('Could not list log sessions');
    expect(within(logs).queryByText('No log lines.')).toBeTruthy();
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
    open('Logs');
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
    open('Logs');
    await flush();
    const logs = screen.getByRole('tabpanel', { name: 'Logs' });
    expect(within(logs).getByText(current.path)).toBeTruthy();
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).getByText(rotated.path)).toBeTruthy();
    expect(within(logs).queryByText(current.path)).toBeNull();
    fireEvent.click(within(logs).getByRole('button', { name: 'Refresh' })); await flush();
    expect(within(logs).getByText('No log sessions')).toBeTruthy();
    expect(within(logs).getByText('No log lines.')).toBeTruthy();
    expect(within(logs).getByRole('button', { name: 'Copy path' }).hasAttribute('disabled')).toBe(true);
  }, 15000);
});
