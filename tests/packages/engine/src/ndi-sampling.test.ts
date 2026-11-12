import { describe, expect, it } from 'vitest';
import {
  MAX_PIPELINE_SPAN_MS,
  MAX_TELEMETRY_COUNT,
  RollingAverage,
  RollingSampleBuffer,
  computeStageStats,
  percentile,
  pushSpan,
  saturatingAddInt,
  standardDeviation,
} from '../../../../packages/engine/src/ndi-sampling';

describe('RollingAverage', () => {
  it('averages the most recent window and evicts the oldest sample', () => {
    const avg = new RollingAverage(3);
    avg.push(3);
    avg.push(6);
    expect(avg.push(9)).toBe(6);
    expect(avg.push(12)).toBe(9); // 6, 9, 12
  });

  it('ignores negative and non-finite samples and is 0 when empty', () => {
    const avg = new RollingAverage(3);
    expect(avg.value).toBe(0);
    avg.push(Number.NaN);
    avg.push(-1);
    avg.push(Number.POSITIVE_INFINITY);
    expect(avg.value).toBe(0);
    expect(avg.push(4)).toBe(4);
  });
});

describe('RollingSampleBuffer', () => {
  it('keeps only the latest window of finite samples', () => {
    const buffer = new RollingSampleBuffer(3);
    for (const value of [1, 2, 3, Number.NaN, 4]) buffer.push(value);
    expect(buffer.size).toBe(3);
    expect(buffer.snapshot().sort((a, b) => a - b)).toEqual([2, 3, 4]);
  });

  it('hands out a copy, not its backing store', () => {
    const buffer = new RollingSampleBuffer(2);
    buffer.push(1);
    buffer.snapshot().push(99);
    expect(buffer.snapshot()).toEqual([1]);
  });
});

describe('percentile, standardDeviation and stage stats', () => {
  it('picks nearest-rank percentiles and clamps to the last sample', () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([1, 2, 3, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4], 100)).toBe(4);
  });

  it('computes population standard deviation, 0 below two samples', () => {
    expect(standardDeviation([5])).toBe(0);
    expect(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9])).toBe(2);
  });

  it('summarises a buffer with p50/p95/last/count', () => {
    const buffer = new RollingSampleBuffer(10);
    for (const v of [10, 30, 20, 40]) buffer.push(v);
    expect(computeStageStats(buffer, 40)).toEqual({ p50: 30, p95: 40, lastMs: 40, count: 4 });
  });
});

describe('pushSpan and saturatingAddInt', () => {
  it('records only non-negative spans within the pipeline bound', () => {
    const buffer = new RollingSampleBuffer(4);
    expect(pushSpan(buffer, 12)).toBe(12);
    expect(pushSpan(buffer, -1)).toBeNull();
    expect(pushSpan(buffer, MAX_PIPELINE_SPAN_MS + 1)).toBeNull();
    expect(pushSpan(buffer, Number.NaN)).toBeNull();
    expect(buffer.snapshot()).toEqual([12]);
  });

  it('adds counters safely: resets corrupt totals, ignores bad increments, saturates', () => {
    expect(saturatingAddInt(1, 2)).toBe(3);
    expect(saturatingAddInt(-5, 2)).toBe(2);
    expect(saturatingAddInt(4, -1)).toBe(4);
    expect(saturatingAddInt(4, 1.5)).toBe(4);
    expect(saturatingAddInt(MAX_TELEMETRY_COUNT, 10)).toBe(MAX_TELEMETRY_COUNT);
  });
});
