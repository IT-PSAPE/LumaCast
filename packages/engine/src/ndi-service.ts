import { performance } from 'node:perf_hooks';
import { NDI_OUTPUT_HEIGHT, NDI_OUTPUT_ORDER, NDI_OUTPUT_WIDTH, NDI_VIDEO_FRAME_INTERVAL_MS, ndiOutputRecord, sanitizeNdiFrameTelemetry } from '@lumacast/protocol';
import type { NdiActiveSenderDiagnostics, NdiSharedTextureHandle, NdiGpuTransport, NdiGpuFrameResult, NdiDiagnostics, NdiFrameRelease, NdiFrameReleaseReason, NdiFrameTelemetry, NdiOutputConfig, NdiOutputAvailabilityDropCounts, NdiOutputConfigMap, NdiOutputName, NdiOutputState, NdiSourceStatus } from '@lumacast/protocol';
import { defaultNdiModuleLoader } from './ndi-native-module';
import type { NdiNativeModule } from './ndi-native-module';
import { RollingAverage, RollingSampleBuffer, percentile, standardDeviation, saturatingAddInt } from './ndi-sampling';
import { createEmptySenderPerformanceDiagnostics, createEmptyPipelineLastSamples, mergeFrameDropReasons, recordPipelineSpans, planAcceptedCorrelationAggregation, createEmptySenderAudioDiagnostics, cloneSenderDiagnostics, cloneSenderPerformance } from './ndi-diagnostics';
import type { SenderState } from './ndi-diagnostics';

const HEARTBEAT_INTERVAL_MS = NDI_VIDEO_FRAME_INTERVAL_MS;

const HEARTBEAT_STALL_THRESHOLD_MS = HEARTBEAT_INTERVAL_MS * 2;

const DIAGNOSTICS_EMIT_INTERVAL_MS = 250;

const BYTES_PER_PIXEL = 4;

const MAX_FRAME_BYTES = NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * BYTES_PER_PIXEL;

// Send-duration sample window — sized to fit ~2s of 30 fps so percentiles
// reflect recent behavior, not lifetime stats.
const SEND_LATENCY_SAMPLE_WINDOW = 64;

// Hard caps for audio frames, applied before handing the buffer to the
// native sender. These are loose enough for any sane Web Audio source but
// catch corrupt payloads (e.g. mis-sized buffers from a malicious renderer).
const MAX_AUDIO_CHANNELS = 32;

const MAX_AUDIO_SAMPLES_PER_CHANNEL = 192000;

 // 1 second at 192 kHz
const MAX_AUDIO_SAMPLE_RATE = 192000;

// Blackout burst defaults — receivers see a clean fade to black/silence
// before signal drop instead of a frozen last frame.
const DEFAULT_BLACKOUT_FRAME_COUNT = 15;

const DEFAULT_BLACKOUT_INTERVAL_MS = 1000 / 30;

const DEFAULT_BLACKOUT_TOTAL_BUDGET_MS = 750;

const FAST_BLACKOUT_TOTAL_BUDGET_MS = 250;

// Cell `Atomics.wait` parks on to sleep without spinning (never notified).
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

const BLACKOUT_AUDIO_SAMPLE_RATE = 48000;

const BLACKOUT_AUDIO_CHANNELS = 2;

const BLACKOUT_AUDIO_SAMPLES_PER_CHANNEL = 1024;

type StateChangeCallback = (state: NdiOutputState) => void;

type DiagnosticsChangeCallback = (diagnostics: NdiDiagnostics) => void;

type FrameReleasedCallback = (release: NdiFrameRelease) => void;

interface NdiServiceOptions {
  outputConfigs: NdiOutputConfigMap;
  onOutputConfigsChanged: (configs: NdiOutputConfigMap) => void;
  moduleLoader?: () => NdiNativeModule;
  gpuRequired?: boolean;
}

export interface BlackoutOptions {
  frameCount?: number;
  intervalMs?: number;
  totalBudgetMs?: number;
  destroy?: boolean;
}

/** Told apart when two senders are given one name: receivers list them by name. */
const DUPLICATE_NAME_SUFFIXES: Record<NdiOutputName, string> = { audience: 'Audience', stage: 'Stage', 'aux-1': 'Output 3', 'aux-2': 'Output 4' };

export class NdiService {
  private module: NdiNativeModule | null = null;
  private runtimeLoaded = false;
  private runtimePath: string | null = null;
  private asyncVideoSend = false;
  private outputState: NdiOutputState = ndiOutputRecord(() => false);
  private outputConfigs: NdiOutputConfigMap;
  private availabilityDrops: Record<NdiOutputName, NdiOutputAvailabilityDropCounts> = ndiOutputRecord(() => ({ outputDisabled: 0, senderUnavailable: 0 }));
  private onOutputConfigsChanged: (configs: NdiOutputConfigMap) => void;
  private moduleLoader: () => NdiNativeModule;
  private readonly gpuRequired: boolean;
  private senders: Map<NdiOutputName, SenderState> = new Map();
  private sourceStatus: NdiSourceStatus = 'idle';
  private lastError: string | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatDeadlineMs = 0;
  private diagnosticsTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDiagnosticsEmitAt = 0;
  private destroyed = false;
  // Reusable buffers for blackout frames — allocated once on first flush so
  // every controlled-shutdown path can fire even when allocations are
  // restricted (e.g. inside an unhandledRejection handler).
  private blackoutVideoFrame: Uint8Array | null = null;
  private blackoutAudioFrame: Float32Array | null = null;

