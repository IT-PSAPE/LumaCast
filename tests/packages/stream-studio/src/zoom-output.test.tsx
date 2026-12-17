import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createDefaultProject, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../../../packages/stream-studio/src/audio/audio-mixer';
import { buildStreamOutputSettings } from '../../../../packages/stream-studio/src/features/streaming/output-status';
import { useZoomOutput, type ActiveZoomStreaming } from '../../../../packages/stream-studio/src/features/streaming/zoom-output';

const portMocks = vi.hoisted(() => ({
  waitForZoomMediaPort: vi.fn(),
  discardZoomMediaPort: vi.fn(),
  postZoomMediaMessage: vi.fn(),
}));
vi.mock('../../../../packages/stream-studio/src/features/streaming/zoom-media-port', () => portMocks);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function setup(platform: StreamAPI['platform'] = 'darwin') {
  const track = { stop: vi.fn() };
  const sourceTrack = { clone: vi.fn(() => track) };
  const mixer = {
    resume: vi.fn().mockResolvedValue(undefined),
    destinationFor: vi.fn(() => ({ stream: { getAudioTracks: () => [sourceTrack] } })),
  } as unknown as AudioMixerEngine;
  const api = {
    platform,
    startZoomStreaming: vi.fn().mockResolvedValue('zoom-session'),
    stopZoomStreaming: vi.fn().mockResolvedValue(undefined),
  } as unknown as StreamAPI;
  const outputStatusRef = { current: {} as Record<string, StreamRuntimeStatus> };
  const startingOutputs = { current: new Set<string>() };
  const cancelledStartingOutputs = { current: new Set<string>() };
  const zoomStreaming = { current: null as ActiveZoomStreaming | null };
  const setActionError = vi.fn();
  const reportFailure = vi.fn();
  const project = createDefaultProject();
  const settings = buildStreamOutputSettings(project.output);
  const tracking = {
    api, mountedRef: { current: true }, startingOutputs, cancelledStartingOutputs,
    outputsEverLive: { current: new Set<string>() }, outputStatusRef, zoomStreaming,
    setOutputStatuses: vi.fn(), setReconnectCounts: vi.fn(), refreshStreamingStartedAt: vi.fn(),
    setActionError, reportFailure,
  };
  const { result } = renderHook(() => useZoomOutput(tracking, {
    project, programCanvasRef: { current: {} as HTMLCanvasElement },
    ensureMixer: () => mixer, setStreamDialogOpen: vi.fn(),
  }));
  return { result, api, track, outputStatusRef, startingOutputs, cancelledStartingOutputs, zoomStreaming, setActionError, reportFailure, settings };
}

describe('Zoom output startup', () => {
  it.each(['error', 'stopped', 'cancelled'] as const)('releases the session if %s arrives before the port', async (terminal) => {
    const port = { close: vi.fn() } as unknown as MessagePort;
    const pendingPort = deferred<MessagePort>();
    const pendingStop = deferred<void>();
    portMocks.waitForZoomMediaPort.mockReturnValueOnce(pendingPort.promise);
    const { result, api, track, outputStatusRef, startingOutputs, cancelledStartingOutputs, zoomStreaming, settings } = setup();
    vi.mocked(api.stopZoomStreaming).mockReturnValueOnce(pendingStop.promise);
    let start!: Promise<void>;
    act(() => { start = result.current.startZoomStreaming('123456789', settings); });
    await waitFor(() => expect(portMocks.waitForZoomMediaPort).toHaveBeenCalledWith('zoom-session'));
    outputStatusRef.current.zoom = { state: terminal === 'cancelled' ? 'stopped' : terminal, outputId: 'zoom' };
    if (terminal === 'cancelled') cancelledStartingOutputs.current.add('zoom');
    act(() => { pendingPort.resolve(port); });
    await waitFor(() => expect(api.stopZoomStreaming).toHaveBeenCalledWith('zoom-session'));
    expect(port.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(portMocks.discardZoomMediaPort).toHaveBeenCalledWith('zoom-session');
    expect(zoomStreaming.current).toBeNull();
    expect(startingOutputs.current.has('zoom')).toBe(true);
    await act(async () => { pendingStop.resolve(); await start; });
    expect(startingOutputs.current.has('zoom')).toBe(false);
    expect(outputStatusRef.current.zoom?.state).toBe(terminal === 'cancelled' ? 'stopped' : terminal);

    const retryPort = { close: vi.fn() } as unknown as MessagePort;
    portMocks.waitForZoomMediaPort.mockResolvedValueOnce(retryPort);
    await act(async () => { await result.current.startZoomStreaming('123456789', settings); });
    expect(api.startZoomStreaming).toHaveBeenCalledTimes(2);
    expect(zoomStreaming.current?.port).toBe(retryPort);
    act(() => { if (zoomStreaming.current) result.current.disposeZoomStreaming(zoomStreaming.current, true); });
  });

  it('preserves an SDK error when the pending port times out', async () => {
    const pendingPort = deferred<MessagePort>();
    portMocks.waitForZoomMediaPort.mockReturnValueOnce(pendingPort.promise);
    const { result, api, track, outputStatusRef, reportFailure, settings } = setup();
    let start!: Promise<void>;
    act(() => { start = result.current.startZoomStreaming('123456789', settings); });
    await waitFor(() => expect(portMocks.waitForZoomMediaPort).toHaveBeenCalledOnce());
    outputStatusRef.current.zoom = { state: 'error', outputId: 'zoom', message: 'Zoom failed.' };
    await act(async () => { pendingPort.reject(new Error('Port timed out')); await start; });
    expect(outputStatusRef.current.zoom.message).toBe('Zoom failed.');
    expect(reportFailure).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.stopZoomStreaming).toHaveBeenCalledWith('zoom-session');
  });

  it('refuses direct starts on Linux before opening media', async () => {
    const { result, api, setActionError, settings } = setup('linux');
    await act(async () => { await result.current.startZoomStreaming('123456789', settings); });
    expect(setActionError).toHaveBeenCalledWith('Zoom output is supported on Windows and macOS only.');
    expect(api.startZoomStreaming).not.toHaveBeenCalled();
  });
});
