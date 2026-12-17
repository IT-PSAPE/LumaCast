// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { reconnectDelayMs } from '../../../../packages/stream-host/src/reconnect-policy';

const options = { baseDelayMs: 1000, maxDelayMs: 15_000, jitter: 0.25, random: () => 0.5 };

describe('reconnect backoff', () => {
  it('doubles then caps', () => {
    expect([1, 2, 3, 4, 5, 6, 50].map((attempt) => reconnectDelayMs(attempt, options))).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
  it('applies jitter in both directions within the bound', () => {
    expect(reconnectDelayMs(2, { ...options, random: () => 0 })).toBe(1500);
    expect(reconnectDelayMs(2, { ...options, random: () => 1 })).toBe(2500);
  });
  it('is zero when the base delay is zero', () => {
    expect(reconnectDelayMs(9, { ...options, baseDelayMs: 0 })).toBe(0);
  });
});