  private stateChangeListeners: StateChangeCallback[] = [];
  private diagnosticsChangeListeners: DiagnosticsChangeCallback[] = [];
  private frameReleasedListeners: FrameReleasedCallback[] = [];

  constructor(options: NdiServiceOptions) {
    this.outputConfigs = options.outputConfigs;
    this.onOutputConfigsChanged = options.onOutputConfigsChanged;
    this.moduleLoader = options.moduleLoader ?? defaultNdiModuleLoader;
    this.gpuRequired = options.gpuRequired ?? false;
  }

  getOutputState(): NdiOutputState {
    return { ...this.outputState };
  }

  getOutputConfigs(): NdiOutputConfigMap {
    return { ...this.outputConfigs };
  }

  setOutputEnabled(name: NdiOutputName, enabled: boolean): NdiOutputState {
    this.outputState[name] = enabled;

    if (enabled) {
      this.rebuildActiveSenders();
      this.startHeartbeat();
    } else {
      // Run a blackout burst before destroying so receivers see a clean
      // visual cutoff. Synchronous so callers can rely on the sender being
      // gone when this returns (subject to the budget timeout).
      this.flushBlackoutAndDestroy(name);
      this.rebuildActiveSenders();
      if (this.allOutputsDisabled()) {
        this.stopHeartbeat();
        this.sourceStatus = 'idle';
      }
    }

    this.emitStateChange();
    this.emitDiagnosticsChange();
    return this.getOutputState();
  }

  updateOutputConfig(name: NdiOutputName, config: Partial<NdiOutputConfig>): NdiOutputConfigMap {
    const current = this.outputConfigs[name];
    const updated = { ...current, ...config };
    this.outputConfigs = { ...this.outputConfigs, [name]: updated };
    this.onOutputConfigsChanged(this.outputConfigs);

    if (this.outputState[name]) {
      this.rebuildActiveSenders();
    }

    this.emitDiagnosticsChange();
    return this.getOutputConfigs();
  }

  receiveFrame(name: NdiOutputName, rgba: Uint8Array, width: number, height: number, telemetry?: NdiFrameTelemetry): void {
    const sanitizedTelemetry = sanitizeNdiFrameTelemetry(telemetry);
    if (this.destroyed) {
      this.availabilityDrops[name].senderUnavailable += 1;
      this.queueDiagnosticsEmit();
      this.emitFrameReleased({
        name,
        attemptId: sanitizedTelemetry?.attemptId,
        accepted: false,
        reason: 'senderUnavailable',
        releasedAtMs: Date.now(),
      });
      return;
    }
    if (!this.outputState[name]) {
      this.availabilityDrops[name].outputDisabled += 1;
      this.queueDiagnosticsEmit();
      this.emitFrameReleased({
        name,
        attemptId: sanitizedTelemetry?.attemptId,
        accepted: false,
        reason: 'outputDisabled',
        releasedAtMs: Date.now(),
      });
      return;
    }

    const sender = this.senders.get(name);
    if (!sender) {
      this.availabilityDrops[name].senderUnavailable += 1;
      this.queueDiagnosticsEmit();
      this.emitFrameReleased({
        name,
        attemptId: sanitizedTelemetry?.attemptId,
        accepted: false,
        reason: 'senderUnavailable',
        releasedAtMs: Date.now(),
      });
      return;
    }

    if (!this.isValidFramePayload(rgba, width, height)) {
      sender.diagnostics.performance.framesRejected += 1;
      sender.diagnostics.performance.frameDrops.invalidPayload += 1;
      this.lastError = `Rejected invalid NDI frame for ${name}`;
      this.queueDiagnosticsEmit();
      this.emitFrameReleased({
        name,
        attemptId: sanitizedTelemetry?.attemptId,
        accepted: false,
        reason: 'invalidPayload',
        releasedAtMs: Date.now(),
      });
      return;
    }

    const performanceData = sender.diagnostics.performance;
    performanceData.framesCaptured += 1;
    performanceData.bytesReceived += rgba.byteLength;
    performanceData.lastFrameBytes = rgba.byteLength;
    if (performanceData.minFrameBytes === 0 || rgba.byteLength < performanceData.minFrameBytes) {
      performanceData.minFrameBytes = rgba.byteLength;
    }
    if (rgba.byteLength > performanceData.maxFrameBytes) {
      performanceData.maxFrameBytes = rgba.byteLength;
    }

    if (sanitizedTelemetry) {
      performanceData.skippedCaptures = saturatingAddInt(
        performanceData.skippedCaptures,
        sanitizedTelemetry.skippedCaptures,
      );
      performanceData.framesDroppedBackpressure = saturatingAddInt(
        performanceData.framesDroppedBackpressure,
        sanitizedTelemetry.framesDroppedBackpressure,
      );
      performanceData.correctiveFrameRetries = saturatingAddInt(
        performanceData.correctiveFrameRetries,
        sanitizedTelemetry.correctiveFrameRetries,
      );
      mergeFrameDropReasons(performanceData.frameDrops, sanitizedTelemetry.dropReasons);
      performanceData.avgCaptureDurationMs = sender.captureDurationRolling.push(sanitizedTelemetry.captureDurationMs);
      performanceData.avgReadbackDurationMs = sender.readbackDurationRolling.push(sanitizedTelemetry.readbackDurationMs);
    }

    sender.lastFrame = rgba;
    sender.lastFrameWidth = width;
    sender.lastFrameHeight = height;
    sender.lastFrameReceivedAt = Date.now();
    this.sourceStatus = 'live';
    this.lastError = null;

    const sendReason = this.sendFrame(name, rgba, width, height, false, sanitizedTelemetry);
    this.queueDiagnosticsEmit();
    this.emitFrameReleased({
      name,
      attemptId: sanitizedTelemetry?.attemptId,
      accepted: sendReason === 'sent',
      reason: sendReason,
      releasedAtMs: Date.now(),
    });
  }

