import { subscribeToCanvasFrames } from '../canvas/canvas-frames';

type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type GeneratorConstructor = new (options: { kind: 'video' }) => GeneratorTrack;

interface ProgramCapture {
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

/** Missed frames across the active generated captures of one canvas. */
export interface ProgramCaptureMisses {
  backpressureFrames: number;
  clockMissedFrames: number;
  total: number;
}

type CaptureCounters = Omit<ProgramCaptureMisses, 'total'>;
const canvasCounters = new WeakMap<HTMLCanvasElement, Set<CaptureCounters>>();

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

// Streams may be combined with audio or passed through a new MediaStream.
// Track identity preserves ownership across those wrappers.
const captures = new WeakMap<MediaStreamTrack, ProgramCapture>();

/** Capture completed composition frames at the requested output rate. */
export function createProgramVideoCapture(canvas: HTMLCanvasElement, frameRate: number, onError?: (error: Error) => void): MediaStream {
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
  const counters: CaptureCounters = { backpressureFrames: 0, clockMissedFrames: 0 };
  const activeCounters = canvasCounters.get(canvas) ?? new Set<CaptureCounters>();
  activeCounters.add(counters);
  canvasCounters.set(canvas, activeCounters);
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  let writing = false;
  let inFlightFrame: VideoFrame | undefined;
  let lastTimestamp = -1;
  let sourceRate: number | undefined;
  let sourcePhase = 0;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
    videoTrack.removeEventListener('ended', onEnded);
    activeCounters.delete(counters);
    if (!activeCounters.size) canvasCounters.delete(canvas);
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
    if (rate > frameRate + 0.001) {
      // Select target slots from the producer clock. Missed producer slots count
      // only when a target frame was due in one of them.
      if (sourceRate !== rate) { sourceRate = rate; sourcePhase = 0; }
      else {
        const ratio = frameRate / rate;
        const before = sourcePhase + skipped * ratio;
        const total = before + ratio;
        const missedTargets = Math.floor(before + 1e-9);
        const due = Math.floor(total + 1e-9);
        counters.clockMissedFrames += missedTargets;
        sourcePhase = total - due;
        if (due === missedTargets) return;
      }
    } else {
      sourceRate = rate;
      sourcePhase = 0;
      counters.clockMissedFrames += skipped;
    }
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
    pause: () => { unsubscribe?.(); unsubscribe = undefined; sourceRate = undefined; sourcePhase = 0; },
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
