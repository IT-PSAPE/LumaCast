import { trackFrameRate } from './track-frame-rate';

type ProcessorConstructor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};

/** Frames kept ready. One frame early or late is then neither lost nor shown twice. */
const READY_FRAMES = 2;
/** Frames between two measurements of the rate. */
const RATE_WINDOW = 12;
/** How near an input must be to the output's rate, or half of it, to go in step with it. */
const IN_STEP = 0.05;
/** An input is steady while it stays this near its own average. Frames that wait for a display refresh wander by a tenth. */
const STEADY = 0.15;
/** An interval this many times the usual one is a hiccup, and says nothing about the rate. */
const GAP = 2.2;
/** Hiccups in a row, without an undisturbed measurement between them, after which the rate is taken to have changed. */
const MAX_GAPS = 3;
/** Below any video's. A shared screen that changes now and then must not wait for a turn. */
const SLOWEST_VIDEO = 20;
/** How much of each new measurement goes into the average. */
const RATE_WEIGHT = 0.2;
/** How strongly an input at a rate of its own is held to one frame in reserve, so that a small error does not add up. */
const HOLD = 0.02;
/** A reader that has said nothing for this long gives way to the video element, which may still be playing. */
const STALLED_MS = 500;

interface Sample {
  reader?: ReadableStreamDefaultReader<VideoFrame>;
  /** On the canvas now. */
  frame?: VideoFrame;
  /** Still to be shown, oldest first. */
  ready: VideoFrame[];
  /** Input frames for each output frame, once the input is steady. */
  pace?: number;
  /** The part of an input frame that is due and has not been shown. */
  phase: number;
  /** The paint this was last moved on for, so that a scene that shows it twice has the same picture. */
  paint: number;
  seen: boolean;
  receivedAt?: number;
}

/**
 * Reads live tracks before the monitor's presentation clock discards intermediate frames. A steady input is shown frame
 * by frame on the output's own clock: input and output are never quite in step, and showing whatever is newest would
 * lose and repeat frames all the time. A composition borrows a frame for one synchronous paint. It never owns the track.
 */
export class LiveFrames {
  private readonly samples = new Map<MediaStreamTrack, Sample>();
  private readonly Processor = (globalThis as typeof globalThis & { MediaStreamTrackProcessor?: ProcessorConstructor }).MediaStreamTrackProcessor;
  private paint = 0;
  private slots = 1;

  /** `onFrame` hears of a new picture that should be painted at once, with how many output frames each input frame lasts. */
  constructor(private readonly onFrame: (span: number) => void, private readonly rate: number) {}

  /** Begins a paint that stands for this many output frames. More than one after a paint came late. */
  beginPaint(slots = 1): void {
    this.paint += 1;
    this.slots = slots;
  }

  /** An input at the output's rate, or half of it, can pace the composition. Zero for any other. */
  private span(inputRate: number, tolerance: number): number {
    return [1, 2].find((span) => Math.abs(inputRate * span - this.rate) < this.rate * tolerance) ?? 0;
  }

  /** A whole number of frames each time where the rates allow it, so that no small error makes it one more and one less. */
  private pace(inputRate: number): number {
    const pace = inputRate / this.rate;
    const whole = Math.round(pace);
    return whole >= 1 && Math.abs(pace - whole) < whole * IN_STEP ? whole : pace;
  }