  getGpuTransport(): NdiGpuTransport {
    this.loadModuleIfNeeded();
    try {
      const supported = !!this.module?.getSharedTextureSupport?.();
      if (!supported) this.lastError = 'Native shared-texture NDI output is unavailable';
      return { supported, receiverEndpoint: supported ? this.module?.getSharedTextureReceiver?.() ?? '' : '', pid: process.pid };
    } catch (error) {
      this.reportGpuSourceError(error instanceof Error ? error.message : String(error));
      return { supported: false, receiverEndpoint: '', pid: process.pid };
    }
  }

  reportGpuSourceError(message: string): void {
    this.lastError = message.slice(0, 1024);
    this.queueDiagnosticsEmit();
  }

  async receiveSharedTextureFrame(name: NdiOutputName, handle: NdiSharedTextureHandle, format: string, telemetry: NdiFrameTelemetry): Promise<void> {
    const sender = this.senders.get(name);
    const sanitized = sanitizeNdiFrameTelemetry(telemetry);
    let reason: NdiFrameReleaseReason = 'senderUnavailable';
    let result: NdiGpuFrameResult | undefined;
    let handedOff = false;
    try {
      if (sender?.gpuFrameInFlight) await sender.gpuFrameInFlight;
      if (!this.outputState[name]) reason = 'outputDisabled';
      else if (!this.destroyed && sender && this.senders.get(name) === sender && this.module?.sendSharedTextureFrame) {
        sender.lastFrameReceivedAt = Date.now();
        sender.diagnostics.performance.framesCaptured += 1;
        const send = this.module.sendSharedTextureFrame;
        const job = (async () => {
          handedOff = true;
          result = await send(sender.diagnostics.senderName, handle, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT, format);
          if (this.senders.get(name) !== sender || this.destroyed) return;
          sender.hasGpuFrame = true;
          sender.lastFrame = null;
          this.recordGpuSend(sender, result, false, sanitized);
          reason = 'sent';
          this.sourceStatus = 'live';
          this.lastError = null;
        })();
        sender.gpuFrameInFlight = job;
        try { await job; } finally { if (sender.gpuFrameInFlight === job) sender.gpuFrameInFlight = null; }
      }
    } catch (error) {
      reason = 'nativeSendFailed';
      this.lastError = error instanceof Error ? error.message : String(error);
      if (sender) sender.diagnostics.performance.frameDrops.nativeSendFailed += 1;
    } finally {
      // Native send owns the exported handle on every path once invoked.
      if (!handedOff) this.module?.discardSharedTexture?.(handle);
      if (reason === 'outputDisabled') this.availabilityDrops[name].outputDisabled += 1;
      if (reason === 'senderUnavailable') this.availabilityDrops[name].senderUnavailable += 1;
      this.emitFrameReleased({ name, attemptId: sanitized?.attemptId, accepted: (reason as NdiFrameReleaseReason) === 'sent', reason, releasedAtMs: Date.now(), ...(result ? { gpuFrameResult: result } : {}) });
      this.queueDiagnosticsEmit();
    }
  }

