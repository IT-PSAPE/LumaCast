// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { Toaster, useToast } from '@lumacast/ui';
import { buildStreamOutputSettings } from '../../../packages/stream-studio/src/features/streaming/output-status';
import { useStreaming } from '../../../packages/stream-studio/src/features/streaming/use-streaming';

afterEach(async () => {
  act(() => { useToast().dismissAll(); });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const recorders: FakeRecorder[] = [];
class FakeRecorder extends EventTarget {
  static supported = (_type: string) => true;
  static isTypeSupported(type: string) { return FakeRecorder.supported(type); }
  state = 'inactive';
  timeslice = 0;
  constructor(_stream: unknown, readonly options: MediaRecorderOptions) { super(); recorders.push(this); }
  start(timeslice: number) { this.state = 'recording'; this.timeslice = timeslice; }
  stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  chunk() {
    const data = { size: 1, arrayBuffer: async () => new ArrayBuffer(1) };
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
  }
}
class FakeStream {
  getVideoTracks() { return []; }
  getTracks() { return []; }
  getAudioTracks() { return []; }
}

async function startStream() {
  recorders.length = 0;
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
  let report!: (status: StreamRuntimeStatus) => void;
  const write = vi.fn(async (_id: string, _chunk: ArrayBuffer, _generation: number) => undefined as void);
  const stop = vi.fn(async () => false);
  const restart = vi.fn(async () => undefined);
  const api = {
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    onStreamStatus: (listener: typeof report) => { report = listener; return () => undefined; },
    startStreaming: async () => 'stream', writeStreamingChunk: write, stopStreaming: stop, restartStreaming: restart,
  } as unknown as StreamAPI;
  render(<Toaster />);
  const setActionError = vi.fn();
  const project = createDefaultProject('darwin');
  const mixer = { resume: async () => undefined, destinationFor: () => ({ stream: { getAudioTracks: () => [] } }) } as never;
  const canvas = { current: { captureStream: () => new FakeStream() } as unknown as HTMLCanvasElement };
  const { result } = renderHook(() => useStreaming({ api, project, programCanvasRef: canvas,
    ensureMixer: () => mixer, setActionError,
  }));
  await act(async () => {
    await result.current.startStreaming('rtmp://example.com/live/key', buildStreamOutputSettings(project.output));
  });
  return { result, write, stop, restart, settings: buildStreamOutputSettings(project.output), report: (status: StreamRuntimeStatus) => act(async () => { report({ outputId: 'primary', ...status }); }) };
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); FakeRecorder.supported = () => true; });

it('starts a new capture instead of ending the stream when the output falls behind', async () => {
  const { result, write, stop, restart, settings, report } = await startStream();
  const first = recorders[0]!;
  expect(first.timeslice).toBe(500);
  expect(first.options).toMatchObject({ mimeType: 'video/x-matroska;codecs=avc1,opus', videoBitsPerSecond: settings.videoBitrateKbps * 2000 });
  await report({ state: 'live' });
  write.mockImplementation(() => new Promise(() => undefined));
  await act(async () => { for (let index = 0; index < 17; index += 1) first.chunk(); });
  expect(restart.mock.calls).toEqual([['stream', 0, true]]);
  expect(stop).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();

  write.mockReset();
  await report({ state: 'connecting', reconnectAttempt: 1, captureGeneration: 1 });
  expect(first.state).toBe('inactive');
  expect(recorders).toHaveLength(2);
  await act(async () => { first.chunk(); recorders[1]!.chunk(); });
  expect(write.mock.calls.map(([id, , generation]) => [id, generation])).toEqual([['stream', 1]]);
  await report({ state: 'live', reducedBitrateKbps: 4200, reducedFor: 'connection' });
  expect(screen.getByText('Stream quality lowered')).toBeTruthy();
  expect(screen.getByText('The internet connection could not keep up.')).toBeTruthy();
  expect(result.current.outputStatuses.primary?.state).toBe('live');
  expect(result.current.reconnectCount).toBe(1);
});

it.each([
  ['a recorder that fails, with the next kind of capture', (recorder: FakeRecorder) => { recorder.dispatchEvent(new Event('error')); recorder.stop(); }, 'video/webm;codecs=vp8,opus'],
  ['a recorder that stops by itself', (recorder: FakeRecorder) => { recorder.stop(); }, 'video/x-matroska;codecs=avc1,opus'],
])('carries on after %s', async (_name, breakDown, mimeType) => {
  const { stop, restart, report } = await startStream();
  await act(async () => { breakDown(recorders[0]!); });
  expect(restart.mock.calls).toEqual([['stream', 0, false]]);
  await report({ state: 'connecting', reconnectAttempt: 1, captureGeneration: 1 });
  expect(recorders[1]).toMatchObject({ state: 'recording', options: { mimeType } });
  expect(stop).not.toHaveBeenCalled();
});

