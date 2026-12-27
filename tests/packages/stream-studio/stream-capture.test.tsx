// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI } from '@lumacast/stream-model';
import { Toaster } from '@lumacast/ui';
import { buildStreamOutputSettings } from '../../../packages/stream-studio/src/features/streaming/output-status';
import { useStreaming } from '../../../packages/stream-studio/src/features/streaming/use-streaming';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('stops a stalled stream after the bounded queue fills and drains accepted chunks', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const recorders: FakeRecorder[] = [];
  class FakeRecorder extends EventTarget {
    static isTypeSupported() { return true; }
    state = 'inactive';
    timeslice = 0;
    constructor() { super(); recorders.push(this); }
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
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
  const write = vi.fn().mockImplementationOnce(() => gate).mockResolvedValue(undefined);
  const stop = vi.fn().mockResolvedValue(undefined);
  const api = {
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    onStreamStatus: () => () => undefined,
    startStreaming: async () => 'stream', writeStreamingChunk: write, stopStreaming: stop,
  } as unknown as StreamAPI;
  render(<Toaster />);
  const setActionError = vi.fn();
  const project = createDefaultProject('darwin');
  const canvas = { current: { captureStream: () => new FakeStream() } as unknown as HTMLCanvasElement };
  const { result } = renderHook(() => useStreaming({ api, project, programCanvasRef: canvas,
    ensureMixer: () => ({ resume: async () => undefined, destinationFor: () => ({ stream: { getAudioTracks: () => [] } }) }) as never,
    setActionError,
  }));
  await act(async () => {
    await result.current.startStreaming('rtmp://example.com/live/key', buildStreamOutputSettings(project.output));
  });
  const recorder = recorders[0]!;
  expect(recorder.timeslice).toBe(500);
  act(() => { for (let index = 0; index < 17; index += 1) recorder.chunk(); });
  expect(recorder.state).toBe('inactive');
  expect(screen.getByRole('alert').textContent).toContain('Media writes could not keep up');
  expect(stop).not.toHaveBeenCalled();
  await act(async () => { release(); });
  await waitFor(() => expect(stop).toHaveBeenCalledWith('stream'));
  expect(write).toHaveBeenCalledTimes(16);
});
