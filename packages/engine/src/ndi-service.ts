import { performance } from 'node:perf_hooks';
import { NDI_DEFAULT_FRAME_RATE, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_ORDER, NDI_OUTPUT_WIDTH, ndiOutputRecord, ndiVideoFrameRate, sanitizeNdiFrameTelemetry } from '@lumacast/protocol';
import type { NdiActiveSenderDiagnostics, NdiSharedTextureHandle, NdiGpuTransport, NdiGpuFrameResult, NdiDiagnostics, NdiFrameRelease, NdiFrameReleaseReason, NdiFrameTelemetry, NdiOutputConfig, NdiOutputAvailabilityDropCounts, NdiOutputConfigMap, NdiOutputName, NdiOutputState, NdiSourceStatus } from '@lumacast/protocol';
import { defaultNdiModuleLoader } from './ndi-native-module';
import type { NdiNativeModule } from './ndi-native-module';
import type { NdiSenderNameHints } from './ndi-protocol';
import { RollingAverage, RollingSampleBuffer, percentile, standardDeviation, saturatingAddInt } from './ndi-sampling';
import { createEmptySenderPerformanceDiagnostics, createEmptyPipelineLastSamples, mergeFrameDropReasons, recordPipelineSpans, planAcceptedCorrelationAggregation, createEmptySenderAudioDiagnostics, cloneSenderDiagnostics, cloneSenderPerformance } from './ndi-diagnostics';
import type { SenderState } from './ndi-diagnostics';

// Wait for two missing frames before replaying the most recent image.
const REPLAY_STALL_FRAMES = 2;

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
  senderNameHints?: NdiSenderNameHints;
  onOutputConfigsChanged: (configs: NdiOutputConfigMap) => void;
  moduleLoader?: () => NdiNativeModule;
  gpuRequired?: boolean;
}

interface BlackoutTarget {
  name: NdiOutputName;
  sender: SenderState;
  enableVersion: number;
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
  // The requested name can differ from the advertised name when it collided
  // with another live sender. Keep both for the lifetime of the sender.
  private senderRequestedNames = new WeakMap<SenderState, string>();
  private senderNameHints: NdiSenderNameHints;
  private sourceStatus: NdiSourceStatus = 'idle';
  private lastError: string | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatDeadlineMs = 0;
  // A blackout must never replay the previous live frame. Other senders can
  // continue their heartbeat while a targeted blackout is in progress.
  private blackedOutSenders = new WeakSet<SenderState>();
  private activeBlackouts = new Map<NdiOutputName, number>();
  private blackoutVersions = new WeakMap<SenderState, number>();
  private outputEnableVersions = new Map<NdiOutputName, number>();
  private deferredSenderRebuild = false;
  private cancelBlackoutWaits = new Set<() => void>();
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
    this.senderNameHints = { ...options.senderNameHints };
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

  getSenderNameHints(): NdiSenderNameHints {
    const hints: NdiSenderNameHints = {};
    for (const [name, sender] of this.senders) {
      const requestedName = this.senderRequestedNames.get(sender);
      if (requestedName !== undefined) hints[name] = { requestedName, senderName: sender.diagnostics.senderName };
    }
    return hints;
  }