it('tries the next kind of capture when a recorder delivers nothing or the encoder cannot read it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { restart, report } = await startStream();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(restart.mock.calls).toEqual([['stream', 0, false]]);
    await report({ state: 'connecting', captureGeneration: 1 });
    expect(recorders[1]!.options.mimeType).toBe('video/webm;codecs=vp8,opus');
    await act(async () => { recorders[1]!.chunk(); await vi.advanceTimersByTimeAsync(20_000); });
    expect(restart).toHaveBeenCalledOnce();
    await report({ state: 'connecting', captureGeneration: 2, captureUnreadable: true });
    expect(recorders[2]!.options.mimeType).toBe('video/webm;codecs=vp9,opus');
  } finally { vi.useRealTimers(); }
});

it('leaves no old capture running when the new one cannot start', async () => {
  const { restart, report } = await startStream();
  vi.spyOn(FakeRecorder.prototype, 'start').mockImplementationOnce(() => { throw new Error('No encoder.'); });
  await report({ state: 'connecting', captureGeneration: 1 });
  expect(recorders.map(({ state }) => state)).toEqual(['inactive', 'inactive']);
  expect(restart.mock.calls).toEqual([['stream', 1, false]]);
  await report({ state: 'connecting', captureGeneration: 2 });
  expect(recorders[2]).toMatchObject({ state: 'recording', options: { mimeType: 'video/webm;codecs=vp8,opus' } });
});

it('goes live with another kind of capture when the first cannot start at all', async () => {
  vi.spyOn(FakeRecorder.prototype, 'start').mockImplementationOnce(() => { throw new Error('No encoder.'); });
  const { restart, stop, report } = await startStream();
  expect(restart.mock.calls).toEqual([['stream', 0, false]]);
  await report({ state: 'connecting', captureGeneration: 1 });
  expect(recorders[1]).toMatchObject({ state: 'recording', options: { mimeType: 'video/webm;codecs=vp8,opus' } });
  expect(stop).not.toHaveBeenCalled();
});

it('ends the stream when it cannot be started again, and says so', async () => {
  const { stop, restart } = await startStream();
  restart.mockRejectedValueOnce(new Error("Error invoking remote method 'stream:restart-output': Error: The stream session was not found."));
  await act(async () => { recorders[0]!.stop(); });
  await waitFor(() => expect(stop).toHaveBeenCalledWith('stream'));
  expect(screen.getByRole('alert').textContent).toContain('The stream session was not found');
});

it('writes what the recorder still holds before it ends the stream', async () => {
  const { result, write, stop } = await startStream();
  let written!: () => void;
  write.mockImplementationOnce(() => new Promise<void>((resolve) => { written = resolve; }));
  await act(async () => { recorders[0]!.chunk(); });
  await act(async () => { result.current.stopStreaming('primary'); });
  expect(recorders[0]!.state).toBe('inactive');
  expect(stop).not.toHaveBeenCalled();
  await act(async () => { written(); });
  await waitFor(() => expect(stop).toHaveBeenCalledWith('stream'));
});

it('encodes for the service directly where it can, at the quality the host asks for, and falls back when that fails', async () => {
  const configured: VideoEncoderConfig[] = [];
  let fail!: (error: Error) => void;
  vi.stubGlobal('MediaStreamTrackProcessor', class {});
  vi.stubGlobal('VideoEncoder', class {
    static isConfigSupported = async () => ({ supported: true });
    state = 'configured';
    constructor({ error }: { error: (cause: Error) => void }) { fail = error; }
    configure(config: VideoEncoderConfig) { configured.push(config); }
    flush = async () => undefined;
    close() { this.state = 'closed'; }
  });
  const { restart, write, settings, report } = await startStream();
  expect(recorders).toHaveLength(0);
  expect(configured).toEqual([expect.objectContaining({ width: settings.width, bitrate: settings.videoBitrateKbps * 1000, framerate: settings.frameRate })]);
  await report({ state: 'live', captureGeneration: 1, captureSettings: { ...settings, width: 1280, height: 720, videoBitrateKbps: 3000 } });
  expect(configured).toHaveLength(2);
  expect(configured[1]).toMatchObject({ width: 1280, height: 720, bitrate: 3_000_000 });
  await act(async () => { fail(new Error('The device was removed.')); });
  expect(restart.mock.calls).toEqual([['stream', 1, false]]);
  // The host counts this failure too, which must not cost the next kind its turn.
  await report({ state: 'live', captureGeneration: 2, captureUnreadable: true });
  expect(recorders[0]!.options.mimeType).toBe('video/x-matroska;codecs=avc1,opus');
  await act(async () => { recorders[0]!.chunk(); });
  expect(write.mock.calls).toEqual([['stream', expect.any(ArrayBuffer), 2, false]]);
});
