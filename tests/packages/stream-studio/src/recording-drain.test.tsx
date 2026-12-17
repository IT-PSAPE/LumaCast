import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createDefaultProject, type StreamAPI } from '@lumacast/stream-model';
import type { AudioMixerEngine } from '../../../../packages/stream-studio/src/audio/audio-mixer';
import { useRecording } from '../../../../packages/stream-studio/src/features/recording';
import { useReplayBuffer } from '../../../../packages/stream-studio/src/features/replay-buffer';
import { webmFixture } from './webm-replay-fixture';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FakeTrack {
  stop = vi.fn();
  clone = () => new FakeTrack(this.kind);
  constructor(readonly kind: 'video' | 'audio') {}
}

class FakeStream {
  constructor(private readonly tracks: FakeTrack[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
}

function chunk(bytes: number[]) {
  return { size: bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer } as Blob;
}

class FakeRecorder extends EventTarget {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = () => true;
  state: RecordingState = 'inactive';
  stop = vi.fn(() => { this.state = 'inactive'; });

  constructor(_stream: MediaStream, _options?: MediaRecorderOptions) {
    super();
    FakeRecorder.instances.push(this);
  }
  start() { this.state = 'recording'; }
  pause() { this.state = 'paused'; }
  resume() { this.state = 'recording'; }
  emit(bytes: number[]) {
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: chunk(bytes) }));
  }
  finish(bytes: number[]) {
    this.emit(bytes);
    this.dispatchEvent(new Event('stop'));
  }
}

function setup() {
  FakeRecorder.instances = [];
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const api = {
    loadRecordingPreferences: vi.fn().mockResolvedValue(null),
    listRecoveryFiles: vi.fn().mockResolvedValue([]),
    openRecording: vi.fn().mockResolvedValue({ id: 'file', name: 'file.webm' }),
    writeRecordingChunk: vi.fn().mockResolvedValue(undefined),
    closeRecording: vi.fn().mockResolvedValue('file.webm'),
    abortRecording: vi.fn().mockResolvedValue(undefined),
  };
  const video = new FakeTrack('video');
  const canvas = { captureStream: () => new FakeStream([video]) } as unknown as HTMLCanvasElement;
  const mixer = {
    resume: vi.fn().mockResolvedValue(undefined),
    destinationFor: () => ({ stream: new FakeStream([new FakeTrack('audio')]) }),
  };
  const params = {
    api: api as unknown as StreamAPI,
    project: createDefaultProject('darwin'),
    programCanvasRef: { current: canvas },
    ensureMixer: () => mixer as unknown as AudioMixerEngine,
    setActionError: vi.fn(),
    working: false,
    setWorking: vi.fn(),
  };
  return { api, mixer, params, video };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('recording shutdown drain', () => {
  it('waits for an opening session, final chunks, writes, and close', async () => {
    const { api, params, video } = setup();
    const opening = deferred<{ id: string; name: string }>();
    const writing = deferred<void>();
    const closing = deferred<string>();
    api.openRecording.mockReturnValueOnce(opening.promise);
    api.writeRecordingChunk.mockReturnValueOnce(writing.promise);
    api.closeRecording.mockReturnValueOnce(closing.promise);
    const { result } = renderHook(() => useRecording(params));
    let start!: Promise<void>;
    let drain!: Promise<void>;
    act(() => {
      start = result.current.startRecording();
      drain = result.current.drainForShutdown();
      expect(result.current.drainForShutdown()).toBe(drain);
    });
    expect(api.closeRecording).not.toHaveBeenCalled();
    await act(async () => {
      opening.resolve({ id: 'file', name: 'file.webm' });
      await start;
    });
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(2));
    const [videoRecorder, audioRecorder] = FakeRecorder.instances as [FakeRecorder, FakeRecorder];
    expect(videoRecorder.stop).toHaveBeenCalledOnce();
    expect(audioRecorder.stop).toHaveBeenCalledOnce();
    act(() => {
      videoRecorder.finish([1, 2]);
      audioRecorder.finish([3]);
    });
    await waitFor(() => expect(api.writeRecordingChunk).toHaveBeenCalledTimes(1));
    expect(api.closeRecording).not.toHaveBeenCalled();
    await act(async () => { writing.resolve(); });
    await waitFor(() => expect(api.closeRecording).toHaveBeenCalledOnce());
    expect(api.writeRecordingChunk).toHaveBeenCalledTimes(2);
    expect([...new Uint8Array(api.writeRecordingChunk.mock.calls[0]![2] as ArrayBuffer)]).toEqual([1, 2]);
    expect([...new Uint8Array(api.writeRecordingChunk.mock.calls[1]![2] as ArrayBuffer)]).toEqual([3]);
    expect(video.stop).not.toHaveBeenCalled();
    await act(async () => { closing.resolve('file.webm'); await drain; });
    expect(video.stop).toHaveBeenCalledOnce();
    expect(result.current.isActive()).toBe(false);
  });

  it('awaits an explicit stop and reports finalization failure once, allowing a later attempt', async () => {
    const { api, params } = setup();
    api.writeRecordingChunk.mockRejectedValueOnce(new Error('disk full'));
    api.closeRecording.mockRejectedValueOnce(new Error('Recovery WebM files: recover.webm.'));
    const { result } = renderHook(() => useRecording(params));
    await act(async () => { await result.current.startRecording(); });
    act(() => { result.current.pauseRecording(); result.current.stopRecording(); });
    let drain!: Promise<void>;
    act(() => { drain = result.current.drainForShutdown(); });
    const outcome = drain.catch((error: unknown) => error);
    act(() => { FakeRecorder.instances.forEach((recorder) => recorder.finish([1])); });
    await act(async () => {
      expect(await outcome).toEqual(expect.objectContaining({ message: expect.stringContaining('recover.webm') }));
    });
    expect(api.closeRecording).toHaveBeenCalledOnce();
    expect(FakeRecorder.instances.every((recorder) => recorder.stop.mock.calls.length === 1)).toBe(true);
    await act(async () => {
      await result.current.drainForShutdown();
      await result.current.startRecording();
    });
    expect(api.openRecording).toHaveBeenCalledTimes(2);
    expect(result.current.isActive()).toBe(true);
    act(() => {
      result.current.stopRecording();
      FakeRecorder.instances.slice(2).forEach((recorder) => recorder.finish([2]));
    });
    await waitFor(() => expect(result.current.isActive()).toBe(false));
  });

  it('reports a failed abort while an opening session is being drained', async () => {
    const { api, mixer, params } = setup();
    const resuming = deferred<void>();
    mixer.resume.mockReturnValueOnce(resuming.promise);
    api.abortRecording.mockRejectedValueOnce(new Error('cleanup failed'));
    const { result } = renderHook(() => useRecording(params));
    let start!: Promise<void>;
    let drain!: Promise<void>;
    await act(async () => {
      start = result.current.startRecording();
      await Promise.resolve();
      drain = result.current.drainForShutdown();
    });
    const outcome = drain.catch((error: unknown) => error);
    await act(async () => {
      resuming.reject(new Error('mixer failed'));
      await start;
      expect(await outcome).toEqual(expect.objectContaining({ message: expect.stringContaining('cleanup failed') }));
    });
    expect(api.abortRecording).toHaveBeenCalledOnce();
    expect(params.setActionError).toHaveBeenLastCalledWith(expect.stringContaining('cleanup failed'));
    await act(async () => { await result.current.drainForShutdown(); });
  });
});