  private recordGpuSend(sender: SenderState, result: NdiGpuFrameResult, replayed: boolean, telemetry?: NdiFrameTelemetry): void {
    const data = sender.diagnostics.performance;
    const now = performance.now();
    data.framesSent += 1;
    if (replayed) data.framesReplayed += 1;
    data.lastFrameBytes = result.frameBytes;
    data.minFrameBytes = data.minFrameBytes === 0 ? result.frameBytes : Math.min(data.minFrameBytes, result.frameBytes);
    data.maxFrameBytes = Math.max(data.maxFrameBytes, result.frameBytes);
    data.avgSendDurationMs = sender.sendDurationRolling.push(result.sendDurationMs);
    if (!replayed) data.avgReadbackDurationMs = sender.readbackDurationRolling.push(result.conversionDurationMs);
    sender.sendDurationSamples.push(result.sendDurationMs);
    if (sender.lastSendAt > 0) sender.sendIntervalSamples.push(now - sender.lastSendAt);
    sender.lastSendAt = now;
    const sorted = sender.sendDurationSamples.snapshot().sort((a,b) => a-b);
    data.p50SendDurationMs = percentile(sorted,50);
    data.p95SendDurationMs = percentile(sorted,95);
    data.p99SendDurationMs = percentile(sorted,99);
    data.sendIntervalJitterMs = standardDeviation(sender.sendIntervalSamples.snapshot());
    if (telemetry && !replayed) {
      data.framesDroppedBackpressure = saturatingAddInt(data.framesDroppedBackpressure, telemetry.framesDroppedBackpressure);
      mergeFrameDropReasons(data.frameDrops, telemetry.dropReasons);
      const stamp = Date.now();
      recordPipelineSpans(sender, telemetry, stamp, planAcceptedCorrelationAggregation(sender, telemetry, stamp));
    }
    sender.diagnostics.connectionCount = this.module?.getSenderConnections?.(sender.diagnostics.senderName,0) ?? null;
    sender.diagnostics.tally = this.module?.getSenderTally?.(sender.diagnostics.senderName,0) ?? null;
  }

  receiveAudioFrame(
    name: NdiOutputName,
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ): void {
    if (this.destroyed) return;
    if (!this.outputState[name]) return;

    const sender = this.senders.get(name);
    if (!sender) return;

    if (!this.isValidAudioPayload(samples, sampleRate, channels, samplesPerChannel)) {
      sender.diagnostics.audio.audioFramesRejected += 1;
      this.lastError = `Rejected invalid NDI audio frame for ${name}`;
      this.queueDiagnosticsEmit();
      return;
    }

    sender.diagnostics.audio.audioFramesReceived += 1;
    sender.diagnostics.audio.lastSampleRate = sampleRate;
    sender.diagnostics.audio.lastChannels = channels;

    if (!this.module) return;
    const sendAudio = this.module.sendAudioFrame;
    if (!sendAudio) {
      // Native runtime doesn't support audio (older NDI lib). Drop silently —
      // diagnostics will show frames received but not sent.
      this.queueDiagnosticsEmit();
      return;
    }

    try {
      sendAudio(sender.diagnostics.senderName, samples, sampleRate, channels, samplesPerChannel);
      sender.diagnostics.audio.audioFramesSent += 1;
      sender.diagnostics.audio.audioSamplesSent += samplesPerChannel;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[NdiService] Audio frame send failed:', message);
      this.lastError = message;
    }

    this.queueDiagnosticsEmit();
  }

  setSourceStatus(status: NdiSourceStatus): void {
    if (this.sourceStatus === status) return;
    this.sourceStatus = status;
    this.emitDiagnosticsChange();
  }

  getDiagnostics(): NdiDiagnostics {
    const senderDiagnostics: Record<NdiOutputName, NdiActiveSenderDiagnostics | null> = ndiOutputRecord((name) => this.cloneSenderDiagnosticsForOutput(name));
    const primaryOutput = NDI_OUTPUT_ORDER.find((name) => senderDiagnostics[name])
      ?? NDI_OUTPUT_ORDER.find((name) => this.outputState[name])
      ?? 'stage';
    return {
      outputState: this.getOutputState(),
      outputConfig: { ...this.outputConfigs[primaryOutput] },
      outputConfigs: this.getOutputConfigs(),
      runtimeLoaded: this.runtimeLoaded,
      runtimePath: this.runtimePath,
      activeSender: senderDiagnostics[primaryOutput],
      senders: senderDiagnostics,
      availabilityDrops: ndiOutputRecord((name) => ({ ...this.availabilityDrops[name] })),
      sourceStatus: this.sourceStatus,
      lastError: this.lastError,
    };
  }

  onOutputStateChanged(callback: StateChangeCallback): () => void {
    this.stateChangeListeners.push(callback);
    return () => {
      this.stateChangeListeners = this.stateChangeListeners.filter((listener) => listener !== callback);
    };
  }

  onDiagnosticsChanged(callback: DiagnosticsChangeCallback): () => void {
    this.diagnosticsChangeListeners.push(callback);
    return () => {
      this.diagnosticsChangeListeners = this.diagnosticsChangeListeners.filter((listener) => listener !== callback);
    };
  }

  onFrameReleased(callback: FrameReleasedCallback): () => void {
    this.frameReleasedListeners.push(callback);
    return () => {
      this.frameReleasedListeners = this.frameReleasedListeners.filter((listener) => listener !== callback);
    };
  }

