import { afterEach, expect, it, vi } from 'vitest';
import { publishCanvasFrame } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import { countMissedFrames, createProgramVideoCapture, getProgramCaptureMisses, pauseProgramCapture, resumeProgramCapture, stopProgramCapture } from '../../../packages/stream-studio/src/output/program-video-capture';
import { computeStreamFigures } from '../../../packages/stream-studio/src/features/status/stream-figures';

afterEach(() => vi.unstubAllGlobals());

function installCapture() {
  const frames: Array<{ timestamp: number; close: ReturnType<typeof vi.fn> }> = [];
  const writes: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const closeWriter = vi.fn(async () => undefined);
  const stopTrack = vi.fn();
  class FakeFrame {
    close = vi.fn();
    constructor(_canvas: HTMLCanvasElement, { timestamp }: { timestamp: number }) {
      Object.assign(this, { timestamp });
      frames.push(this as unknown as typeof frames[number]);
    }
  }
  class FakeGenerator extends EventTarget {
    stop = stopTrack;
    writable = { getWriter: () => ({
      write: () => new Promise<void>((resolve, reject) => writes.push({ resolve, reject })),
      close: closeWriter,
      closed: new Promise<void>(() => undefined),
    }) };
  }
  class FakeStream {
    constructor(private tracks: MediaStreamTrack[]) {}
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks; }
  }
  vi.stubGlobal('MediaStreamTrackGenerator', FakeGenerator);
  vi.stubGlobal('VideoFrame', FakeFrame);
  vi.stubGlobal('MediaStream', FakeStream);
  const canvas = { captureStream: vi.fn(() => new FakeStream([]) as unknown as MediaStream) } as unknown as HTMLCanvasElement;
  return { canvas, frames, writes, closeWriter, stopTrack, FakeStream };
}

const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

it('uses the canvas capture path without generator support', () => {
  const { canvas } = installCapture();
  vi.stubGlobal('MediaStreamTrackGenerator', undefined);
  createProgramVideoCapture(canvas, 30, 'stream');
  createProgramVideoCapture(canvas, 120, 'stream');
  expect(canvas.captureStream).toHaveBeenNthCalledWith(1, 30);
  expect(canvas.captureStream).toHaveBeenNthCalledWith(2, 120);
});

it('selects target slots from a faster producer without limiting matching rates', async () => {
  const { canvas, writes } = installCapture();
  const at30 = createProgramVideoCapture(canvas, 30, 'stream');
  const at60 = createProgramVideoCapture(canvas, 60, 'stream');
  const at120 = createProgramVideoCapture(canvas, 120, 'stream');
  for (let index = 0; index < 9; index++) {
    const before = writes.length;
    publishCanvasFrame(canvas, undefined, 120, 0);
    for (const write of writes.slice(before)) write.resolve();
    await settle();
  }
  expect(writes).toHaveLength(3 + 5 + 9);
  expect(getProgramCaptureMisses(canvas).total).toBe(0);
  stopProgramCapture(at30); stopProgramCapture(at60); stopProgramCapture(at120);
});

it('counts only missed target slots when the producer skips frames', async () => {
  const { canvas, writes } = installCapture();
  const stream = createProgramVideoCapture(canvas, 30, 'stream');
  publishCanvasFrame(canvas, undefined, 120, 0);
  writes[0]!.resolve();
  await settle();
  publishCanvasFrame(canvas, undefined, 120, 3);
  writes[1]!.resolve();
  await settle();
  publishCanvasFrame(canvas, undefined, 120, 4);
  expect(writes).toHaveLength(2);
  expect(getProgramCaptureMisses(canvas)).toEqual({ backpressureFrames: 0, clockMissedFrames: 1, total: 1 });
  stopProgramCapture(stream);
});

it('counts what the stream lost apart from what the recording and the replay buffer lost', async () => {
  const { canvas, writes } = installCapture();
  const stream = createProgramVideoCapture(canvas, 30, 'stream');
  const recording = createProgramVideoCapture(canvas, 30, 'recording');
  publishCanvasFrame(canvas, undefined, 30, 0);
  writes.forEach((write) => write.resolve());
  await settle();
  const figures = (streamStatus: StreamRuntimeStatus) => computeStreamFigures({ streamStatus, recordingActive: true, runtimeStats: null,
    missedFrames: (purpose) => countMissedFrames(canvas, purpose) });
  // Known to have lost nothing yet, so that whatever comes is seen as new.
  expect(figures({ state: 'live' })).toMatchObject({ droppedFrames: 0, recordingDroppedFrames: 0, replayDroppedFrames: undefined });
  publishCanvasFrame(canvas, undefined, 30, 3);
  // What the encoder dropped is the stream's alone.
  expect(figures({ state: 'live', droppedFrames: 200 })).toMatchObject({ droppedFrames: 203, recordingDroppedFrames: 3, replayDroppedFrames: undefined });
  expect(figures({ state: 'connecting' })).toMatchObject({ droppedFrames: undefined, recordingDroppedFrames: 3 });
  stopProgramCapture(recording);
  expect(figures({ state: 'live' })).toMatchObject({ droppedFrames: 3, recordingDroppedFrames: undefined });
  stopProgramCapture(stream);
});

