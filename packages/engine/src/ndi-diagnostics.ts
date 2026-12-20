import type { NdiActiveSenderDiagnostics, NdiFrameDropReason, NdiFrameDropReasonCounts, NdiFrameTelemetry, NdiFrameRate, NdiOutputName, NdiTakeReason, NdiPipelineLatencyDiagnostics, NdiPipelineStageStats, NdiSenderAudioDiagnostics, NdiSenderPerformanceDiagnostics } from '@lumacast/protocol';
import { RollingAverage, RollingSampleBuffer, pushSpan, saturatingAddInt, computeStageStats, MAX_PIPELINE_SPAN_MS } from './ndi-sampling';

export interface PipelineSampleBuffers {
  frameAgeAtNativeSend: RollingSampleBuffer;
  signatureToNativeSend: RollingSampleBuffer;
  activateToNativeSend: RollingSampleBuffer;
  takeToNativeSend: RollingSampleBuffer;
  takeReasonToNativeSend: Record<NdiTakeReason, RollingSampleBuffer>;
  captureToRendererSend: RollingSampleBuffer;
  rendererToMainIpc: RollingSampleBuffer;
  mainHandler: RollingSampleBuffer;
  mainToHostIpc: RollingSampleBuffer;
  directWorkerToHostIpc: RollingSampleBuffer;
  hostToNative: RollingSampleBuffer;
}

export interface PipelineLastSamples {
  frameAgeAtNativeSend: number;
  signatureToNativeSend: number;
  activateToNativeSend: number;
  takeToNativeSend: number;
  takeReasonToNativeSend: Record<NdiTakeReason, number>;
  captureToRendererSend: number;
  rendererToMainIpc: number;
  mainHandler: number;
  mainToHostIpc: number;
  directWorkerToHostIpc: number;
  hostToNative: number;
}

export interface SenderState {
  diagnostics: NdiActiveSenderDiagnostics;
  outputName: NdiOutputName;
  frameRate: NdiFrameRate;
  frameIntervalMs: number;
  nextReplayAtMs: number;
  lastFrame: Uint8Array | null;
  hasGpuFrame: boolean;
  gpuFrameInFlight: Promise<void> | null;
  lastFrameWidth: number;
  lastFrameHeight: number;
  lastSendAt: number;
  captureDurationRolling: RollingAverage;
  readbackDurationRolling: RollingAverage;
  sendDurationRolling: RollingAverage;
  sendDurationSamples: RollingSampleBuffer;
  sendIntervalSamples: RollingSampleBuffer;
  pipelineSamples: PipelineSampleBuffers;
  pipelineLastSamples: PipelineLastSamples;
  acceptedTakeKeys: string[];
  acceptedTakeKeySet: Set<string>;
}

export interface AcceptedCorrelationAggregation {
  kind: 'activate' | 'take';
  reason: NdiTakeReason;
  spanMs: number;
  takeKey: string;
}

export function createEmptySenderPerformanceDiagnostics(): NdiSenderPerformanceDiagnostics {
  return {
    framesCaptured: 0,
    framesSent: 0,
    framesReplayed: 0,
    framesRejected: 0,
    skippedCaptures: 0,
    framesDroppedBackpressure: 0,
    correctiveFrameRetries: 0,
    frameDrops: createEmptyFrameDropReasons(),
    bytesReceived: 0,
    cacheCopyBytes: 0,
    avgCaptureDurationMs: 0,
    avgReadbackDurationMs: 0,
    avgSendDurationMs: 0,
    p50SendDurationMs: 0,
    p95SendDurationMs: 0,
    p99SendDurationMs: 0,
    sendIntervalJitterMs: 0,
    lastFrameBytes: 0,
    minFrameBytes: 0,
    maxFrameBytes: 0,
    blackoutFramesSent: 0,
    pipeline: createEmptyPipelineLatency(),
  };
}

export function createEmptyPipelineStageStats(): NdiPipelineStageStats {
  return { p50: 0, p95: 0, lastMs: 0, count: 0 };
}

