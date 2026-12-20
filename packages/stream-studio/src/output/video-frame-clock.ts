/** Schedules the latest canvas frame and counts missed output intervals without catch-up bursts. */
export class VideoFrameClock {
  private nextFrameAt: number | null = null;
  private readonly interval: number;

  constructor(frameRate: number) {
    if (!Number.isFinite(frameRate) || frameRate <= 0) throw new Error('Video requires a positive frame rate.');
    this.interval = 1000 / frameRate;
  }

  delay(timestamp: number): number {
    return Math.max(0, (this.nextFrameAt ?? timestamp) - timestamp);
  }

  /** Slowly align the deadline to a single live source without following short scheduling jitter. */
  align(timestamp: number) {
    if (this.nextFrameAt === null) return;
    const error = timestamp - this.nextFrameAt;
    if (Math.abs(error) < this.interval * 0.8) this.nextFrameAt += error * 0.2;
  }

  /** Returns null when early, or the number of missed frames before this one. */
  advance(timestamp: number, earlyTolerance = 0): number | null {
    if (this.nextFrameAt === null) {
      this.nextFrameAt = timestamp + this.interval;
      return 0;
    }
    // Small clock tolerance avoids skipping a refresh due to rounded RAF timestamps.
    const tolerance = Math.min(0.5, this.interval / 8);
    if (timestamp + Math.max(earlyTolerance, tolerance) < this.nextFrameAt) return null;
    const missed = Math.max(0, Math.floor((timestamp + tolerance - this.nextFrameAt) / this.interval));
    this.nextFrameAt += (missed + 1) * this.interval;
    return missed;
  }
}