it('publishes only completed frames with monotonic timestamps and bounded writes', async () => {
  const { canvas, frames, writes, closeWriter, stopTrack, FakeStream } = installCapture();
  const stream = createProgramVideoCapture(canvas, 120, 'stream');
  publishCanvasFrame(canvas);
  publishCanvasFrame(canvas);
  expect(frames).toHaveLength(1);
  writes[0]!.resolve();
  await settle();
  expect(frames[0]!.close).toHaveBeenCalledOnce();
  publishCanvasFrame(canvas);
  expect(frames[1]!.timestamp).toBeGreaterThan(frames[0]!.timestamp);
  pauseProgramCapture(stream);
  writes[1]!.resolve();
  await settle();
  publishCanvasFrame(canvas);
  expect(frames).toHaveLength(2);
  resumeProgramCapture(stream);
  publishCanvasFrame(canvas);
  expect(frames).toHaveLength(3);
  const wrapped = new FakeStream(stream.getVideoTracks()) as unknown as MediaStream;
  stopProgramCapture(wrapped);
  expect(frames[2]!.close).toHaveBeenCalledOnce();
  writes[2]!.resolve();
  await settle();
  publishCanvasFrame(canvas);
  expect(frames).toHaveLength(3);
  expect(frames[2]!.close).toHaveBeenCalledOnce();
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(closeWriter).toHaveBeenCalledOnce();
});

it('counts deferred writes and missed clock slots for active captures independently', async () => {
  const { canvas, writes } = installCapture();
  const first = createProgramVideoCapture(canvas, 120, 'stream');
  const second = createProgramVideoCapture(canvas, 120, 'stream');
  publishCanvasFrame(canvas, undefined, 120, 2);
  publishCanvasFrame(canvas, undefined, 120, 3);
  expect(getProgramCaptureMisses(canvas)).toEqual({ backpressureFrames: 2, clockMissedFrames: 10, total: 12 });
  pauseProgramCapture(second);
  publishCanvasFrame(canvas, undefined, 120, 1);
  expect(getProgramCaptureMisses(canvas)).toEqual({ backpressureFrames: 3, clockMissedFrames: 11, total: 14 });
  writes[0]!.resolve();
  writes[1]!.resolve();
  await settle();
  publishCanvasFrame(canvas, undefined, 120, 0);
  expect(writes).toHaveLength(3);
  expect(getProgramCaptureMisses(canvas).backpressureFrames).toBe(3);
  stopProgramCapture(first);
  expect(getProgramCaptureMisses(canvas)).toEqual({ backpressureFrames: 1, clockMissedFrames: 5, total: 6 });
  stopProgramCapture(second);
  writes[2]!.resolve();
  await settle();
  expect(getProgramCaptureMisses(canvas)).toEqual({ backpressureFrames: 0, clockMissedFrames: 0, total: 0 });
});

it('releases the subscription and reports a failed write', async () => {
  const { canvas, frames, writes, stopTrack } = installCapture();
  const onError = vi.fn();
  createProgramVideoCapture(canvas, 120, 'stream', onError);
  publishCanvasFrame(canvas);
  const failure = new Error('writer failed');
  writes[0]!.reject(failure);
  await settle();
  publishCanvasFrame(canvas);
  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(frames).toHaveLength(1);
  expect(frames[0]!.close).toHaveBeenCalledOnce();
});

it('reports an unexpected track end and releases an in-flight frame', async () => {
  const { canvas, frames, writes, stopTrack } = installCapture();
  const onError = vi.fn();
  const stream = createProgramVideoCapture(canvas, 120, 'stream', onError);
  publishCanvasFrame(canvas);
  stream.getVideoTracks()[0]!.dispatchEvent(new Event('ended'));
  expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Program video capture ended unexpectedly.' }));
  expect(frames[0]!.close).toHaveBeenCalledOnce();
  writes[0]!.reject(new Error('stopped'));
  await settle();
  publishCanvasFrame(canvas);
  expect(frames).toHaveLength(1);
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledOnce();
});

it('reports a canvas frame that cannot be copied', () => {
  const { canvas, stopTrack } = installCapture();
  const failure = new Error('Canvas is not readable');
  vi.stubGlobal('VideoFrame', class { constructor() { throw failure; } });
  const onError = vi.fn();
  createProgramVideoCapture(canvas, 120, 'stream', onError);
  publishCanvasFrame(canvas);
  publishCanvasFrame(canvas);
  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(stopTrack).toHaveBeenCalledOnce();
});

it('falls back if the exposed generator cannot be constructed', () => {
  const { canvas } = installCapture();
  vi.stubGlobal('MediaStreamTrackGenerator', class { constructor() { throw new Error('unsupported'); } });
  createProgramVideoCapture(canvas, 120, 'stream');
  expect(canvas.captureStream).toHaveBeenCalledWith(120);
});