export function createEmptyPipelineLatency(): NdiPipelineLatencyDiagnostics {
  return {
    frameAgeAtNativeSend: createEmptyPipelineStageStats(),
    signatureToNativeSend: createEmptyPipelineStageStats(),
    activateToNativeSend: createEmptyPipelineStageStats(),
    takeToNativeSend: createEmptyPipelineStageStats(),
    takeReasonToNativeSend: {
      sequential: createEmptyPipelineStageStats(),
      jump: createEmptyPipelineStageStats(),
      crossItem: createEmptyPipelineStageStats(),
      automation: createEmptyPipelineStageStats(),
    },
    captureToRendererSend: createEmptyPipelineStageStats(),
    rendererToMainIpc: createEmptyPipelineStageStats(),
    mainHandler: createEmptyPipelineStageStats(),
    mainToHostIpc: createEmptyPipelineStageStats(),
    directWorkerToHostIpc: createEmptyPipelineStageStats(),
    hostToNative: createEmptyPipelineStageStats(),
  };
}

export function createEmptyPipelineLastSamples(): PipelineLastSamples {
  return {
    frameAgeAtNativeSend: 0,
    signatureToNativeSend: 0,
    activateToNativeSend: 0,
    takeToNativeSend: 0,
    takeReasonToNativeSend: {
      sequential: 0,
      jump: 0,
      crossItem: 0,
      automation: 0,
    },
    captureToRendererSend: 0,
    rendererToMainIpc: 0,
    mainHandler: 0,
    mainToHostIpc: 0,
    directWorkerToHostIpc: 0,
    hostToNative: 0,
  };
}

export function createEmptyFrameDropReasons(): NdiFrameDropReasonCounts {
  return {
    backpressure: 0,
    ackTimeout: 0,
    captureFailed: 0,
    bitmapFailed: 0,
    invalidPayload: 0,
    outputDisabled: 0,
    senderUnavailable: 0,
    nativeSendFailed: 0,
  };
}

export function mergeFrameDropReasons(
  target: NdiFrameDropReasonCounts,
  source: Partial<NdiFrameDropReasonCounts> | undefined,
): void {
  if (!source) return;
  for (const reason of Object.keys(source) as NdiFrameDropReason[]) {
    const next = source[reason];
    if (!Number.isSafeInteger(next) || typeof next !== 'number' || next <= 0) continue;
    target[reason] = saturatingAddInt(target[reason], next);
  }
}

