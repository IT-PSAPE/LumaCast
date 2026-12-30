import { subscribeToCanvasFrames } from '../canvas/canvas-frames';
import { createOutputSlots } from './output-slots';

type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type GeneratorConstructor = new (options: { kind: 'video' }) => GeneratorTrack;

interface ProgramCapture {
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

/** What a capture is for, so that its missed frames are told apart from another's. */
export type CapturePurpose = 'stream' | 'recording' | 'replay';

/** Missed frames across the active generated captures of one canvas. */
export interface ProgramCaptureMisses {
  backpressureFrames: number;
  clockMissedFrames: number;
  total: number;
}

type CaptureCounters = Omit<ProgramCaptureMisses, 'total'> & { purpose: CapturePurpose };
const canvasCounters = new WeakMap<HTMLCanvasElement, Set<CaptureCounters>>();

/** Counts what a capture of this canvas misses until it is released. */
export function countCaptureMisses(canvas: HTMLCanvasElement, purpose: CapturePurpose): { counters: CaptureCounters; release: () => void } {
  const counters: CaptureCounters = { purpose, backpressureFrames: 0, clockMissedFrames: 0 };
  const active = canvasCounters.get(canvas) ?? new Set<CaptureCounters>();
  active.add(counters);
  canvasCounters.set(canvas, active);
  return { counters, release: () => {
    active.delete(counters);
    if (!active.size && canvasCounters.get(canvas) === active) canvasCounters.delete(canvas);
  } };
}

/** Return a snapshot. Stopped captures are excluded. */
export function getProgramCaptureMisses(canvas: HTMLCanvasElement | null): ProgramCaptureMisses {
  let backpressureFrames = 0;
  let clockMissedFrames = 0;
  if (canvas) canvasCounters.get(canvas)?.forEach((counters) => {
    backpressureFrames += counters.backpressureFrames;
    clockMissedFrames += counters.clockMissedFrames;
  });
  return { backpressureFrames, clockMissedFrames, total: backpressureFrames + clockMissedFrames };
}

/** Frames missed by the active captures for one purpose. Undefined while there is none. */
export function countMissedFrames(canvas: HTMLCanvasElement | null, purpose: CapturePurpose): number | undefined {
  let missed: number | undefined;
  if (canvas) canvasCounters.get(canvas)?.forEach((counters) => {
    if (counters.purpose === purpose) missed = (missed ?? 0) + counters.backpressureFrames + counters.clockMissedFrames;
  });
  return missed;
}

// Streams may be combined with audio or passed through a new MediaStream.
// Track identity preserves ownership across those wrappers.
const captures = new WeakMap<MediaStreamTrack, ProgramCapture>();

/** Capture completed composition frames at the requested output rate. */
export function createProgramVideoCapture(canvas: HTMLCanvasElement, frameRate: number, purpose: CapturePurpose, onError?: (error: Error) => void): MediaStream {
  const Generator = (globalThis as typeof globalThis & { MediaStreamTrackGenerator?: GeneratorConstructor }).MediaStreamTrackGenerator;
  if (!Number.isFinite(frameRate) || frameRate <= 0 || typeof Generator !== 'function' || typeof VideoFrame !== 'function') {
    return canvas.captureStream(frameRate);
  }

  let track: GeneratorTrack | undefined;
  let writer: WritableStreamDefaultWriter<VideoFrame> | undefined;
  let stream: MediaStream;
  try {
    track = new Generator({ kind: 'video' });
    writer = track.writable.getWriter();
    stream = new MediaStream([track]);
  } catch {
    // Some runtimes expose the constructor without supporting video tracks.
    track?.stop();
    if (writer) void writer.close().catch(() => undefined);
    return canvas.captureStream(frameRate);
  }

  const videoTrack = track;
  const trackWriter = writer;
  const { counters, release } = countCaptureMisses(canvas, purpose);
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  let writing = false;
  let inFlightFrame: VideoFrame | undefined;
  let lastTimestamp = -1;
  const slots = createOutputSlots(frameRate);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
    videoTrack.removeEventListener('ended', onEnded);
    release();
    captures.delete(videoTrack);
    videoTrack.stop();
    inFlightFrame?.close();
    inFlightFrame = undefined;
    // A pending write can reject when the track is stopped.
    void trackWriter.close().catch(() => undefined);
  };
  const fail = (cause: unknown) => {
    if (stopped) return;
    stop();
    onError?.(cause instanceof Error ? cause : new Error('Program video capture failed.', { cause }));
  };
  const onEnded = () => fail(new Error('Program video capture ended unexpectedly.'));
  const publish = (_directTrack?: MediaStreamTrack, missed = 0, producerRate = frameRate) => {
    if (stopped) return;
    const skipped = Number.isFinite(missed) && missed > 0 ? Math.floor(missed) : 0;
    const rate = Number.isFinite(producerRate) && producerRate > 0 ? producerRate : frameRate;
    const slot = slots.next(rate, skipped);
    counters.clockMissedFrames += slot.missed;
    if (!slot.due) return;
    if (writing) { counters.backpressureFrames += 1; return; }
    let frame: VideoFrame;
    try {
      const timestamp = Math.max(lastTimestamp + 1, Math.round(performance.now() * 1000));
      frame = new VideoFrame(canvas, { timestamp });
      lastTimestamp = timestamp;
    } catch (error) { fail(error); return; }
    writing = true;
    inFlightFrame = frame;
    try {
      void trackWriter.write(frame).then(undefined, fail).finally(() => {
        if (inFlightFrame === frame) { frame.close(); inFlightFrame = undefined; }
        writing = false;
      });
    } catch (error) {
      if (inFlightFrame === frame) frame.close();
      inFlightFrame = undefined;
      writing = false;
      fail(error);
    }
  };
  const capture: ProgramCapture = {
    pause: () => { unsubscribe?.(); unsubscribe = undefined; slots.reset(); },
    resume: () => { if (!stopped && !unsubscribe) unsubscribe = subscribeToCanvasFrames(canvas, publish); },
    stop,
  };
  captures.set(videoTrack, capture);
  videoTrack.addEventListener('ended', onEnded);
  void trackWriter.closed.then(onEnded, fail);
  capture.resume();
  return stream;
}

/** Stopping a track does not emit an ended event, so release the subscription explicitly. */
export function stopProgramCapture(stream: MediaStream): void {
  stream.getTracks().forEach((track) => {
    const capture = captures.get(track);
    if (capture) capture.stop();
    else track.stop();
  });
}

export function pauseProgramCapture(stream: MediaStream): void {
  stream.getVideoTracks().forEach((track) => captures.get(track)?.pause());
}

export function resumeProgramCapture(stream: MediaStream): void {
  stream.getVideoTracks().forEach((track) => captures.get(track)?.resume());
}
