import { trackFrameRate } from './track-frame-rate';

type ProcessorConstructor = new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};

interface Sample {
  reader?: ReadableStreamDefaultReader<VideoFrame>;
  frame?: VideoFrame;
  seen: boolean;
  receivedAt?: number;
}

/** Read live tracks before the monitor's presentation clock discards intermediate frames.
 * A composition borrows the newest frame for one synchronous paint. It never owns the track. */
export class LiveFrames {
  private readonly samples = new Map<MediaStreamTrack, Sample>();
  private readonly Processor = (globalThis as typeof globalThis & { MediaStreamTrackProcessor?: ProcessorConstructor }).MediaStreamTrackProcessor;

  /** `onFrame` gets how many output frames each input frame lasts. */
  constructor(private readonly onFrame: (span: number) => void, private readonly rate: number) {}

  /** An input at the output's rate, or half of it, can pace the composition. Zero for any other. */
  private span(inputRate: number, tolerance: number): number {
    return [1, 2].find((span) => Math.abs(inputRate * span - this.rate) < this.rate * tolerance) ?? 0;
  }

  get(video: HTMLVideoElement): HTMLVideoElement | VideoFrame {
    const stream = video.srcObject;
    if (!this.Processor || video.paused || !stream || !('getVideoTracks' in stream)) return video;
    const tracks = stream.getVideoTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || !track.enabled || track.muted || track.readyState !== 'live') return video;
    let sample = this.samples.get(track);
    if (!sample) {
      sample = { seen: true };
      this.samples.set(track, sample);
      try {
        const inputRate = trackFrameRate(track);
        sample.reader = new this.Processor({ track, maxBufferSize: 1 }).readable.getReader();
        void this.read(sample, sample.reader, inputRate ? this.span(inputRate, 0.01) : 1);
      } catch { /* A runtime without a usable processor can still present the video element. */ }
    }
    sample.seen = true;
    const frame = sample.frame;
    // A stalled reader must not freeze a still-playing HTML video indefinitely.
    return frame && performance.now() - (sample.receivedAt ?? 0) < Math.max(100, 2000 / this.rate)
      && frame.displayWidth === video.videoWidth && frame.displayHeight === video.videoHeight ? frame : video;
  }

  private async read(sample: Sample, reader: ReadableStreamDefaultReader<VideoFrame>, span: number) {
    let windowStart: number | undefined;
    let intervals = 0;
    try {
      while (sample.reader) {
        const result = await reader.read();
        if (result.done) break;
        if (!sample.reader) { result.value.close(); break; }
        sample.frame?.close();
        sample.frame = result.value;
        sample.receivedAt = performance.now();
        // The negotiated rate can change in place. Generated tracks can even report 30
        // while delivering 120. Follow the actual timestamps only near a rate that can pace the output.
        const timestamp = result.value.timestamp;
        if (windowStart === undefined || timestamp <= windowStart) {
          windowStart = timestamp;
          intervals = 0;
        } else if (++intervals === 12) {
          span = this.span(intervals * 1_000_000 / (timestamp - windowStart), 0.05);
          windowStart = timestamp;
          intervals = 0;
        }
        if (span && this.samples.size === 1) this.onFrame(span);
      }
    } catch { /* Fall back to the video element when a device or processor fails. */ }
    finally {
      sample.frame?.close();
      sample.frame = undefined;
      sample.reader = undefined;
      reader.releaseLock();
    }
  }

  finishPaint(dispose = false) {
    for (const [track, sample] of this.samples) {
      if (sample.seen && !dispose) { sample.seen = false; continue; }
      this.samples.delete(track);
      sample.frame?.close();
      sample.frame = undefined;
      void sample.reader?.cancel().catch(() => undefined);
      sample.reader = undefined;
    }
  }
}
