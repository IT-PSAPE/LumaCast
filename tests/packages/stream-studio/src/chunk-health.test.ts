import { describe, expect, it } from 'vitest';
import { ChunkHealthMonitor, describeChunkHealth } from '../../../../packages/stream-studio/src/features/streaming/chunk-health';

function harness(options = {}) {
  let time = 0;
  const monitor = new ChunkHealthMonitor(() => time, options);
  return { monitor, advance: (ms: number) => { time += ms; } };
}

describe('ChunkHealthMonitor', () => {
  it('stays healthy with chunks on the expected cadence', () => {
    const { monitor, advance } = harness();
    for (let index = 0; index < 5; index += 1) {
      advance(1000);
      monitor.chunkArrived();
      monitor.writeFinished(12);
    }
    const snapshot = monitor.snapshot();
    expect(snapshot).toMatchObject({ chunks: 5, lastIntervalMs: 1000, maxIntervalMs: 1000, jitterMs: 0, queueDepth: 0, maxQueueDepth: 1, stallCount: 0, stalled: false, backpressure: false, lastWriteLatencyMs: 12 });
  });

  it('measures jitter and the longest gap', () => {
    const { monitor, advance } = harness();
    advance(1000); monitor.chunkArrived(); monitor.writeFinished(1);
    advance(1500); monitor.chunkArrived(); monitor.writeFinished(1);
    advance(800); monitor.chunkArrived(); monitor.writeFinished(1);
    const snapshot = monitor.snapshot();
    expect(snapshot.maxIntervalMs).toBe(1500);
    expect(snapshot.jitterMs).toBeGreaterThan(0);
    expect(snapshot.stallCount).toBe(0);
  });

  it('detects a stall while no chunk arrives and counts it once', () => {
    const { monitor, advance } = harness({ stallThresholdMs: 3000 });
    advance(1000); monitor.chunkArrived(); monitor.writeFinished(1);
    advance(2999);
    expect(monitor.snapshot().stalled).toBe(false);
    advance(1);
    expect(monitor.snapshot()).toMatchObject({ stalled: true, silenceMs: 3000, stallCount: 1 });
    advance(5000);
    expect(monitor.snapshot()).toMatchObject({ stalled: true, silenceMs: 8000, stallCount: 1 });
    monitor.chunkArrived();
    const recovered = monitor.snapshot();
    expect(recovered).toMatchObject({ stalled: false, stallCount: 1 });
    expect(recovered.maxIntervalMs).toBe(8000);
  });

  it('counts a long gap seen only when the late chunk finally arrives', () => {
    const { monitor, advance } = harness({ stallThresholdMs: 3000 });
    advance(1000); monitor.chunkArrived(); monitor.writeFinished(1);
    advance(4000); monitor.chunkArrived();
    expect(monitor.snapshot().stallCount).toBe(1);
  });

  it('reports backpressure when writes queue up behind a slow IPC call, and clears it as they drain', () => {
    const { monitor, advance } = harness({ queueDepthWarning: 3 });
    for (let index = 0; index < 3; index += 1) { advance(1000); monitor.chunkArrived(); }
    expect(monitor.snapshot()).toMatchObject({ queueDepth: 3, maxQueueDepth: 3, backpressure: true });
    monitor.writeFinished(2500);
    expect(monitor.snapshot()).toMatchObject({ queueDepth: 2, backpressure: false });
    expect(describeChunkHealth({ ...monitor.snapshot(), backpressure: true })).toContain('backing up');
  });

  it('does not call a paused recorder stalled and restarts the gap clock on resume', () => {
    const { monitor, advance } = harness();
    advance(1000); monitor.chunkArrived(); monitor.writeFinished(1);
    monitor.setPaused(true);
    advance(60_000);
    expect(monitor.snapshot().stalled).toBe(false);
    monitor.setPaused(false);
    advance(1000);
    expect(monitor.snapshot()).toMatchObject({ stalled: false, silenceMs: 1000 });
  });

  it('measures startup silence from creation, so an encoder that never emits is a stall', () => {
    const { monitor, advance } = harness();
    advance(3500);
    expect(monitor.snapshot()).toMatchObject({ chunks: 0, stalled: true, stallCount: 1 });
    expect(describeChunkHealth(monitor.snapshot())).toBe('Encoder output stalled for 3.5 s');
  });
});
