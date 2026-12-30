// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI } from '@lumacast/stream-model';
import { useRecording } from '../../../packages/stream-studio/src/features/recording/use-recording';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([false, true])('abandons a stalled write without publishing when recovery acknowledgement stalls: %s', async (ackStalls) => {
  vi.useFakeTimers();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const recorders: FakeRecorder[] = [];
  class FakeRecorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = 'inactive';
    constructor() { super(); recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
    chunk() {
      const data = { size: 1, arrayBuffer: async () => new ArrayBuffer(1) };
      this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
    }
  }
  const stopTrack = vi.fn();
  class FakeStream {
    getVideoTracks() { return []; }
    getTracks() { return [{ stop: stopTrack }]; }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
  const write = vi.fn(() => blocked);
  const abort = vi.fn(() => ackStalls ? new Promise<void>(() => undefined) : Promise.resolve());
  const close = vi.fn();
  const api = {
    loadRecordingPreferences: async () => ({ directory: '', filenameFormat: 'test' }),
    listRecoveryFiles: async () => [], openRecording: async () => ({ id: 'recording', name: 'test.webm' }),
    writeRecordingChunk: write, abortRecording: abort, closeRecording: close,
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  project.output.recordingAudioTracks = [];
  const canvas = { current: { captureStream: () => new FakeStream() } as unknown as HTMLCanvasElement };
  const onEvent = vi.fn();
  const { result } = renderHook(() => useRecording({ api, project, onEvent, programCanvasRef: canvas,
    ensureMixer: () => ({ resume: async () => undefined }) as never,
    setActionError: vi.fn(), working: false, setWorking: vi.fn(),
  }));
  await act(async () => { await result.current.startRecording(); });
  expect(onEvent).toHaveBeenCalledExactlyOnceWith({ output: 'recording', type: 'started' });
  const recorder = recorders[0]!;
  await act(async () => { recorder.chunk(); recorder.chunk(); });
  expect(write).toHaveBeenCalledOnce();
  let draining!: Promise<unknown>;
  act(() => { draining = result.current.drainForShutdown().catch((error: unknown) => error); });
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(await draining).toEqual(expect.objectContaining({ message: expect.stringContaining(
    ackStalls ? 'Recovery could not be confirmed' : 'Captured tracks were retained for recovery',
  ) }));
  expect(onEvent.mock.calls.slice(1)).toEqual([[{ output: 'recording', type: 'save-failed', error: expect.stringContaining('Recording writes stopped responding') }]]);
  expect(abort).toHaveBeenCalledExactlyOnceWith('recording', true);
  expect(close).not.toHaveBeenCalled();
  expect(stopTrack).toHaveBeenCalled();
  await act(async () => { release(); });
  expect(write).toHaveBeenCalledOnce();
  expect(result.current.isActive()).toBe(false);
});

it('says when unfinished recordings could not be checked', async () => {
  const setActionError = vi.fn();
  const api = {
    loadRecordingPreferences: async () => ({ directory: '', filenameFormat: 'test' }),
    listRecoveryFiles: async () => { throw new Error('The recording folder could not be opened.'); },
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  renderHook(() => useRecording({ api, project, programCanvasRef: { current: null },
    ensureMixer: vi.fn(), setActionError, working: false, setWorking: vi.fn() }));
  await vi.waitFor(() => expect(setActionError).toHaveBeenCalledWith('Unfinished recordings could not be checked: The recording folder could not be opened.'));
});

it('tells once of a write that failed, and that the rest was saved', async () => {
  const recorders: FakeRecorder[] = [];
  class FakeRecorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = 'inactive';
    constructor() { super(); recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() { if (this.state === 'inactive') return; this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  }
  class FakeStream { getVideoTracks() { return []; } getTracks() { return []; } }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
  const api = {
    loadRecordingPreferences: async () => ({ directory: '', filenameFormat: 'test' }), listRecoveryFiles: async () => [],
    openRecording: async () => ({ id: 'recording', name: 'test.webm' }), closeRecording: async () => 'test.webm',
    writeRecordingChunk: async () => { throw new Error('Disk full'); },
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  project.output.recordingAudioTracks = [];
  const canvas = { current: { captureStream: () => new FakeStream() } as unknown as HTMLCanvasElement };
  const onEvent = vi.fn();
  const { result } = renderHook(() => useRecording({ api, project, onEvent, programCanvasRef: canvas,
    ensureMixer: () => ({ resume: async () => undefined }) as never, setActionError: vi.fn(), working: false, setWorking: vi.fn() }));
  await act(async () => { await result.current.startRecording(); });
  await act(async () => {
    recorders[0]!.dispatchEvent(Object.assign(new Event('dataavailable'), { data: { size: 1, arrayBuffer: async () => new ArrayBuffer(1) } }));
  });
  await vi.waitFor(() => expect(result.current.isActive()).toBe(false));
  expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
    { output: 'recording', type: 'started' }, { output: 'recording', type: 'failed', error: expect.stringContaining('Disk full') },
    { output: 'recording', type: 'saved', file: 'test.webm', partial: true },
  ]);
});