describe('replay shutdown drain', () => {
  it('waits for a pending start and stops every recorder', async () => {
    const { mixer, params } = setup();
    const resuming = deferred<void>();
    mixer.resume.mockReturnValueOnce(resuming.promise);
    const { result } = renderHook(() => useReplayBuffer(params));
    let start!: Promise<void>;
    let drain!: Promise<void>;
    act(() => {
      start = result.current.startReplayBuffer();
      drain = result.current.drainForShutdown();
      expect(result.current.drainForShutdown()).toBe(drain);
    });
    await act(async () => { resuming.resolve(); await start; });
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(2));
    expect(FakeRecorder.instances.every((recorder) => recorder.stop.mock.calls.length === 1)).toBe(true);
    await act(async () => {
      FakeRecorder.instances.forEach((recorder) => recorder.finish([]));
      await drain;
    });
    expect(result.current.isActive()).toBe(false);
  });

  it('waits for a replay save already opening and reports a failed close without closing twice', async () => {
    const { api, params } = setup();
    const opening = deferred<{ id: string; name: string }>();
    const writing = deferred<void>();
    api.openRecording.mockReturnValueOnce(opening.promise);
    api.writeRecordingChunk.mockReturnValueOnce(writing.promise);
    api.closeRecording.mockRejectedValueOnce(new Error('Recovery WebM files: replay.webm.'));
    const { result } = renderHook(() => useReplayBuffer(params));
    await act(async () => { await result.current.startReplayBuffer(); });
    act(() => {
      FakeRecorder.instances[0]!.emit([...webmFixture('video')]);
      FakeRecorder.instances[1]!.emit([...webmFixture('audio')]);
    });
    let save!: Promise<void>;
    let drain!: Promise<void>;
    act(() => {
      save = result.current.saveReplay();
      drain = result.current.drainForShutdown();
    });
    const outcome = drain.catch((error: unknown) => error);
    act(() => { FakeRecorder.instances.forEach((recorder) => recorder.finish([])); });
    await act(async () => { opening.resolve({ id: 'replay', name: 'replay.webm' }); });
    await waitFor(() => expect(api.writeRecordingChunk).toHaveBeenCalledTimes(1));
    expect(api.closeRecording).not.toHaveBeenCalled();
    await act(async () => {
      writing.resolve();
      await save;
      expect(await outcome).toEqual(expect.objectContaining({ message: expect.stringContaining('replay.webm') }));
    });
    expect(api.closeRecording).toHaveBeenCalledOnce();
    expect(result.current.isActive()).toBe(false);
    await act(async () => {
      await result.current.drainForShutdown();
      await result.current.startReplayBuffer();
    });
    expect(result.current.isActive()).toBe(true);
    act(() => {
      result.current.stopReplayBuffer();
      FakeRecorder.instances.slice(2).forEach((recorder) => recorder.finish([]));
    });
  });
});
