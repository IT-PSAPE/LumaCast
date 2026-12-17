import { describe, expect, it } from 'vitest';
import { aggregateOutputStatuses } from '../../../../packages/stream-studio/src/features/streaming/output-status';

describe('aggregateOutputStatuses', () => {
  it('prefers live, then connecting, then error, else stopped', () => {
    expect(aggregateOutputStatuses({})).toEqual({ state: 'stopped' });
    expect(aggregateOutputStatuses({ a: { state: 'error' }, b: { state: 'connecting' } }).state).toBe('connecting');
    expect(aggregateOutputStatuses({ a: { state: 'error' } }).state).toBe('error');
    expect(aggregateOutputStatuses({ a: { state: 'connecting' }, b: { state: 'live' } }).state).toBe('live');
  });

  it('reports the worst dropped-frame count across live outputs', () => {
    const status = aggregateOutputStatuses({
      a: { state: 'live', droppedFrames: 4 },
      b: { state: 'live', droppedFrames: 40 },
      c: { state: 'connecting', droppedFrames: 900 },
    });
    expect(status.droppedFrames).toBe(40);
  });

  it('leaves droppedFrames undefined when no live output reports it', () => {
    expect(aggregateOutputStatuses({ a: { state: 'live' } }).droppedFrames).toBeUndefined();
  });
});
