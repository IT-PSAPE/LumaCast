// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { Toaster } from '@lumacast/ui';
import { useStreaming } from '../../../packages/stream-studio/src/features/streaming/use-streaming';
import { aggregateOutputStatuses, buildStreamOutputSettings, outputInTrouble } from '../../../packages/stream-studio/src/features/streaming/output-status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('captures at the bound YouTube rate while leaving other outputs at the project rate', async () => {
  class Recorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  }
  class Stream {
    getVideoTracks() { return []; }
    getTracks() { return []; }
  }
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('MediaStream', Stream);
  const listeners = new Set<(status: StreamRuntimeStatus) => void>();
  const start = vi.fn(async (_destination: string, _settings: unknown, id: string) => id);
  const stop = vi.fn(async () => undefined);
  const api = {
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    onStreamStatus: (listener: (status: StreamRuntimeStatus) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    startStreaming: start, stopStreaming: stop,
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  project.output.frameRate = 120;
  const captureStream = vi.fn(() => new Stream());
  const canvas = { current: { captureStream } as unknown as HTMLCanvasElement };
  render(<Toaster />);
  const setActionError = vi.fn();
  const { result } = renderHook(() => useStreaming({ api, project, programCanvasRef: canvas,
    ensureMixer: () => ({ resume: async () => undefined, destinationFor: () => ({ stream: { getAudioTracks: () => [] } }) }) as never,
    setActionError,
  }));
  const settings = buildStreamOutputSettings(project.output);
  let youtube!: Promise<void>;
  act(() => { youtube = result.current.startStreaming('rtmps://a.rtmps.youtube.com:443/live2/key', settings, 'youtube'); });
  await waitFor(() => expect(listeners.size).toBe(2));
  expect(start.mock.calls[0]![1]).toMatchObject({ frameRate: 60 });
  expect(captureStream).not.toHaveBeenCalled();
  await act(async () => {
    for (const listener of [...listeners]) listener({ state: 'connecting', outputId: 'youtube', frameRate: 30 });
    await youtube;
  });
  await act(async () => { await result.current.startStreaming('rtmp://example.com/live/key', settings, 'twitch'); });
  expect(captureStream.mock.calls).toEqual([[30], [120]]);
  expect(start.mock.calls[1]![1]).toMatchObject({ frameRate: 120 });
  expect(project.output.frameRate).toBe(120);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('finds the output that does not get through next to one that is fine', () => {
  const live = { state: 'live' } as const, silent = { state: 'live', notSending: true } as const, waiting = { state: 'connecting', startsAt: 1 } as const;
  expect(outputInTrouble({ youtube: live, zoom: live })).toBeUndefined();
  expect(outputInTrouble({ youtube: waiting, zoom: live })).toBe(waiting);
  expect(outputInTrouble({ youtube: waiting, zoom: silent })).toBe(silent);
  const reconnecting = { state: 'connecting', reconnectAttempt: 1 } as const;
  expect(outputInTrouble({ zoom: { state: 'connecting' }, youtube: reconnecting })).toBe(reconnecting);
  // The figures still come from what is live.
  expect(aggregateOutputStatuses({ youtube: waiting, zoom: live })).toBe(live);
});

it('reports the live output that dropped the most frames', () => {
  const status = aggregateOutputStatuses({
    twitch: { state: 'live', outputId: 'twitch', frameRate: 120, droppedFrames: 3 },
    youtube: { state: 'live', outputId: 'youtube', frameRate: 30, droppedFrames: 6 },
  });
  expect(status).toMatchObject({ outputId: 'youtube', frameRate: 30, droppedFrames: 6 });
});

it.each(['timeout', 'cancel'])('stops the host session on %s while waiting for the YouTube encoder rate', async (reason) => {
  vi.useFakeTimers();
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported() { return true; } });
  const listeners = new Set<(status: StreamRuntimeStatus) => void>();
  const stop = vi.fn(async () => undefined);
  const api = {
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    onStreamStatus: (listener: (status: StreamRuntimeStatus) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    stopStreaming: stop, cancelStreamStart: vi.fn(async () => undefined),
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  const captureStream = vi.fn();
  render(<Toaster />);
  const setActionError = vi.fn();
  const { result } = renderHook(() => useStreaming({ api, project,
    programCanvasRef: { current: { captureStream } as unknown as HTMLCanvasElement },
    ensureMixer: () => ({ resume: async () => undefined }) as never, setActionError,
  }));
  let starting!: Promise<void>;
  await act(async () => {
    starting = result.current.startPreparedStreaming(async () => 'output', 'youtube', buildStreamOutputSettings(project.output));
    await Promise.resolve();
  });
  expect(listeners.size).toBe(2);
  await act(async () => {
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(5_001);
    else result.current.stopStreaming('youtube');
    await starting;
  });
  expect(stop).toHaveBeenCalledWith('output');
  expect(captureStream).not.toHaveBeenCalled();
  expect(listeners.size).toBe(1);
  if (reason === 'timeout') {
    expect(screen.getByRole('alert').textContent).toContain('YouTube output could not start');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(result.current.outputStatuses.youtube?.state).toBe('error');
  } else expect(result.current.outputStatuses.youtube?.state).toBe('stopped');
});