  get(video: HTMLVideoElement): HTMLVideoElement | VideoFrame {
    const stream = video.srcObject;
    if (!this.Processor || video.paused || !stream || !('getVideoTracks' in stream)) return video;
    const tracks = stream.getVideoTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || !track.enabled || track.muted || track.readyState !== 'live') return video;
    let sample = this.samples.get(track);
    if (!sample) {
      sample = { seen: true, ready: [], phase: 0, paint: this.paint };
      this.samples.set(track, sample);
      try {
        const inputRate = trackFrameRate(track);
        sample.reader = new this.Processor({ track, maxBufferSize: READY_FRAMES }).readable.getReader();
        void this.read(sample, sample.reader, inputRate ? this.span(inputRate, 0.01) : 1);
      } catch { /* A runtime without a usable processor can still present the video element. */ }
    }
    sample.seen = true;
    if (sample.paint !== this.paint) {
      sample.paint = this.paint;
      this.advance(sample);
    }
    const frame = sample.frame;
    // A stalled reader must not freeze a still-playing HTML video indefinitely.
    return frame && performance.now() - (sample.receivedAt ?? 0) < STALLED_MS
      && frame.displayWidth === video.videoWidth && frame.displayHeight === video.videoHeight ? frame : video;
  }

  /** Moves on to the picture of the coming output frame. */
  private advance(sample: Sample): void {
    if (sample.pace === undefined) return;
    // In step with the output, each frame has its slot. Otherwise some slots repeat one, and these can move.
    const hold = sample.pace < 1 && !Number.isInteger(1 / sample.pace) ? 1 + HOLD * (sample.ready.length - 1) : 1;
    sample.phase += sample.pace * this.slots * hold;
    // The clocks drift apart, and a busy moment holds frames up. Falling behind for good would put the picture after its sound.
    const excess = sample.ready.length - Math.max(READY_FRAMES, Math.ceil(sample.pace) + 1);
    const due = Math.max(Math.floor(sample.phase + 1e-6), excess);
    sample.phase = Math.max(0, sample.phase - Math.max(due, 0));
    for (let step = 0; step < due; step += 1) {
      const next = sample.ready.shift();
      if (!next) { sample.phase = 0; break; }
      sample.frame?.close();
      sample.frame = next;
    }
  }

  private async read(sample: Sample, reader: ReadableStreamDefaultReader<VideoFrame>, span: number) {
    let windowStart: number | undefined;
    let intervals = 0;
    let average = 0;
    let last = 0;
    let gaps = 0;
    const showNewest = () => {
      const newest = sample.ready.pop();
      sample.ready.splice(0).forEach((frame) => frame.close());
      if (!newest) return;
      sample.frame?.close();
      sample.frame = newest;
    };
    try {
      while (sample.reader) {
        const result = await reader.read();
        if (result.done) break;
        if (!sample.reader) { result.value.close(); break; }
        const frame = result.value;
        const resized = sample.frame !== undefined && (sample.frame.displayWidth !== frame.displayWidth || sample.frame.displayHeight !== frame.displayHeight);
        sample.ready.push(frame);
        sample.receivedAt = performance.now();
        // The negotiated rate can change in place. Generated tracks can even report 30
        // while delivering 120. Follow the actual timestamps only near a rate that can pace the output.
        const { timestamp } = frame;
        if (windowStart === undefined || timestamp <= windowStart) {
          windowStart = timestamp;
          intervals = 0;
        } else if (sample.pace !== undefined && (timestamp - last) * average > GAP * 1_000_000 && ++gaps < MAX_GAPS) {
          windowStart = timestamp;
          intervals = 0;
        } else if (++intervals === RATE_WINDOW) {
          gaps = 0;
          const rate = intervals * 1_000_000 / (timestamp - windowStart);
          const steady = Math.abs(rate - average) < average * STEADY;
          average = steady ? average + (rate - average) * RATE_WEIGHT : rate;
          span = this.span(average, IN_STEP);
          sample.pace = !steady || average < SLOWEST_VIDEO ? undefined : span ? 1 / span : this.pace(average);
          windowStart = timestamp;
          intervals = 0;
        }
        last = timestamp;
        // Until the rate is known, and across a change of size, only the newest picture is of use.
        if (sample.pace === undefined || resized) {
          showNewest();
          if (span && this.samples.size === 1) this.onFrame(span);
        }
        while (sample.ready.length > RATE_WINDOW) sample.ready.shift()!.close();
      }
    } catch { /* Fall back to the video element when a device or processor fails. */ }
    finally {
      this.release(sample);
      sample.reader = undefined;
      reader.releaseLock();
    }
  }

  private release(sample: Sample): void {
    sample.frame?.close();
    sample.frame = undefined;
    sample.ready.splice(0).forEach((frame) => frame.close());
  }

  finishPaint(dispose = false) {
    for (const [track, sample] of this.samples) {
      if (sample.seen && !dispose) { sample.seen = false; continue; }
      this.samples.delete(track);
      this.release(sample);
      void sample.reader?.cancel().catch(() => undefined);
      sample.reader = undefined;
    }
  }
}