export function recordPipelineSpans(
  sender: SenderState,
  telemetry: NdiFrameTelemetry,
  nativeSentAtMs: number,
  acceptedCorrelation: AcceptedCorrelationAggregation | null,
): void {
  const {
    signatureChangedAtMs,
    captureStartedAtMs,
    rendererSendAtMs,
    mainReceivedAtMs,
    proxyForwardedAtMs,
    hostReceivedAtMs,
  } = telemetry;
  const samples = sender.pipelineSamples;
  const last = sender.pipelineLastSamples;

  if (typeof captureStartedAtMs === 'number') {
    const v = pushSpan(samples.frameAgeAtNativeSend, nativeSentAtMs - captureStartedAtMs);
    if (v !== null) last.frameAgeAtNativeSend = v;
    if (typeof rendererSendAtMs === 'number') {
      const c = pushSpan(samples.captureToRendererSend, rendererSendAtMs - captureStartedAtMs);
      if (c !== null) last.captureToRendererSend = c;
    }
  }
  if (typeof signatureChangedAtMs === 'number') {
    const v = pushSpan(samples.signatureToNativeSend, nativeSentAtMs - signatureChangedAtMs);
    if (v !== null) last.signatureToNativeSend = v;
  }
  if (acceptedCorrelation?.kind === 'activate') {
    const v = pushSpan(samples.activateToNativeSend, acceptedCorrelation.spanMs);
    if (v !== null) last.activateToNativeSend = v;
  }
  if (acceptedCorrelation?.kind === 'take') {
    const v = pushSpan(samples.takeToNativeSend, acceptedCorrelation.spanMs);
    if (v !== null) last.takeToNativeSend = v;
  }
  if (acceptedCorrelation) {
    const v = pushSpan(samples.takeReasonToNativeSend[acceptedCorrelation.reason], acceptedCorrelation.spanMs);
    if (v !== null) last.takeReasonToNativeSend[acceptedCorrelation.reason] = v;
  }
  if (typeof rendererSendAtMs === 'number' && typeof mainReceivedAtMs === 'number') {
    const v = pushSpan(samples.rendererToMainIpc, mainReceivedAtMs - rendererSendAtMs);
    if (v !== null) last.rendererToMainIpc = v;
  }
  if (typeof mainReceivedAtMs === 'number' && typeof proxyForwardedAtMs === 'number') {
    const v = pushSpan(samples.mainHandler, proxyForwardedAtMs - mainReceivedAtMs);
    if (v !== null) last.mainHandler = v;
  }
  if (typeof proxyForwardedAtMs === 'number' && typeof hostReceivedAtMs === 'number') {
    const v = pushSpan(samples.mainToHostIpc, hostReceivedAtMs - proxyForwardedAtMs);
    if (v !== null) last.mainToHostIpc = v;
  }
  if (
    typeof rendererSendAtMs === 'number'
    && typeof hostReceivedAtMs === 'number'
    && typeof mainReceivedAtMs !== 'number'
    && typeof proxyForwardedAtMs !== 'number'
  ) {
    const v = pushSpan(samples.directWorkerToHostIpc, hostReceivedAtMs - rendererSendAtMs);
    if (v !== null) last.directWorkerToHostIpc = v;
  }
  if (typeof hostReceivedAtMs === 'number') {
    const v = pushSpan(samples.hostToNative, nativeSentAtMs - hostReceivedAtMs);
    if (v !== null) last.hostToNative = v;
  }

  const pipeline = sender.diagnostics.performance.pipeline;
  pipeline.frameAgeAtNativeSend = computeStageStats(samples.frameAgeAtNativeSend, last.frameAgeAtNativeSend);
  pipeline.signatureToNativeSend = computeStageStats(samples.signatureToNativeSend, last.signatureToNativeSend);
  pipeline.activateToNativeSend = computeStageStats(samples.activateToNativeSend, last.activateToNativeSend);
  pipeline.takeToNativeSend = computeStageStats(samples.takeToNativeSend, last.takeToNativeSend);
  pipeline.takeReasonToNativeSend = {
    sequential: computeStageStats(samples.takeReasonToNativeSend.sequential, last.takeReasonToNativeSend.sequential),
    jump: computeStageStats(samples.takeReasonToNativeSend.jump, last.takeReasonToNativeSend.jump),
    crossItem: computeStageStats(samples.takeReasonToNativeSend.crossItem, last.takeReasonToNativeSend.crossItem),
    automation: computeStageStats(samples.takeReasonToNativeSend.automation, last.takeReasonToNativeSend.automation),
  };
  pipeline.captureToRendererSend = computeStageStats(samples.captureToRendererSend, last.captureToRendererSend);
  pipeline.rendererToMainIpc = computeStageStats(samples.rendererToMainIpc, last.rendererToMainIpc);
  pipeline.mainHandler = computeStageStats(samples.mainHandler, last.mainHandler);
  pipeline.mainToHostIpc = computeStageStats(samples.mainToHostIpc, last.mainToHostIpc);
  pipeline.directWorkerToHostIpc = computeStageStats(samples.directWorkerToHostIpc, last.directWorkerToHostIpc);
  pipeline.hostToNative = computeStageStats(samples.hostToNative, last.hostToNative);
}

export const MAX_ACCEPTED_TAKE_KEYS = 128;

export function isValidAcceptedCorrelationSpan(
  nativeSentAtMs: number,
  takeIssuedAtMs: number,
): number | null {
  if (!Number.isFinite(nativeSentAtMs) || !Number.isFinite(takeIssuedAtMs)) return null;
  const spanMs = nativeSentAtMs - takeIssuedAtMs;
  if (spanMs < 0 || spanMs > MAX_PIPELINE_SPAN_MS) return null;
  return spanMs;
}

