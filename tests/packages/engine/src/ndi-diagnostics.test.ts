import { describe, expect, it } from 'vitest';
import {
  MAX_ACCEPTED_TAKE_KEYS,
  cloneSenderPerformance,
  createEmptyFrameDropReasons,
  createEmptyPipelineLatency,
  createEmptySenderPerformanceDiagnostics,
  isValidAcceptedCorrelationSpan,
  mergeFrameDropReasons,
  planAcceptedCorrelationAggregation,
  type SenderState,
} from '../../../../packages/engine/src/ndi-diagnostics';
import { MAX_PIPELINE_SPAN_MS } from '../../../../packages/engine/src/ndi-sampling';

function senderWithKeys(): Pick<SenderState, 'acceptedTakeKeys' | 'acceptedTakeKeySet'> {
  return { acceptedTakeKeys: [], acceptedTakeKeySet: new Set() };
}

describe('mergeFrameDropReasons', () => {
  it('adds positive integer counts and ignores everything else', () => {
    const target = createEmptyFrameDropReasons();
    mergeFrameDropReasons(target, { backpressure: 2, ackTimeout: -1, captureFailed: 1.5, bitmapFailed: Number.NaN });
    mergeFrameDropReasons(target, { backpressure: 3 });
    mergeFrameDropReasons(target, undefined);
    expect(target.backpressure).toBe(5);
    expect(target.ackTimeout).toBe(0);
    expect(target.captureFailed).toBe(0);
    expect(target.bitmapFailed).toBe(0);
  });
});

describe('isValidAcceptedCorrelationSpan', () => {
  it('accepts spans inside [0, MAX_PIPELINE_SPAN_MS] only', () => {
    expect(isValidAcceptedCorrelationSpan(110, 100)).toBe(10);
    expect(isValidAcceptedCorrelationSpan(100, 110)).toBeNull();
    expect(isValidAcceptedCorrelationSpan(MAX_PIPELINE_SPAN_MS + 1, 0)).toBeNull();
    expect(isValidAcceptedCorrelationSpan(Number.NaN, 0)).toBeNull();
  });
});

describe('planAcceptedCorrelationAggregation', () => {
  const telemetry = (sequenceId: number) => ({
    takeKind: 'take' as const,
    takeReason: 'operator' as never,
    takeIssuedAtMs: 100,
    takeSessionId: 'session',
    takeSequenceId: sequenceId,
  });

  it('accepts a take once and rejects the duplicate', () => {
    const sender = senderWithKeys();
    const first = planAcceptedCorrelationAggregation(sender as SenderState, telemetry(1) as never, 150);
    expect(first).toMatchObject({ kind: 'take', spanMs: 50, takeKey: 'session:1' });
    expect(planAcceptedCorrelationAggregation(sender as SenderState, telemetry(1) as never, 150)).toBeNull();
  });

  it('rejects incomplete or non-take telemetry', () => {
    const sender = senderWithKeys() as SenderState;
    expect(planAcceptedCorrelationAggregation(sender, { takeKind: 'none' } as never, 150)).toBeNull();
    expect(planAcceptedCorrelationAggregation(sender, { ...telemetry(1), takeSessionId: '' } as never, 150)).toBeNull();
    expect(planAcceptedCorrelationAggregation(sender, { ...telemetry(1), takeSequenceId: 1.5 } as never, 150)).toBeNull();
  });

  it('bounds remembered keys so a long session cannot grow without limit', () => {
    const sender = senderWithKeys() as SenderState;
    for (let i = 0; i < MAX_ACCEPTED_TAKE_KEYS + 10; i += 1) {
      planAcceptedCorrelationAggregation(sender, telemetry(i) as never, 150);
    }
    expect(sender.acceptedTakeKeys).toHaveLength(MAX_ACCEPTED_TAKE_KEYS);
    expect(sender.acceptedTakeKeySet.size).toBe(MAX_ACCEPTED_TAKE_KEYS);
    expect(sender.acceptedTakeKeySet.has('session:0')).toBe(false);
  });
});

describe('empty/clone helpers', () => {
  it('creates independent empty latency records', () => {
    const a = createEmptyPipelineLatency();
    const b = createEmptyPipelineLatency();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });

  it('clones sender performance without sharing nested objects', () => {
    const original = createEmptySenderPerformanceDiagnostics();
    const copy = cloneSenderPerformance(original);
    expect(copy).toEqual(original);
    expect(copy.pipeline).not.toBe(original.pipeline);
  });
});
