import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../../../packages/stream-studio/src/audio/audio-mixer';
import { useStreaming } from '../../../../packages/stream-studio/src/features/streaming/use-streaming';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

class FakeTrack {
  stop = vi.fn();
  clone() { return new FakeTrack(); }
}

class FakeStream {
  constructor(private readonly tracks: FakeTrack[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
}

class FakeRecorder extends EventTarget {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = () => true;
  state: RecordingState = 'inactive';
  finalChunk: string | null = null;
  constructor() { super(); FakeRecorder.instances.push(this); }
  start() { this.state = 'recording'; }
  emitChunk(value: string) {
    const data = { size: value.length, arrayBuffer: async () => Uint8Array.from(value, (char) => char.charCodeAt(0)).buffer };
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
  }
  stop() {
    this.state = 'inactive';
    if (this.finalChunk) this.emitChunk(this.finalChunk);
    this.dispatchEvent(new Event('stop'));
  }
}

function setup(isClosing = () => false, resume: () => Promise<void> = async () => undefined) {
  FakeRecorder.instances = [];
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const write = vi.fn().mockResolvedValue(undefined);
  const stop = vi.fn().mockResolvedValue(undefined);
  let onStatus: ((status: StreamRuntimeStatus) => void) | undefined;
  const api = {
    loadStreamServiceSettings: vi.fn().mockResolvedValue(createDefaultStreamServiceSettings()),
    saveStreamServiceSettings: vi.fn().mockResolvedValue(undefined),
    onStreamStatus: vi.fn((listener: (status: StreamRuntimeStatus) => void) => {
      onStatus = listener;
      return () => { onStatus = undefined; };
    }),
    writeStreamingChunk: write,
    stopStreaming: stop,
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  const canvas = { captureStream: () => new FakeStream([new FakeTrack()]) } as unknown as HTMLCanvasElement;
  const mixer = {
    resume,
    destinationFor: () => ({ stream: new FakeStream([new FakeTrack()]) }),
  } as unknown as AudioMixerEngine;
  const setActionError = vi.fn();
  const { result } = renderHook(() => useStreaming({
    api, project, isClosing, programCanvasRef: { current: canvas }, ensureMixer: () => mixer, setActionError,
  }));
  const start = async () => {
    await act(async () => { await result.current.startPreparedStreaming(async () => 'session', 'custom'); });
  };
  return { result, start, write, stop, setActionError, emitStatus: (status: StreamRuntimeStatus) => onStatus?.(status) };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('streaming stop', () => {
  it('retires a pending start even if a failed quit resumes before the mixer does', async () => {
    const mixer = deferred();
    let closing = false;
    const { result } = setup(() => closing, () => mixer.promise);
    const open = vi.fn(async () => 'session');
    let pending!: Promise<void>;
    await act(async () => { pending = result.current.startPreparedStreaming(open, 'custom'); });
    closing = true;
    act(() => result.current.cancelPendingStarts());
    await act(async () => { await result.current.startPreparedStreaming(open, 'youtube'); });
    closing = false;
    await act(async () => { mixer.resolve(); await pending; });
    expect(open).not.toHaveBeenCalled();
    expect(result.current.isActive()).toBe(false);
    await act(async () => { await result.current.startPreparedStreaming(open, 'custom'); });
    expect(open).toHaveBeenCalledOnce();
  });

  it('flushes the final recorder chunk before stopping the host', async () => {
    const { result, start, write, stop } = setup();
    const firstWrite = deferred();
    write.mockReturnValueOnce(firstWrite.promise);
    await start();
    const recorder = FakeRecorder.instances[0]!;
    recorder.finalChunk = 'tail';
    await act(async () => { recorder.emitChunk('first'); });
    expect(write).toHaveBeenCalledTimes(1);
    act(() => result.current.stopStreaming('custom'));
    expect(stop).not.toHaveBeenCalled();

    await act(async () => { firstWrite.resolve(); });
    expect(write.mock.calls.map(([, bytes]) => String.fromCharCode(...new Uint8Array(bytes)))).toEqual(['first', 'tail']);
    expect(stop).toHaveBeenCalledWith('session');
    expect(result.current.isOutputActive('custom')).toBe(false);
  });

  it('stops and permits restart when a write never resolves, dropping queued chunks', async () => {
    const { result, start, write, stop, setActionError } = setup();
    const blocked = deferred();
    write.mockReturnValueOnce(blocked.promise);
    await start();
    const recorder = FakeRecorder.instances[0]!;
    recorder.finalChunk = 'tail';
    await act(async () => { recorder.emitChunk('blocked'); });
    expect(write).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    act(() => result.current.stopStreaming('custom'));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    expect(stop).toHaveBeenCalledWith('session');
    expect(result.current.isOutputActive('custom')).toBe(false);
    expect(setActionError).toHaveBeenCalledWith('Stream media did not finish writing in time.');
    await start();
    expect(FakeRecorder.instances).toHaveLength(2);
    await act(async () => { blocked.resolve(); });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result.current.isOutputActive('custom')).toBe(true);
  });

  it('releases the output if the host stop never responds', async () => {
    const { result, start, stop } = setup();
    stop.mockReturnValueOnce(deferred().promise);
    await start();
    vi.useFakeTimers();
    act(() => result.current.stopStreaming('custom'));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(stop).toHaveBeenCalledWith('session');
    expect(result.current.isOutputActive('custom')).toBe(false);
    expect(result.current.outputStatuses.custom).toMatchObject({ state: 'error' });
    await start();
    expect(FakeRecorder.instances).toHaveLength(2);
  });
});

describe('streaming reconnect', () => {
  it('starts a fresh recorder for each encoder and ignores the old recorder and its pending writes', async () => {
    const { result, start, write, stop, emitStatus } = setup();
    const blocked = deferred();
    write.mockReturnValueOnce(blocked.promise);
    await start();
    const previous = FakeRecorder.instances[0]!;
    previous.finalChunk = 'old tail';
    await act(async () => { previous.emitChunk('old'); });
    expect(write.mock.calls[0]?.[2]).toBe(0);

    act(() => emitStatus({ outputId: 'custom', state: 'connecting', captureGeneration: 1, reconnectAttempt: 1 }));
    const replacement = FakeRecorder.instances[1]!;
    expect(previous.state).toBe('inactive');
    expect(replacement.state).toBe('recording');
    expect(stop).not.toHaveBeenCalled();
    act(() => emitStatus({ outputId: 'custom', state: 'connecting', captureGeneration: 1, reconnectAttempt: 1 }));
    expect(FakeRecorder.instances).toHaveLength(2);

    await act(async () => { replacement.emitChunk('fresh header'); });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[2]).toBe(1);
    await act(async () => { blocked.resolve(); });
    expect(write).toHaveBeenCalledTimes(2);
    expect(result.current.isOutputActive('custom')).toBe(true);
    act(() => result.current.stopStreaming('custom'));
    await act(async () => {});
    expect(stop).toHaveBeenCalledWith('session');
  });
});
