import { describe, expect, it } from 'vitest';
import { computeStreamFigures } from '../../../../packages/stream-studio/src/features/status';

const idle = { streamStatus: { state: 'stopped' as const }, streamingStartedAt: null, frameRate: 30, recordingActive: false, runtimeStats: { cpuPercent: 5, memoryMb: 100, diskFreeBytes: 9e9, recordingBytes: null }, now: 100_000 };

describe('computeStreamFigures', () => {
  it('has nothing to report while idle', () => {
    expect(computeStreamFigures(idle)).toEqual({ bitrateKbps: undefined, droppedFrames: undefined, droppedPercent: undefined, diskFreeBytes: undefined });
  });
  it('reports bitrate and dropped frames, with a percentage of the frames due, while live', () => {
    const figures = computeStreamFigures({ ...idle, streamStatus: { state: 'live', bitrateKbps: 5800, droppedFrames: 30 }, streamingStartedAt: 90_000 });
    expect(figures.bitrateKbps).toBe(5800);
    expect(figures.droppedFrames).toBe(30);
    expect(figures.droppedPercent).toBeCloseTo(10);
  });
  it('treats a live stream with no report yet as zero kbps and no drops, without a percentage before time has passed', () => {
    const figures = computeStreamFigures({ ...idle, streamStatus: { state: 'live' }, streamingStartedAt: 100_000 });
    expect(figures).toMatchObject({ bitrateKbps: 0, droppedFrames: 0, droppedPercent: undefined });
  });
  it('shows nothing from a stream that is only connecting or has failed', () => {
    expect(computeStreamFigures({ ...idle, streamStatus: { state: 'connecting' } }).bitrateKbps).toBeUndefined();
    expect(computeStreamFigures({ ...idle, streamStatus: { state: 'error', message: 'x' } }).droppedFrames).toBeUndefined();
  });
  it('reports free disk space only while recording and only when the host measured it', () => {
    expect(computeStreamFigures({ ...idle, recordingActive: true }).diskFreeBytes).toBe(9e9);
    expect(computeStreamFigures({ ...idle, recordingActive: true, runtimeStats: { cpuPercent: 1, memoryMb: 1, diskFreeBytes: null, recordingBytes: 0 } }).diskFreeBytes).toBeUndefined();
    expect(computeStreamFigures({ ...idle, recordingActive: true, runtimeStats: null }).diskFreeBytes).toBeUndefined();
  });
  it('never exceeds 100 percent', () => {
    expect(computeStreamFigures({ ...idle, streamStatus: { state: 'live', droppedFrames: 99_999 }, streamingStartedAt: 99_000 }).droppedPercent).toBe(100);
  });
});