export function planAcceptedCorrelationAggregation(
  sender: SenderState,
  telemetry: NdiFrameTelemetry,
  nativeSentAtMs: number,
): AcceptedCorrelationAggregation | null {
  if (telemetry.takeKind !== 'take' && telemetry.takeKind !== 'activate') return null;
  if (telemetry.takeReason == null) return null;
  if (typeof telemetry.takeIssuedAtMs !== 'number') return null;
  const takeSessionId = telemetry.takeSessionId;
  const sequenceId = telemetry.takeSequenceId;
  if (typeof takeSessionId !== 'string' || takeSessionId.length === 0) return null;
  if (typeof sequenceId !== 'number' || !Number.isInteger(sequenceId)) return null;
  const spanMs = isValidAcceptedCorrelationSpan(nativeSentAtMs, telemetry.takeIssuedAtMs);
  if (spanMs === null) return null;
  const takeKey = `${takeSessionId}:${sequenceId}`;
  if (sender.acceptedTakeKeySet.has(takeKey)) return null;
  sender.acceptedTakeKeySet.add(takeKey);
  sender.acceptedTakeKeys.push(takeKey);
  if (sender.acceptedTakeKeys.length > MAX_ACCEPTED_TAKE_KEYS) {
    const evicted = sender.acceptedTakeKeys.shift();
    if (typeof evicted === 'string') sender.acceptedTakeKeySet.delete(evicted);
  }
  return {
    kind: telemetry.takeKind,
    reason: telemetry.takeReason,
    spanMs,
    takeKey,
  };
}

export function createEmptySenderAudioDiagnostics(): NdiSenderAudioDiagnostics {
  return {
    audioFramesReceived: 0,
    audioFramesSent: 0,
    // Completed native sender generations. The current generation is read
    // when a diagnostics snapshot is taken.
    audioFramesDropped: 0,
    audioFramesRejected: 0,
    audioSamplesSent: 0,
    audioSilenceFramesSent: 0,
    lastSampleRate: 0,
    lastChannels: 0,
  };
}

export function cloneSenderDiagnostics(diagnostics: NdiActiveSenderDiagnostics): NdiActiveSenderDiagnostics {
  return {
    ...diagnostics,
    tally: diagnostics.tally ? { ...diagnostics.tally } : null,
    performance: cloneSenderPerformance(diagnostics.performance),
    audio: { ...diagnostics.audio },
  };
}

export function cloneSenderPerformance(performance: NdiSenderPerformanceDiagnostics): NdiSenderPerformanceDiagnostics {
  return {
    ...performance,
    frameDrops: { ...performance.frameDrops },
    pipeline: clonePipelineLatency(performance.pipeline),
  };
}

export function clonePipelineLatency(pipeline: NdiPipelineLatencyDiagnostics): NdiPipelineLatencyDiagnostics {
  return {
    frameAgeAtNativeSend: { ...pipeline.frameAgeAtNativeSend },
    signatureToNativeSend: { ...pipeline.signatureToNativeSend },
    activateToNativeSend: { ...pipeline.activateToNativeSend },
    takeToNativeSend: { ...pipeline.takeToNativeSend },
    takeReasonToNativeSend: {
      sequential: { ...pipeline.takeReasonToNativeSend.sequential },
      jump: { ...pipeline.takeReasonToNativeSend.jump },
      crossItem: { ...pipeline.takeReasonToNativeSend.crossItem },
      automation: { ...pipeline.takeReasonToNativeSend.automation },
    },
    captureToRendererSend: { ...pipeline.captureToRendererSend },
    rendererToMainIpc: { ...pipeline.rendererToMainIpc },
    mainHandler: { ...pipeline.mainHandler },
    mainToHostIpc: { ...pipeline.mainToHostIpc },
    directWorkerToHostIpc: { ...pipeline.directWorkerToHostIpc },
    hostToNative: { ...pipeline.hostToNative },
  };
}