  // Sends a brief black-video + silent-audio burst to one or all senders so
  // receivers get a clean visual cutoff before signal loss, then destroys
  // the sender(s). Bounded by `totalBudgetMs` so a stuck native call cannot
  // hang process exit. Safe to call multiple times. Synchronous on purpose:
  // shutdown paths cannot rely on timers firing, so the gaps between frames
  // are slept through `sleepSync` (no CPU spin). Callers that can await use
  // `flushBlackoutAndDestroyAsync`, which yields to the event loop instead.
  flushBlackoutAndDestroy(target?: NdiOutputName, opts?: BlackoutOptions): void {
    const plan = this.beginBlackout(target, opts);
    if (!plan) return;
    for (const name of plan.targets) {
      const sender = this.senders.get(name);
      if (!sender) continue;
      const frames = this.blackoutFramesFor(sender);
      for (let i = 0; i < plan.frameCount; i++) {
        if (performance.now() - plan.startedAt > plan.totalBudgetMs) break;
        if (!this.sendBlackoutFrame(sender, frames)) break;
        if (i < plan.frameCount - 1 && plan.intervalMs > 0) this.sleepSync(plan.intervalMs);
      }
    }
    this.finishBlackout(plan);
  }

  // Same burst as `flushBlackoutAndDestroy`, but the gaps between frames are
  // timers, so the main-process event loop keeps running while receivers fade.
  // Resolves once the senders are destroyed (or the budget is spent).
  async flushBlackoutAndDestroyAsync(target?: NdiOutputName, opts?: BlackoutOptions): Promise<void> {
    const plan = this.beginBlackout(target, opts);
    if (!plan) return;
    for (const name of plan.targets) {
      const sender = this.senders.get(name);
      if (!sender) continue;
      const frames = this.blackoutFramesFor(sender);
      for (let i = 0; i < plan.frameCount; i++) {
        if (performance.now() - plan.startedAt > plan.totalBudgetMs) break;
        if (this.destroyed) return;
        if (!this.sendBlackoutFrame(sender, frames)) break;
        if (i < plan.frameCount - 1 && plan.intervalMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, plan.intervalMs));
      }
    }
    if (this.destroyed) return;
    this.finishBlackout(plan);
  }

  private beginBlackout(target: NdiOutputName | undefined, opts: BlackoutOptions | undefined) {
    if (this.destroyed) return null;
    const targets = target ? [target] : NDI_OUTPUT_ORDER.filter((name) => this.senders.has(name));
    if (targets.length === 0) return null;
    // Stop heartbeat first — otherwise the timer would resurrect the
    // pre-blackout frame on the next tick.
    this.stopHeartbeat();
    return {
      targets,
      frameCount: opts?.frameCount ?? DEFAULT_BLACKOUT_FRAME_COUNT,
      intervalMs: opts?.intervalMs ?? DEFAULT_BLACKOUT_INTERVAL_MS,
      totalBudgetMs: opts?.totalBudgetMs ?? DEFAULT_BLACKOUT_TOTAL_BUDGET_MS,
      destroyAfter: opts?.destroy ?? true,
      startedAt: performance.now(),
    };
  }

  private blackoutFramesFor(sender: SenderState) {
    return { video: this.getOrCreateBlackoutVideoFrame(!sender.diagnostics.withAlpha), audio: this.getOrCreateBlackoutAudioFrame() };
  }

  // Returns false when the native binding is gone and the burst for this sender must stop.
  private sendBlackoutFrame(sender: SenderState, frames: { video: Uint8Array; audio: Float32Array }): boolean {
    try {
      this.module?.sendRgbaFrame(sender.diagnostics.senderName, frames.video, sender.diagnostics.width, sender.diagnostics.height);
      sender.diagnostics.performance.blackoutFramesSent += 1;
      sender.diagnostics.performance.framesSent += 1;
    } catch (error) {
      console.error('[NdiService] Blackout video send failed:', error);
      return false;
    }
    const sendAudio = this.module?.sendAudioFrame;
    if (sendAudio) {
      try {
        sendAudio(
          sender.diagnostics.senderName,
          frames.audio,
          BLACKOUT_AUDIO_SAMPLE_RATE,
          BLACKOUT_AUDIO_CHANNELS,
          BLACKOUT_AUDIO_SAMPLES_PER_CHANNEL,
        );
        sender.diagnostics.audio.audioSilenceFramesSent += 1;
        sender.diagnostics.audio.audioFramesSent += 1;
      } catch (error) {
        console.error('[NdiService] Blackout audio send failed:', error);
      }
    }
    return true;
  }

  private finishBlackout(plan: { targets: NdiOutputName[]; destroyAfter: boolean }): void {
    if (!plan.destroyAfter) return;
    for (const name of plan.targets) this.destroySenderForOutput(name);
  }

  destroy(): void {
    if (this.destroyed) return;
    // Last-chance blackout for any sender we still have open — this handles
    // the case where teardown was reached without an explicit
    // flushBlackoutAndDestroy call (legacy callers, signal handlers).
    if (this.senders.size > 0) {
      try {
        this.flushBlackoutAndDestroy(undefined, { destroy: false });
      } catch (error) {
        console.error('[NdiService] Final blackout failed:', error);
      }
    }

    this.destroyed = true;
    this.stopHeartbeat();
    this.stopDiagnosticsTimer();

    try {
      this.module?.destroySender();
    } catch (error) {
      console.error('[NdiService] Error during destroy:', error);
    }

    this.senders.clear();
    this.module = null;
  }

  private allOutputsDisabled(): boolean {
    for (const name of NDI_OUTPUT_ORDER) {
      if (this.outputState[name]) return false;
    }
    return true;
  }

  private loadModuleIfNeeded(): boolean {
    if (this.module) return true;

    try {
      this.module = this.moduleLoader();
      this.refreshRuntimeInfo();
      this.lastError = null;
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[NdiService] Failed to load native module:', message);
      this.lastError = message;
      this.runtimeLoaded = false;
      this.asyncVideoSend = false;
      return false;
    }
  }

  private refreshRuntimeInfo(): void {
    const info = this.module?.getRuntimeInfo?.();
    this.runtimeLoaded = info?.loaded ?? Boolean(this.module);
    this.runtimePath = info?.path ?? null;
    this.asyncVideoSend = info?.asyncVideoSend ?? false;
  }

  private ensureSender(name: NdiOutputName): void {
    if (!this.loadModuleIfNeeded()) return;
    if (this.senders.has(name)) return;
    if (this.gpuRequired && !this.module?.getSharedTextureSupport?.()) {
      this.lastError = 'Native shared-texture NDI output is unavailable';
      return;
    }

    const config = this.outputConfigs[name];
    const senderName = this.resolveSenderName(name);
    const width = NDI_OUTPUT_WIDTH;
    const height = NDI_OUTPUT_HEIGHT;

    try {
      this.module!.initializeSender({
        senderName,
        width,
        height,
        withAlpha: config.withAlpha,
      });
      this.refreshRuntimeInfo();
      console.log(`[NdiService] Sender created`, JSON.stringify({ output: name, senderName, width, height, withAlpha: config.withAlpha }));
      this.senders.set(name, {
        diagnostics: {
          senderName,
          width,
          height,
          withAlpha: config.withAlpha,
          asyncVideoSend: this.asyncVideoSend,
          connectionCount: null,
          tally: null,
          startedAtMs: Date.now(),
          performance: createEmptySenderPerformanceDiagnostics(),
          audio: createEmptySenderAudioDiagnostics(),
        },
        outputName: name,
        lastFrame: null,
        hasGpuFrame: false,
        gpuFrameInFlight: null,
        lastFrameWidth: 0,
        lastFrameHeight: 0,
        lastFrameReceivedAt: 0,
        lastSendAt: 0,
        captureDurationRolling: new RollingAverage(),
        readbackDurationRolling: new RollingAverage(),
        sendDurationRolling: new RollingAverage(),
        sendDurationSamples: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
        sendIntervalSamples: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
        pipelineSamples: {
          frameAgeAtNativeSend: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          signatureToNativeSend: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          activateToNativeSend: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          takeToNativeSend: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          takeReasonToNativeSend: {
            sequential: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
            jump: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
            crossItem: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
            automation: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          },
          captureToRendererSend: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          rendererToMainIpc: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          mainHandler: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          mainToHostIpc: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          directWorkerToHostIpc: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
          hostToNative: new RollingSampleBuffer(SEND_LATENCY_SAMPLE_WINDOW),
        },
        pipelineLastSamples: createEmptyPipelineLastSamples(),
        acceptedTakeKeys: [],
        acceptedTakeKeySet: new Set(),
      });
      this.lastError = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[NdiService] Failed to initialize sender:', message);
      this.lastError = message;
    }
  }

  private destroySenderForOutput(name: NdiOutputName): void {
    if (!this.module) return;
    const sender = this.senders.get(name);
    if (!sender) return;

    try {
      this.module.destroySender(sender.diagnostics.senderName);
    } catch (error) {
      console.error('[NdiService] Error destroying sender:', error);
    }

    console.log(`[NdiService] Sender destroyed`, JSON.stringify({
      output: name,
      senderName: sender.diagnostics.senderName,
      uptimeMs: Date.now() - sender.diagnostics.startedAtMs,
      framesSent: sender.diagnostics.performance.framesSent,
      blackoutFramesSent: sender.diagnostics.performance.blackoutFramesSent,
    }));
    this.senders.delete(name);
  }

  private rebuildActiveSenders(): void {
    const enabledOutputs = NDI_OUTPUT_ORDER.filter((name) => this.outputState[name]);
    const previousFrames = new Map(this.senders);

    for (const name of [...this.senders.keys()]) {
      this.destroySenderForOutput(name);
    }

    for (const name of enabledOutputs) {
      this.ensureSender(name);
      const restored = this.senders.get(name);
      const previous = previousFrames.get(name);
      if (!restored || !previous) continue;
      restored.lastFrame = previous.lastFrame ? new Uint8Array(previous.lastFrame) : null;
      restored.lastFrameWidth = previous.lastFrameWidth;
      restored.lastFrameHeight = previous.lastFrameHeight;
      restored.lastFrameReceivedAt = previous.lastFrameReceivedAt;
      restored.diagnostics.performance = cloneSenderPerformance(previous.diagnostics.performance);
      restored.diagnostics.audio = { ...previous.diagnostics.audio };
      restored.diagnostics.startedAtMs = previous.diagnostics.startedAtMs;
      restored.acceptedTakeKeys = previous.acceptedTakeKeys.slice();
      restored.acceptedTakeKeySet = new Set(previous.acceptedTakeKeySet);
      if (previous.lastFrame) {
        restored.diagnostics.performance.cacheCopyBytes += previous.lastFrame.byteLength;
      }
    }
  }

  private resolveSenderName(name: NdiOutputName): string {
    const requestedName = this.outputConfigs[name].senderName.trim();
    let duplicateCount = 0;
    for (const outputName of NDI_OUTPUT_ORDER) {
      if (!this.outputState[outputName]) continue;
      const candidate = this.outputConfigs[outputName].senderName.trim();
      if (candidate !== requestedName) continue;
      duplicateCount += 1;
      if (outputName === name) {
        break;
      }
    }

    if (duplicateCount <= 1) {
      return requestedName;
    }

    return `${requestedName} (${DUPLICATE_NAME_SUFFIXES[name]})`;
  }

  private isValidAudioPayload(
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ): boolean {
    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > MAX_AUDIO_SAMPLE_RATE) return false;
    if (!Number.isInteger(channels) || channels <= 0 || channels > MAX_AUDIO_CHANNELS) return false;
    if (!Number.isInteger(samplesPerChannel) || samplesPerChannel <= 0 || samplesPerChannel > MAX_AUDIO_SAMPLES_PER_CHANNEL) return false;
    return samples.length >= channels * samplesPerChannel;
  }

  private isValidFramePayload(rgba: Uint8Array, width: number, height: number): boolean {
    if (!Number.isInteger(width) || !Number.isInteger(height)) {
      return false;
    }
    if (width !== NDI_OUTPUT_WIDTH || height !== NDI_OUTPUT_HEIGHT) {
      return false;
    }

    const expectedLength = width * height * BYTES_PER_PIXEL;
    if (expectedLength <= 0 || expectedLength > MAX_FRAME_BYTES) {
      return false;
    }

    return rgba.byteLength === expectedLength;
  }

  private sendFrame(
    name: NdiOutputName,
    rgba: Uint8Array,
    width: number,
    height: number,
    replayed: boolean,
    telemetry?: NdiFrameTelemetry,
  ): NdiFrameReleaseReason {
    if (!this.module) {
      this.availabilityDrops[name].senderUnavailable += 1;
      return 'senderUnavailable';
    }
    const sender = this.senders.get(name);
    if (!sender) {
      this.availabilityDrops[name].senderUnavailable += 1;
      return 'senderUnavailable';
    }

    try {
      const connectionCount = this.module.getSenderConnections?.(sender.diagnostics.senderName, 0) ?? null;
      sender.diagnostics.connectionCount = typeof connectionCount === 'number' && connectionCount >= 0 ? connectionCount : null;
      const tally = this.module.getSenderTally?.(sender.diagnostics.senderName, 0) ?? null;
      sender.diagnostics.tally = tally && typeof tally === 'object' && 'onProgram' in tally && 'onPreview' in tally
        ? { onProgram: !!tally.onProgram, onPreview: !!tally.onPreview }
        : null;
      const startedAt = performance.now();
      this.module.sendRgbaFrame(sender.diagnostics.senderName, rgba, width, height);
      const duration = performance.now() - startedAt;
      const nativeSentAtMs = Date.now();
      sender.diagnostics.performance.avgSendDurationMs = sender.sendDurationRolling.push(duration);
      sender.sendDurationSamples.push(duration);
      if (sender.lastSendAt > 0) {
        sender.sendIntervalSamples.push(startedAt - sender.lastSendAt);
      }
      sender.lastSendAt = startedAt;

      const sortedDurations = sender.sendDurationSamples.snapshot().sort((a, b) => a - b);
      sender.diagnostics.performance.p50SendDurationMs = percentile(sortedDurations, 50);
      sender.diagnostics.performance.p95SendDurationMs = percentile(sortedDurations, 95);
      sender.diagnostics.performance.p99SendDurationMs = percentile(sortedDurations, 99);
      sender.diagnostics.performance.sendIntervalJitterMs = standardDeviation(
        sender.sendIntervalSamples.snapshot(),
      );

      sender.diagnostics.performance.framesSent += 1;
      if (replayed) {
        sender.diagnostics.performance.framesReplayed += 1;
      }

      if (telemetry && !replayed) {
        const acceptedCorrelation = planAcceptedCorrelationAggregation(sender, telemetry, nativeSentAtMs);
        recordPipelineSpans(
          sender,
          telemetry,
          nativeSentAtMs,
          acceptedCorrelation,
        );
      }
      return 'sent';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[NdiService] Frame send failed:', message);
      this.lastError = message;
      sender.diagnostics.performance.frameDrops.nativeSendFailed += 1;
      return 'nativeSendFailed';
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatDeadlineMs = performance.now() + HEARTBEAT_INTERVAL_MS;
    const scheduleNextHeartbeat = () => {
      const delayMs = Math.max(0, this.heartbeatDeadlineMs - performance.now());
      this.heartbeatTimer = setTimeout(() => {
        this.heartbeatTimer = null;
        this.heartbeatDeadlineMs += HEARTBEAT_INTERVAL_MS;
        const currentPerfMs = performance.now();
        while (this.heartbeatDeadlineMs <= currentPerfMs) {
          this.heartbeatDeadlineMs += HEARTBEAT_INTERVAL_MS;
        }
        if (this.destroyed) return;
        const now = Date.now();
        let replayedFrame = false;

        for (const [name, sender] of this.senders) {
          if (!this.outputState[name]) continue;
          if (now - sender.lastFrameReceivedAt <= HEARTBEAT_STALL_THRESHOLD_MS) continue;
          if (sender.hasGpuFrame && !sender.gpuFrameInFlight && this.module?.replaySharedTextureFrame) {
            const job = this.module.replaySharedTextureFrame(sender.diagnostics.senderName).then((result) => {
              if (this.senders.get(name) === sender && !this.destroyed) {
                this.recordGpuSend(sender, result, true);
                this.queueDiagnosticsEmit();
              }
            }).catch((error) => {
              if (this.senders.get(name) === sender) {
                this.lastError = error instanceof Error ? error.message : String(error);
                sender.diagnostics.performance.frameDrops.nativeSendFailed += 1;
                this.queueDiagnosticsEmit();
              }
            }).finally(() => { if (sender.gpuFrameInFlight === job) sender.gpuFrameInFlight = null; });
            sender.gpuFrameInFlight = job;
          } else if (sender.lastFrame) {
            this.sendFrame(name, sender.lastFrame, sender.lastFrameWidth, sender.lastFrameHeight, true);
            replayedFrame = true;
          }
        }

        if (replayedFrame) {
          this.queueDiagnosticsEmit();
        }
        scheduleNextHeartbeat();
      }, delayMs);
    };
    scheduleNextHeartbeat();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private stopDiagnosticsTimer(): void {
    if (this.diagnosticsTimer) {
      clearTimeout(this.diagnosticsTimer);
      this.diagnosticsTimer = null;
    }
  }

  private emitStateChange(): void {
    const state = this.getOutputState();
    for (const listener of this.stateChangeListeners) {
      listener(state);
    }
  }

  private emitDiagnosticsChange(): void {
    this.lastDiagnosticsEmitAt = Date.now();
    this.stopDiagnosticsTimer();
    const diagnostics = this.getDiagnostics();
    for (const listener of this.diagnosticsChangeListeners) {
      listener(diagnostics);
    }
  }

  private emitFrameReleased(release: NdiFrameRelease): void {
    for (const listener of this.frameReleasedListeners) {
      listener(release);
    }
  }

  private queueDiagnosticsEmit(): void {
    const now = Date.now();
    const elapsed = now - this.lastDiagnosticsEmitAt;
    if (elapsed >= DIAGNOSTICS_EMIT_INTERVAL_MS) {
      this.emitDiagnosticsChange();
      return;
    }
    if (this.diagnosticsTimer) return;
    this.diagnosticsTimer = setTimeout(() => {
      this.diagnosticsTimer = null;
      this.emitDiagnosticsChange();
    }, DIAGNOSTICS_EMIT_INTERVAL_MS - elapsed);
  }

  private cloneSenderDiagnosticsForOutput(name: NdiOutputName): NdiActiveSenderDiagnostics | null {
    const sender = this.senders.get(name);
    return sender ? cloneSenderDiagnostics(sender.diagnostics) : null;
  }

  private getOrCreateBlackoutVideoFrame(opaque: boolean): Uint8Array {
    if (!this.blackoutVideoFrame || this.blackoutVideoFrame.length !== MAX_FRAME_BYTES) {
      this.blackoutVideoFrame = new Uint8Array(MAX_FRAME_BYTES);
    }
    // Black with appropriate alpha. For non-alpha senders we fill the alpha
    // byte so receivers showing alpha treat the frame as fully opaque.
    if (opaque) {
      const buf = this.blackoutVideoFrame;
      for (let i = 3; i < buf.length; i += 4) buf[i] = 255;
    } else {
      this.blackoutVideoFrame.fill(0);
    }
    return this.blackoutVideoFrame;
  }

  private getOrCreateBlackoutAudioFrame(): Float32Array {
    const required = BLACKOUT_AUDIO_CHANNELS * BLACKOUT_AUDIO_SAMPLES_PER_CHANNEL;
    if (!this.blackoutAudioFrame || this.blackoutAudioFrame.length !== required) {
      this.blackoutAudioFrame = new Float32Array(required);
    }
    return this.blackoutAudioFrame;
  }

  // Synchronous sleep for the shutdown path, where timers are not guaranteed
  // to fire (process.exit follows). `Atomics.wait` parks the thread without
  // spinning a core; the blackout budget caps total time. Falls back to a
  // timed spin only where the runtime forbids blocking waits.
  private sleepSync(ms: number): void {
    try {
      Atomics.wait(SLEEP_CELL, 0, 0, ms);
    } catch {
      const target = performance.now() + ms;
      while (performance.now() < target) {
        // Fallback spin: only reached where Atomics.wait is disallowed.
      }
    }
  }
}

export const NDI_FAST_BLACKOUT_BUDGET_MS = FAST_BLACKOUT_TOTAL_BUDGET_MS;
