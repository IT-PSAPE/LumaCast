/**
 * Health of the renderer-hosted encode pipeline: MediaRecorder -> per-chunk IPC
 * -> ffmpeg stdin. The recorder emits a chunk every `expectedIntervalMs`; when
 * the renderer stalls (GC pause, main-thread starvation, a slow IPC consumer)
 * chunks arrive late or pile up in the write queue and the ingest starves.
 * This is a pure, clock-injected detector so the thresholds are testable.
 */

export interface ChunkHealthOptions {
  /** MediaRecorder timeslice. */
  expectedIntervalMs: number;
  /** A gap since the last chunk at or above this is a stall. */
  stallThresholdMs: number;
  /** Writes waiting behind the in-flight IPC call at or above this count as backpressure. */
  queueDepthWarning: number;
}

export const DEFAULT_CHUNK_HEALTH_OPTIONS: ChunkHealthOptions = {
  expectedIntervalMs: 1000,
  stallThresholdMs: 3000,
  queueDepthWarning: 3,
};

export interface ChunkHealthSnapshot {
  chunks: number;
  /** Time since the previous chunk when the latest one arrived. */
  lastIntervalMs: number | null;
  maxIntervalMs: number;
  /** Smoothed absolute deviation of chunk spacing from the expected interval. */
  jitterMs: number;
  /** Chunks accepted from the recorder whose IPC write has not finished (the IPC queue depth). */
  queueDepth: number;
  maxQueueDepth: number;
  lastWriteLatencyMs: number | null;
  /** Gaps that crossed the stall threshold, including the one in progress. */
  stallCount: number;
  /** True while no chunk has arrived for at least the stall threshold. */
  stalled: boolean;
  /** Milliseconds since the last chunk (or since start), the live length of a stall. */
  silenceMs: number;
  backpressure: boolean;
}

const JITTER_SMOOTHING = 0.2;

export class ChunkHealthMonitor {
  private readonly options: ChunkHealthOptions;
  private readonly startedAt: number;
  private lastChunkAt: number | null = null;
  private chunks = 0;
  private lastIntervalMs: number | null = null;
  private maxIntervalMs = 0;
  private jitterMs = 0;
  private queueDepth = 0;
  private maxQueueDepth = 0;
  private lastWriteLatencyMs: number | null = null;
  private stallCount = 0;
  private currentStallCounted = false;
  private paused = false;

  constructor(private readonly now: () => number, options: Partial<ChunkHealthOptions> = {}) {
    this.options = { ...DEFAULT_CHUNK_HEALTH_OPTIONS, ...options };
    this.startedAt = now();
  }

  /** A chunk came out of the recorder and is about to be written. */
  chunkArrived(): void {
    const at = this.now();
    const reference = this.lastChunkAt ?? this.startedAt;
    const interval = at - reference;
    if (this.chunks > 0) {
      this.lastIntervalMs = interval;
      this.maxIntervalMs = Math.max(this.maxIntervalMs, interval);
      this.jitterMs += (Math.abs(interval - this.options.expectedIntervalMs) - this.jitterMs) * JITTER_SMOOTHING;
    }
    if (interval >= this.options.stallThresholdMs && !this.currentStallCounted) this.stallCount += 1;
    this.currentStallCounted = false;
    this.lastChunkAt = at;
    this.chunks += 1;
    this.queueDepth += 1;
    this.maxQueueDepth = Math.max(this.maxQueueDepth, this.queueDepth);
  }

  /** The IPC write for one chunk finished (successfully or not). */
  writeFinished(latencyMs: number): void {
    this.queueDepth = Math.max(0, this.queueDepth - 1);
    this.lastWriteLatencyMs = latencyMs;
  }

  /** Paused recorders legitimately emit nothing; resuming restarts the gap clock. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.lastChunkAt = this.now();
  }

  snapshot(): ChunkHealthSnapshot {
    const reference = this.lastChunkAt ?? this.startedAt;
    const silenceMs = this.paused ? 0 : Math.max(0, this.now() - reference);
    const stalled = silenceMs >= this.options.stallThresholdMs;
    if (stalled && !this.currentStallCounted) {
      this.stallCount += 1;
      this.currentStallCounted = true;
    }
    return {
      chunks: this.chunks,
      lastIntervalMs: this.lastIntervalMs,
      maxIntervalMs: this.maxIntervalMs,
      jitterMs: Math.round(this.jitterMs),
      queueDepth: this.queueDepth,
      maxQueueDepth: this.maxQueueDepth,
      lastWriteLatencyMs: this.lastWriteLatencyMs,
      stallCount: this.stallCount,
      stalled,
      silenceMs,
      backpressure: this.queueDepth >= this.options.queueDepthWarning,
    };
  }
}

export function describeChunkHealth(health: ChunkHealthSnapshot): string {
  if (health.stalled) return `Encoder output stalled for ${(health.silenceMs / 1000).toFixed(1)} s`;
  if (health.backpressure) return `Stream writes are backing up (${health.queueDepth} queued)`;
  return `Chunk interval max ${Math.round(health.maxIntervalMs)} ms, jitter ${health.jitterMs} ms, queue ${health.queueDepth} (peak ${health.maxQueueDepth}), stalls ${health.stallCount}`;
}