  setOutputEnabled(name: NdiOutputName, enabled: boolean): NdiOutputState {
    if (this.destroyed) return this.getOutputState();
    this.outputEnableVersions.set(name, (this.outputEnableVersions.get(name) ?? 0) + 1);
    this.outputState[name] = enabled;
    if (!enabled) delete this.senderNameHints[name];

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
      } else this.startHeartbeat();
    }

    this.emitStateChange();
    this.emitDiagnosticsChange();
    return this.getOutputState();
  }

  updateOutputConfig(name: NdiOutputName, config: Partial<NdiOutputConfig>): NdiOutputConfigMap {
    const current = this.outputConfigs[name];
    const updated = { ...current, ...config };
    if (this.senderNameHints[name]?.requestedName !== updated.senderName.trim()) delete this.senderNameHints[name];
    this.outputConfigs = { ...this.outputConfigs, [name]: updated };
    this.onOutputConfigsChanged(this.outputConfigs);

    if (this.outputState[name]) {
      this.rebuildActiveSenders();
      this.startHeartbeat();
    }

    this.emitDiagnosticsChange();
    return this.getOutputConfigs();
  }

  receiveFrame(name: NdiOutputName, rgba: Uint8Array, width: number, height: number, telemetry?: NdiFrameTelemetry): void {
    const sanitizedTelemetry = sanitizeNdiFrameTelemetry(telemetry);
    const attemptId = sanitizedTelemetry?.attemptId;
    if (this.destroyed) {
      this.releaseUnavailableFrame(name, attemptId, 'senderUnavailable');
      return;
    }
    if (!this.outputState[name]) {
      this.releaseUnavailableFrame(name, attemptId, 'outputDisabled');
      return;
    }

    const sender = this.senders.get(name);
    if (!sender) {
      this.releaseUnavailableFrame(name, attemptId, 'senderUnavailable');
      return;
    }
    if (this.activeBlackouts.has(name)) {
      this.releaseUnavailableFrame(name, attemptId, 'senderUnavailable');
      return;
    }

    if (!this.isValidFramePayload(rgba, width, height)) {
      sender.diagnostics.performance.framesRejected += 1;
      sender.diagnostics.performance.frameDrops.invalidPayload += 1;
      this.lastError = `Rejected invalid NDI frame for ${name}`;
      this.releaseDroppedFrame(name, attemptId, 'invalidPayload');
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
    this.blackedOutSenders.delete(sender);
    sender.lastFrameWidth = width;
    sender.lastFrameHeight = height;
    this.markFreshFrame(sender);
    sender.hasGpuFrame = false;
    this.sourceStatus = 'live';
    this.lastError = null;
    this.startHeartbeat();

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

  private releaseUnavailableFrame(name: NdiOutputName, attemptId: string | undefined, reason: 'outputDisabled' | 'senderUnavailable'): void {
    this.availabilityDrops[name][reason] += 1;
    this.releaseDroppedFrame(name, attemptId, reason);
  }

  /** Reports a refused frame. Count the drop first, so the diagnostics emitted here include it. */
  private releaseDroppedFrame(name: NdiOutputName, attemptId: string | undefined, reason: NdiFrameReleaseReason): void {
    this.queueDiagnosticsEmit();
    this.emitFrameReleased({ name, attemptId, accepted: false, reason, releasedAtMs: Date.now() });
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
    const blackoutVersion = sender ? this.blackoutVersions.get(sender) : undefined;
    const sanitized = sanitizeNdiFrameTelemetry(telemetry);
    let reason: NdiFrameReleaseReason = 'senderUnavailable';
    let result: NdiGpuFrameResult | undefined;
    let handedOff = false;
    try {
      // A queued submission must be checked again after each in-flight job.
      // Blackout can begin and end while the submission is waiting.
      while (sender?.gpuFrameInFlight && !this.activeBlackouts.has(name)
          && this.blackoutVersions.get(sender) === blackoutVersion) {
        await sender.gpuFrameInFlight.catch(() => {});
      }
      if (!this.outputState[name]) reason = 'outputDisabled';
      else if (!this.destroyed && sender && this.senders.get(name) === sender && !this.activeBlackouts.has(name)
          && this.blackoutVersions.get(sender) === blackoutVersion && this.module?.sendSharedTextureFrame) {
        sender.diagnostics.performance.framesCaptured += 1;
        const send = this.module.sendSharedTextureFrame;
        const job = (async () => {
          handedOff = true;
          result = await send(sender.diagnostics.senderName, handle, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT, format);
          if (this.senders.get(name) !== sender || this.destroyed) return;
          sender.hasGpuFrame = true;
          sender.lastFrame = null;
          this.markFreshFrame(sender);
          if (this.blackoutVersions.get(sender) === blackoutVersion) this.blackedOutSenders.delete(sender);
          this.startHeartbeat();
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
    if (this.activeBlackouts.has(name)) return;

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
    try {
      for (const { name, sender } of plan.targets) {
        const frames = this.blackoutFramesFor(sender);
        for (let i = 0; i < plan.frameCount; i++) {
          if (this.senders.get(name) !== sender || performance.now() - plan.startedAt > plan.totalBudgetMs) break;
          if (!this.sendBlackoutFrame(sender, frames)) break;
          if (i < plan.frameCount - 1 && plan.intervalMs > 0) this.sleepSync(plan.intervalMs);
        }
      }
    } finally {
      this.finishBlackout(plan);
    }
  }

  // Same burst as `flushBlackoutAndDestroy`, but the gaps between frames are
  // timers, so the main-process event loop keeps running while receivers fade.
  // Resolves once the senders are destroyed (or the budget is spent).
  async flushBlackoutAndDestroyAsync(target?: NdiOutputName, opts?: BlackoutOptions): Promise<void> {
    const plan = this.beginBlackout(target, opts);
    if (!plan) return;
    try {
      // Native GPU sends and replays can complete after their JS call returns.
      // Drain them before the first black frame while new live input is gated.
      const pending = plan.targets.flatMap(({ sender }) => sender.gpuFrameInFlight ? [sender.gpuFrameInFlight] : []);
      if (pending.length && !await this.waitForBlackoutGpu(pending, plan)) {
        if (this.destroyed) return;
        throw new Error('NDI blackout timed out waiting for GPU sends');
      }
      for (const { name, sender } of plan.targets) {
        const frames = this.blackoutFramesFor(sender);
        for (let i = 0; i < plan.frameCount; i++) {
          if (this.destroyed || this.senders.get(name) !== sender || performance.now() - plan.startedAt > plan.totalBudgetMs) break;
          if (!this.sendBlackoutFrame(sender, frames)) break;
          if (i < plan.frameCount - 1 && plan.intervalMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, plan.intervalMs));
        }
      }
    } finally {
      this.finishBlackout(plan);
    }
  }

  private async waitForBlackoutGpu(pending: Promise<void>[], plan: { startedAt: number; totalBudgetMs: number }): Promise<boolean> {
    const remainingMs = plan.totalBudgetMs - (performance.now() - plan.startedAt);
    if (remainingMs <= 0) return false;
    let timer: ReturnType<typeof setTimeout>;
    let cancel: () => void;
    const canceledOrTimedOut = new Promise<boolean>((resolve) => {
      cancel = () => { clearTimeout(timer); resolve(false); };
      timer = setTimeout(cancel, remainingMs);
      this.cancelBlackoutWaits.add(cancel);
    });
    try {
      const drained = await Promise.race([Promise.allSettled(pending).then(() => true), canceledOrTimedOut]);
      return drained && performance.now() - plan.startedAt <= plan.totalBudgetMs;
    } finally {
      cancel!();
      this.cancelBlackoutWaits.delete(cancel!);
    }
  }

  private beginBlackout(target: NdiOutputName | undefined, opts: BlackoutOptions | undefined) {
    if (this.destroyed) return null;
    const targets: BlackoutTarget[] = [];
    for (const name of NDI_OUTPUT_ORDER) {
      if (target && target !== name) continue;
      const sender = this.senders.get(name);
      if (!sender) continue;
      targets.push({ name, sender, enableVersion: this.outputEnableVersions.get(name) ?? 0 });
      this.blackedOutSenders.add(sender);
      this.activeBlackouts.set(name, (this.activeBlackouts.get(name) ?? 0) + 1);
      this.blackoutVersions.set(sender, (this.blackoutVersions.get(sender) ?? 0) + 1);
    }
    if (targets.length === 0) return null;
    // Keep the timer for unaffected senders.
    this.startHeartbeat();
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
        sender.diagnostics.audio.audioSamplesSent += BLACKOUT_AUDIO_SAMPLES_PER_CHANNEL;
      } catch (error) {
        console.error('[NdiService] Blackout audio send failed:', error);
      }
    }
    return true;
  }

  private finishBlackout(plan: { targets: BlackoutTarget[]; destroyAfter: boolean }): void {
    let stateChanged = false;
    for (const { name, sender, enableVersion } of plan.targets) {
      const remaining = (this.activeBlackouts.get(name) ?? 1) - 1;
      if (remaining > 0) this.activeBlackouts.set(name, remaining);
      else this.activeBlackouts.delete(name);
      if (plan.destroyAfter) {
        if (this.senders.get(name) === sender) this.destroySenderForOutput(name);
        // A later explicit enable takes precedence over this blackout.
        if ((this.outputEnableVersions.get(name) ?? 0) === enableVersion && this.outputState[name]) {
          this.outputState[name] = false;
          stateChanged = true;
        }
      }
    }
    if (!this.destroyed && (plan.destroyAfter || this.deferredSenderRebuild)) {
      this.rebuildActiveSenders();
      this.startHeartbeat();
    }
    if (stateChanged) {
      this.emitStateChange();
      this.emitDiagnosticsChange();
    }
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
    for (const cancel of this.cancelBlackoutWaits) cancel();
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

  private ensureSender(name: NdiOutputName, senderName: string): void {
    if (!this.loadModuleIfNeeded()) return;
    if (this.senders.has(name)) return;
    if (this.gpuRequired && !this.module?.getSharedTextureSupport?.()) {
      this.lastError = 'Native shared-texture NDI output is unavailable';
      return;
    }

    const config = this.outputConfigs[name];
    const width = NDI_OUTPUT_WIDTH;
    const height = NDI_OUTPUT_HEIGHT;
    const frameRate = config.frameRate ?? NDI_DEFAULT_FRAME_RATE;
    const rate = ndiVideoFrameRate(frameRate);

    try {
      this.module!.initializeSender({
        senderName,
        width,
        height,
        withAlpha: config.withAlpha,
        ...rate,
      });
      this.refreshRuntimeInfo();
      console.log(`[NdiService] Sender created`, JSON.stringify({ output: name, senderName, width, height, withAlpha: config.withAlpha }));
      const sender: SenderState = {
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
        frameRate,
        frameIntervalMs: 1_000 * rate.frameRateD / rate.frameRateN,
        nextReplayAtMs: Infinity,
        lastFrame: null,
        hasGpuFrame: false,
        gpuFrameInFlight: null,
        lastFrameWidth: 0,
        lastFrameHeight: 0,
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
      };
      this.senders.set(name, sender);
      this.senderRequestedNames.set(sender, config.senderName.trim());
      delete this.senderNameHints[name];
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

    // Preserve the native counter before destroying the worker. Recreated
    // senders inherit the same lifetime statistics as their other counters.
    const dropped = this.readNativeAudioDrops(sender.diagnostics.senderName);
    const previousDrops = sender.diagnostics.audio.audioFramesDropped;
    sender.diagnostics.audio.audioFramesDropped = dropped === null || previousDrops === null
      ? null : saturatingAddInt(previousDrops, dropped);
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
    if (this.destroyed) return;
    this.deferredSenderRebuild = this.activeBlackouts.size > 0;
    const senderNames = this.resolveSenderNames();
    const previousFrames = new Map(this.senders);

    // Keep unaffected native senders alive. Their GPU caches and in-flight
    // work belong to the native sender and cannot be copied on recreation.
    for (const [name, sender] of this.senders) {
      // A blackout owns this sender until it finishes. Apply configuration
      // changes after the burst, so its destroy operation cannot be bypassed.
      if (this.activeBlackouts.has(name)) continue;
      if (senderNames.get(name) !== sender.diagnostics.senderName
          || this.outputConfigs[name].withAlpha !== sender.diagnostics.withAlpha
          || (this.outputConfigs[name].frameRate ?? NDI_DEFAULT_FRAME_RATE) !== sender.frameRate) {
        this.destroySenderForOutput(name);
      }
    }

    for (const [name, senderName] of senderNames) {
      if (this.activeBlackouts.has(name)) continue;
      const existing = this.senders.get(name);
      if (existing) {
        this.senderRequestedNames.set(existing, this.outputConfigs[name].senderName.trim());
        continue;
      }
      this.ensureSender(name, senderName);
      const restored = this.senders.get(name);
      const previous = previousFrames.get(name);
      if (restored && (this.activeBlackouts.has(name) || (previous && this.blackedOutSenders.has(previous)))) {
        this.blackedOutSenders.add(restored);
      }
      if (!restored || !previous) continue;
      restored.lastFrame = previous.lastFrame ? new Uint8Array(previous.lastFrame) : null;
      restored.lastFrameWidth = previous.lastFrameWidth;
      restored.lastFrameHeight = previous.lastFrameHeight;
      if (restored.lastFrame) restored.nextReplayAtMs = performance.now() + REPLAY_STALL_FRAMES * restored.frameIntervalMs;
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

  private resolveSenderNames(): Map<NdiOutputName, string> {
    const enabled = NDI_OUTPUT_ORDER.filter((name) => this.outputState[name]);
    // Reserve configured names so a generated suffix cannot take another
    // output's literal name.
    const reserved = new Set(enabled.map((name) => this.outputConfigs[name].senderName.trim()));
    const used = new Set<string>();
    const names = new Map<NdiOutputName, string>();
    // Keep advertised names for running senders unless their requested name
    // changed. New outputs must yield to names receivers may already use.
    for (const [name, sender] of this.senders) {
      const requested = this.outputConfigs[name].senderName.trim();
      const heldForBlackout = this.activeBlackouts.has(name);
      const unchanged = this.senderRequestedNames.get(sender) === requested
        || sender.diagnostics.senderName === requested;
      if (!heldForBlackout && (!this.outputState[name] || !unchanged)) continue;
      used.add(sender.diagnostics.senderName);
      if (this.outputState[name]) names.set(name, sender.diagnostics.senderName);
    }
    // Reserve startup hints even for outputs whose enable command has not
    // arrived yet. Replay order must not change the names receivers use.
    for (const name of NDI_OUTPUT_ORDER) {
      const hint = this.senderNameHints[name];
      if (!hint || hint.requestedName !== this.outputConfigs[name].senderName.trim()
          || !hint.senderName || used.has(hint.senderName)) continue;
      used.add(hint.senderName);
      if (this.outputState[name] && !names.has(name)) names.set(name, hint.senderName);
    }
    for (const name of enabled) {
      if (this.activeBlackouts.has(name) || names.has(name)) continue;
      const requested = this.outputConfigs[name].senderName.trim();
      let resolved = requested;
      if (used.has(resolved)) {
        const suffixed = `${requested} (${DUPLICATE_NAME_SUFFIXES[name]})`;
        resolved = suffixed;
        let counter = 2;
        while (used.has(resolved) || reserved.has(resolved)) resolved = `${suffixed} (${counter++})`;
      }
      used.add(resolved);
      names.set(name, resolved);
    }
    return names;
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

  private markFreshFrame(sender: SenderState): void {
    sender.nextReplayAtMs = performance.now() + REPLAY_STALL_FRAMES * sender.frameIntervalMs;
  }

  private canReplay(name: NdiOutputName, sender: SenderState): boolean {
    return this.outputState[name] && !this.activeBlackouts.has(name) && !this.blackedOutSenders.has(sender)
      && (Boolean(sender.hasGpuFrame && this.module?.replaySharedTextureFrame) || Boolean(sender.lastFrame))
      && Number.isFinite(sender.nextReplayAtMs);
  }

  /** One timer serves the earliest sender deadline. Fresh frames postpone only their own replay. */
  private startHeartbeat(): void {
    if (this.destroyed) return;
    let deadline = Infinity;
    for (const [name, sender] of this.senders) {
      if (this.canReplay(name, sender)) deadline = Math.min(deadline, sender.nextReplayAtMs);
    }
    if (!Number.isFinite(deadline)) { this.stopHeartbeat(); return; }
    // An earlier timer may wake once to recalculate after fresh frames arrive.
    if (this.heartbeatTimer && this.heartbeatDeadlineMs <= deadline) return;
    this.stopHeartbeat();
    this.heartbeatDeadlineMs = deadline;
    const delayMs = Math.max(1, Math.ceil(deadline - performance.now()));
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      this.heartbeatDeadlineMs = 0;
      if (this.destroyed) return;
      const now = performance.now();
      let replayedFrame = false;
      for (const [name, sender] of this.senders) {
        if (!this.canReplay(name, sender) || sender.nextReplayAtMs > now) continue;
        const interval = sender.frameIntervalMs;
        // Skip missed slots. Reanchor when the next slot is too close to
        // prevent a burst after an event-loop delay.
        let next = sender.nextReplayAtMs + (Math.floor((now - sender.nextReplayAtMs) / interval) + 1) * interval;
        if (next - now < interval * 0.75) next = now + interval;
        sender.nextReplayAtMs = next;
        if (sender.gpuFrameInFlight) continue;
        if (sender.hasGpuFrame && this.module?.replaySharedTextureFrame) {
          // The native binding may throw before returning a promise.
          const job = (async () => this.module!.replaySharedTextureFrame!(sender.diagnostics.senderName))().then((result) => {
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
      if (replayedFrame) this.queueDiagnosticsEmit();
      this.startHeartbeat();
    }, delayMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.heartbeatDeadlineMs = 0;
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
    if (!sender) return null;
    const diagnostics = cloneSenderDiagnostics(sender.diagnostics);
    // Read native counters only when taking a diagnostics snapshot, never on
    // the audio submission path.
    const dropped = this.readNativeAudioDrops(diagnostics.senderName);
    const previousDrops = diagnostics.audio.audioFramesDropped;
    diagnostics.audio.audioFramesDropped = dropped === null || previousDrops === null
      ? null : saturatingAddInt(previousDrops, dropped);
    return diagnostics;
  }

  private readNativeAudioDrops(senderName: string): number | null {
    // Older addons may not provide this metric.
    const getDropped = this.module?.getDroppedAudioFrames;
    if (!getDropped) return null;
    try {
      const count = getDropped(senderName);
      return Number.isSafeInteger(count) && count >= 0 ? count : null;
    } catch { return null; }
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
