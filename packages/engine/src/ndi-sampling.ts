import type { NdiPipelineStageStats } from '@lumacast/protocol';

export const MAX_PIPELINE_SPAN_MS = 60_000;

export const ROLLING_AVERAGE_WINDOW = 60;

export const MAX_TELEMETRY_COUNT = Number.MAX_SAFE_INTEGER;

export class RollingAverage {
  private samples: number[] = [];
  private sum = 0;
  private writeIndex = 0;

  constructor(private readonly windowSize: number = ROLLING_AVERAGE_WINDOW) {}

  push(value: number): number {
    if (!Number.isFinite(value) || value < 0) return this.value;
    if (this.samples.length < this.windowSize) {
      this.samples.push(value);
      this.sum += value;
    } else {
      this.sum += value - this.samples[this.writeIndex];
      this.samples[this.writeIndex] = value;
      this.writeIndex = (this.writeIndex + 1) % this.windowSize;
    }
    return this.value;
  }

  get value(): number {
    return this.samples.length === 0 ? 0 : this.sum / this.samples.length;
  }
}

// Plain ring buffer of recent samples — used for percentile + jitter
// calculations that need access to all recent values, not just an average.
export class RollingSampleBuffer {
  private readonly buffer: number[] = [];
  private writeIndex = 0;

  constructor(private readonly windowSize: number) {}

  push(value: number): void {
    if (!Number.isFinite(value)) return;
    if (this.buffer.length < this.windowSize) {
      this.buffer.push(value);
    } else {
      this.buffer[this.writeIndex] = value;
      this.writeIndex = (this.writeIndex + 1) % this.windowSize;
    }
  }

  snapshot(): number[] {
    return this.buffer.slice();
  }

  get size(): number {
    return this.buffer.length;
  }
}

export function percentile(sortedAscending: number[], p: number): number {
  if (sortedAscending.length === 0) return 0;
  const idx = Math.min(
    sortedAscending.length - 1,
    Math.floor((p / 100) * sortedAscending.length),
  );
  return sortedAscending[idx];
}

export function standardDeviation(samples: number[]): number {
  if (samples.length < 2) return 0;
  let sum = 0;
  for (const v of samples) sum += v;
  const mean = sum / samples.length;
  let varianceSum = 0;
  for (const v of samples) {
    const d = v - mean;
    varianceSum += d * d;
  }
  return Math.sqrt(varianceSum / samples.length);
}

// Record a sample only when the span is non-negative — clock skew between
// processes (Date.now() reordering on resume, NTP step) can produce
// nonsensical negatives that would skew percentiles.
export function pushSpan(buffer: RollingSampleBuffer, valueMs: number): number | null {
  if (!Number.isFinite(valueMs) || valueMs < 0 || valueMs > MAX_PIPELINE_SPAN_MS) return null;
  buffer.push(valueMs);
  return valueMs;
}

export function saturatingAddInt(current: number, next: number): number {
  if (!Number.isSafeInteger(current) || current < 0) current = 0;
  if (!Number.isSafeInteger(next) || next < 0) return current;
  const sum = current + next;
  return sum > MAX_TELEMETRY_COUNT ? MAX_TELEMETRY_COUNT : sum;
}

export function computeStageStats(buffer: RollingSampleBuffer, lastMs: number): NdiPipelineStageStats {
  const sorted = buffer.snapshot().sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    lastMs,
    count: buffer.size,
  };
}
