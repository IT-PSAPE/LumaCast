import { performance } from 'node:perf_hooks';
import { ndiVideoFrameIntervalMs, type NdiFrameRate } from '@lumacast/protocol';
import { readGpuFrameMetadata } from './gpu-texture-metadata';

export interface GpuFrameResult {
  conversionDurationMs: number;
  sendDurationMs: number;
  frameBytes: number;
}

interface FrameLease { release(): void }
/** Only trusted Electron paint events may supply a same-process native pointer. */
export function isFullGpuFrame(info: unknown, platform: string = 'darwin'): boolean {
  return readGpuFrameMetadata(info, platform) !== null;
}

function p95(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}

/** At most one native submission and one newest pending texture are retained. */
export class GpuFrameQueue<T extends FrameLease> {
  private pending: T | null = null;
  private draining: Promise<void> | null = null;
  private stopped = false;
  private received = 0;
  private sent = 0;
  private replaced = 0;
  private failed = 0;
  private lastError: string | null = null;
  private releaseFailure: { error: unknown } | null = null;
  private measuredFrames = 0;
  private firstMeasuredAt = 0;
  private lastMeasuredAt = 0;
  private frameBytes = 0;
  private readonly conversionSamples: number[] = [];
  private readonly sendSamples: number[] = [];
  private readonly totalSamples: number[] = [];
  private readonly intervalSamples: number[] = [];
  private frameIntervalMs: number | null = null;
  private nextSubmissionAtMs: number | null = null;
  private pacingWait: { timer: ReturnType<typeof setTimeout>; resolve(): void } | null = null;

  constructor(
    private readonly submit: (frame: T) => Promise<GpuFrameResult>,
    private readonly warmupFrames = 30,
    private readonly onReleaseError?: (error: unknown) => void,
    frameRate?: NdiFrameRate,
  ) {
    if (frameRate !== undefined) this.setFrameRate(frameRate);
  }

  setFrameRate(rate: NdiFrameRate): void {
    const interval = ndiVideoFrameIntervalMs(rate);
    if (interval === this.frameIntervalMs) return;
    this.frameIntervalMs = interval;
    this.nextSubmissionAtMs = null;
    this.wakePacer();
  }

  private wakePacer(): void {
    if (!this.pacingWait) return;
    const wait = this.pacingWait;
    this.pacingWait = null;
    clearTimeout(wait.timer);
    wait.resolve();
  }

  private async waitForSlot(): Promise<void> {
    while (this.pending && !this.stopped && this.nextSubmissionAtMs !== null) {
      const remaining = this.nextSubmissionAtMs - performance.now();
      // Small paint timing fluctuations may use the current slot early.
      if (remaining <= 1) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { this.pacingWait = null; resolve(); }, Math.ceil(remaining));
        this.pacingWait = { timer, resolve };
      });
    }
  }

  private advanceSlot(now: number): void {
    if (this.frameIntervalMs === null) return;
    const interval = this.frameIntervalMs;
    const previous = this.nextSubmissionAtMs;
    // Preserve the rational phase during motion, and start a new phase after
    // a long gap. Never catch up missed slots with consecutive submissions.
    this.nextSubmissionAtMs = previous === null || now - previous > interval / 4
      ? now + interval : previous + interval;
  }

  /** Release rejected textures through the same error path as queued leases. */
  releaseFrame(frame: FrameLease): void {
    try {
      frame.release();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      if (!this.releaseFailure) {
        this.releaseFailure = { error };
        try { this.onReleaseError?.(error); }
        catch (reportError) { console.error('[GpuFrameQueue] Failed to report texture release error:', reportError); }
      }
    }
  }

  offer(frame: T): void {
    if (this.stopped) { this.releaseFrame(frame); return; }
    this.received += 1;
    if (this.pending) { this.releaseFrame(this.pending); this.replaced += 1; }
    this.pending = frame;
    if (!this.draining) this.startDrain();
  }

  private startDrain(): void {
    this.draining = this.drain().finally(() => {
      this.draining = null;
      if (this.pending && !this.stopped) this.startDrain();
    });
  }

  async flush(): Promise<void> { while (this.draining) await this.draining; }

  discardPending(): void {
    const frame = this.pending;
    this.pending = null;
    this.wakePacer();
    if (frame) this.releaseFrame(frame);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.discardPending();
    await this.flush();
    if (this.releaseFailure) throw this.releaseFailure.error;
  }

  report() {
    const span = this.lastMeasuredAt - this.firstMeasuredAt;
    return {
      received: this.received, sent: this.sent, replaced: this.replaced, failed: this.failed,
      lastError: this.lastError, measuredFrames: this.measuredFrames,
      freshFps: span > 0 ? (this.measuredFrames - 1) * 1000 / span : 0,
      conversionP95Ms: p95(this.conversionSamples), sendP95Ms: p95(this.sendSamples),
      totalP95Ms: p95(this.totalSamples), intervalP95Ms: p95(this.intervalSamples), frameBytes: this.frameBytes,
    };
  }

  private async drain(): Promise<void> {
    while (this.pending && !this.stopped) {
      if (this.nextSubmissionAtMs !== null) await this.waitForSlot();
      if (!this.pending || this.stopped) break;
      const frame = this.pending;
      this.pending = null;
      const startedAt = performance.now();
      this.advanceSlot(startedAt);
      try {
        const result = await this.submit(frame);
        const completedAt = performance.now();
        this.sent += 1;
        this.frameBytes = result.frameBytes;
        if (this.sent > this.warmupFrames) {
          if (this.measuredFrames === 0) this.firstMeasuredAt = completedAt;
          else this.sample(this.intervalSamples, completedAt - this.lastMeasuredAt);
          this.lastMeasuredAt = completedAt;
          this.measuredFrames += 1;
          this.sample(this.conversionSamples, result.conversionDurationMs);
          this.sample(this.sendSamples, result.sendDurationMs);
          this.sample(this.totalSamples, completedAt - startedAt);
        }
      } catch (error) {
        this.failed += 1;
        this.lastError = error instanceof Error ? error.message : String(error);
      } finally {
        this.releaseFrame(frame);
      }
    }
  }

  private sample(samples: number[], value: number): void {
    samples.push(value);
    if (samples.length > 512) samples.shift();
  }
}
