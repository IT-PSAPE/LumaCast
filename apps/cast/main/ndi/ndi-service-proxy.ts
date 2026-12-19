import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron';
import { ndiOutputRecord } from '@lumacast/protocol';
import type {
  NdiDiagnostics,
  NdiGpuTransport,
  NdiGpuFrameResult,
  NdiSharedTextureHandle,
  NdiFrameRelease,
  NdiFrameTelemetry,
  NdiOutputConfig,
  NdiOutputConfigMap,
  NdiOutputName,
  NdiOutputState,
} from '@lumacast/protocol';
import type {
  BlackoutFlushOptions,
  NdiHostCommand,
  NdiHostEvent,
  NdiSenderNameHints,
  NdiServiceLike,
} from '@lumacast/engine';

type StateChangeCallback = (state: NdiOutputState) => void;
type DiagnosticsChangeCallback = (diagnostics: NdiDiagnostics) => void;
type FrameReleasedCallback = (release: NdiFrameRelease) => void;
const TEARDOWN_ACK_TIMEOUT_MS = 1_000;
const HOST_RESTART_DELAY_MS = 500;
const HOST_RESTART_WINDOW_MS = 60_000;
const HOST_MAX_EXITS_IN_WINDOW = 3;

export interface NdiServiceProxyOptions {
  outputConfigs: NdiOutputConfigMap;
  onOutputConfigsChanged: (configs: NdiOutputConfigMap) => void;
  hostModulePath: string;
}

export class NdiServiceProxy implements NdiServiceLike {
  private host!: UtilityProcess;
  private readonly hostModulePath: string;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private hostExitTimes: number[] = [];
  private hostRestartsExhausted = false;
  private hostGeneration = 0;
  // Latest admitted intent, retained while the host is unavailable.
  private desiredOutputState: NdiOutputState = ndiOutputRecord(() => false);
  private outputIntentVersions = ndiOutputRecord(() => 0);
  private senderNameHints: NdiSenderNameHints = {};
  private destroyed = false;
  private teardownStarted = false;
  private hostKilled = false;
  private teardownTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedOutputState: NdiOutputState = ndiOutputRecord(() => false);
  private cachedOutputConfigs: NdiOutputConfigMap;
  private cachedDiagnostics: NdiDiagnostics;
  private readonly onOutputConfigsChanged: (configs: NdiOutputConfigMap) => void;
  private stateChangeListeners: StateChangeCallback[] = [];
  private diagnosticsChangeListeners: DiagnosticsChangeCallback[] = [];
  private gpuTransport: NdiGpuTransport | null = null;
  private hostExited = false;
  private gpuPending = new Map<string, { resolve: (result: NdiGpuFrameResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private frameReleasedListeners: FrameReleasedCallback[] = [];

  constructor(options: NdiServiceProxyOptions) {
    this.cachedOutputConfigs = options.outputConfigs;
    this.onOutputConfigsChanged = options.onOutputConfigsChanged;
    this.cachedDiagnostics = createInitialDiagnostics(options.outputConfigs);
    this.hostModulePath = options.hostModulePath;
    this.startHost();
  }

  private startHost(): void {
    console.log(`[NdiServiceProxy] Forking host at ${this.hostModulePath}`);
    let host: UtilityProcess;
    try {
      host = utilityProcess.fork(this.hostModulePath, [], {
        serviceName: 'ndi-host',
        stdio: 'pipe',
      });
    } catch (error) {
      console.error(`[NdiServiceProxy] Failed to fork host at ${this.hostModulePath}:`, error);
      throw error;
    }
    this.host = host;
    this.hostExited = false;
    host.stdout?.on('data', (chunk: Buffer) => {
      // Route through console so the file logger captures host stdout.
      console.log(`[ndi-host] ${stripTrailingNewline(chunk.toString())}`);
    });
    host.stderr?.on('data', (chunk: Buffer) => {
      console.error(`[ndi-host] ${stripTrailingNewline(chunk.toString())}`);
    });
    host.on('exit', (code) => this.handleHostExit(host, code));
    host.on('message', (event: NdiHostEvent) => {
      if (host === this.host && !this.hostExited) this.handleHostEvent(event);
    });
    const senderNameHints: NdiSenderNameHints = {};
    for (const name of Object.keys(this.desiredOutputState) as NdiOutputName[]) {
      const hint = this.senderNameHints[name];
      if (this.desiredOutputState[name] && hint && hint.requestedName === this.cachedOutputConfigs[name]?.senderName?.trim()) {
        senderNameHints[name] = hint;
      }
    }
    this.send({ type: 'init', outputConfigs: this.cachedOutputConfigs, senderNameHints });
    for (const name of Object.keys(this.desiredOutputState) as NdiOutputName[]) {
      if (this.desiredOutputState[name]) this.send({ type: 'setOutputEnabled', name, enabled: true });
    }
  }

  private handleHostExit(host: UtilityProcess, code: number | null): void {
    if (host !== this.host) return; // stale exit from a replaced host
    this.hostExited = true;
    this.gpuTransport = null;
    for (const pending of this.gpuPending.values()) { clearTimeout(pending.timer); pending.reject(new Error('NDI host exited before texture completion')); }
    this.gpuPending.clear();
    if (this.destroyed || this.teardownStarted) return;
    // Direct audio ports can silently accept messages after the host has died.
    // Publish the invalidation immediately so capture returns to IPC and reconnects.
    this.hostGeneration += 1;
    this.cachedDiagnostics = {
      ...this.cachedDiagnostics,
      hostGeneration: this.hostGeneration,
      hostRestarting: true,
      runtimeLoaded: false,
      runtimePath: null,
      activeSender: null,
      senders: ndiOutputRecord(() => null),
      sourceStatus: 'idle',
      lastError: null,
    };
    console.error(`[NdiServiceProxy] Host process exited unexpectedly with code ${code}`);
    const now = Date.now();
    this.hostExitTimes = [...this.hostExitTimes.filter((at) => now - at < HOST_RESTART_WINDOW_MS), now];
    if (this.hostExitTimes.length >= HOST_MAX_EXITS_IN_WINDOW) {
      this.giveUpRestarting();
      return;
    }
    for (const listener of this.diagnosticsChangeListeners) listener(this.cachedDiagnostics);
    this.restartTimer = setTimeout(() => this.restartHost(), HOST_RESTART_DELAY_MS);
  }

  private restartHost(): void {
    this.restartTimer = null;
    if (this.destroyed || this.teardownStarted) return;
    try {
      this.startHost();
    } catch {
      // startHost already logged; count the failed fork like a quick exit.
      this.handleHostExit(this.host, null);
    }
  }

  private giveUpRestarting(): void {
    const message = `NDI host exited ${this.hostExitTimes.length} times within ${HOST_RESTART_WINDOW_MS / 1000}s; not restarting`;
    console.error(`[NdiServiceProxy] ${message}`);
    this.hostRestartsExhausted = true;
    for (const name of Object.keys(this.outputIntentVersions) as NdiOutputName[]) this.outputIntentVersions[name] += 1;
    this.desiredOutputState = ndiOutputRecord(() => false);
    this.cachedOutputState = ndiOutputRecord(() => false);
    this.cachedDiagnostics = {
      ...this.cachedDiagnostics,
      outputState: this.getOutputState(),
      runtimeLoaded: false,
      runtimePath: null,
      activeSender: null,
      senders: ndiOutputRecord(() => null),
      sourceStatus: 'idle',
      lastError: 'NDI output service stopped after repeated crashes. Restart LumaCast to use NDI outputs again.',
      hostRestartRequired: true,
      hostRestarting: false,
    };
    for (const listener of this.stateChangeListeners) listener(this.getOutputState());
    for (const listener of this.diagnosticsChangeListeners) listener(this.cachedDiagnostics);
  }

  getOutputState(): NdiOutputState {
    return { ...this.cachedOutputState };
  }

  getOutputConfigs(): NdiOutputConfigMap {
    return { ...this.cachedOutputConfigs };
  }

  getDiagnostics(): NdiDiagnostics {
    return this.cachedDiagnostics;
  }

  reportGpuSourceError(message: string): void { this.send({ type: 'gpuSourceError', message: message.slice(0, 1024) }); }

  getGpuTransport(): NdiGpuTransport | null { return this.gpuTransport; }

  submitGpuFrame(name: NdiOutputName, handle: NdiSharedTextureHandle, format: string, telemetry: NdiFrameTelemetry): Promise<NdiGpuFrameResult> {
    if (this.destroyed || this.teardownStarted || this.hostExited || !this.gpuTransport?.supported || !telemetry.attemptId) {
      throw new Error('NDI GPU host unavailable');
    }
    const attemptId = telemetry.attemptId;
    return new Promise((resolve, reject) => {
      // A timeout terminates the reader. Input leases are released only on its exit event.
      const timer = setTimeout(() => { this.host.kill(); }, 5000);
      this.gpuPending.set(attemptId, { resolve, reject, timer });
      try { this.send({ type: 'gpuFrame', name, handle, format, telemetry: { ...telemetry, proxyForwardedAtMs: Date.now() } }); }
      catch (error) {
        clearTimeout(timer);
        this.gpuPending.delete(attemptId);
        (require('@lumacast/ndi-native') as typeof import('@lumacast/ndi-native')).discardSharedTexture(handle);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  createFrameTransport(name: NdiOutputName): MessagePortMain | null {
    if (this.destroyed || this.teardownStarted || this.hostExited) return null;
    const { port1, port2 } = new MessageChannelMain();
    try {
      this.host.postMessage({ type: 'attachFramePort', name } satisfies NdiHostCommand, [port2]);
      return port1;
    } catch (error) {
      port1.close();
      port2.close();
      console.error(`[NdiServiceProxy] Failed to attach ${name} frame transport:`, error);
      return null;
    }
  }

  createAudioTransport(name: NdiOutputName): MessagePortMain | null {
    if (this.destroyed || this.teardownStarted || this.hostExited) return null;
    const { port1, port2 } = new MessageChannelMain();
    try {
      this.host.postMessage({ type: 'attachAudioPort', name } satisfies NdiHostCommand, [port2]);
      return port1;
    } catch (error) {
      port1.close();
      port2.close();
      console.error(`[NdiServiceProxy] Failed to attach ${name} audio transport:`, error);
      return null;
    }
  }

  setOutputEnabled(name: NdiOutputName, enabled: boolean): NdiOutputState {
    if (this.hostRestartsExhausted) {
      // Reissue the failure when the user tries again, even if the toast was dismissed.
      if (enabled) {
        this.cachedDiagnostics = { ...this.cachedDiagnostics };
        for (const listener of this.diagnosticsChangeListeners) listener(this.cachedDiagnostics);
      }
      return this.getOutputState();
    }
    const previousState = this.cachedOutputState[name];
    const previousIntent = this.desiredOutputState[name];
    const previousHint = this.senderNameHints[name];
    const version = ++this.outputIntentVersions[name];
    if (!enabled) delete this.senderNameHints[name];
    this.cachedOutputState = { ...this.cachedOutputState, [name]: enabled };
    this.desiredOutputState = { ...this.desiredOutputState, [name]: enabled };
    this.cachedDiagnostics = { ...this.cachedDiagnostics, outputState: this.getOutputState() };
    try {
      this.send({ type: 'setOutputEnabled', name, enabled });
    } catch (error) {
      // A failed dispatch was never admitted by the host. Preserve a newer
      // request for this output if one was made during dispatch.
      if (this.outputIntentVersions[name] === version) {
        this.cachedOutputState = { ...this.cachedOutputState, [name]: previousState };
        this.desiredOutputState = { ...this.desiredOutputState, [name]: previousIntent };
        if (previousHint) this.senderNameHints[name] = previousHint;
        this.cachedDiagnostics = { ...this.cachedDiagnostics, outputState: this.getOutputState() };
      }
      throw error;
    }
    return this.getOutputState();
  }

  updateOutputConfig(name: NdiOutputName, config: Partial<NdiOutputConfig>): NdiOutputConfigMap {
    if (this.destroyed || this.teardownStarted || this.hostRestartsExhausted) {
      throw new Error('NDI host is unavailable');
    }
    const next = {
      ...this.cachedOutputConfigs,
      [name]: { ...this.cachedOutputConfigs[name], ...config },
    };
    this.postToHost({ type: 'updateOutputConfig', name, config });
    this.cachedOutputConfigs = next;
    return this.getOutputConfigs();
  }

  receiveFrame(
    name: NdiOutputName,
    rgba: Uint8Array,
    width: number,
    height: number,
    telemetry?: NdiFrameTelemetry,
  ): void {
    if (this.destroyed || this.teardownStarted) return;
    const buffer = rgba.buffer as ArrayBuffer;
    // Keep the main -> utility-process hop on plain structured clone. Electron
    // utilityProcess.postMessage only documents MessagePort transfer support;
    // attempting ArrayBuffer transfer can throw before the NDI host receives the
    // frame, leaving the sender advertised with zero frame diagnostics.
    const stamped: NdiFrameTelemetry | undefined = telemetry
      ? { ...telemetry, proxyForwardedAtMs: Date.now() }
      : undefined;
    this.send({ type: 'frame', name, buffer, width, height, telemetry: stamped });
  }

  receiveAudioFrame(
    name: NdiOutputName,
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ): void {
    if (this.destroyed || this.teardownStarted) return;
    // Copy into a fresh ArrayBuffer so structured clone serializes only the
    // actual samples — `samples.buffer` may be a view into a larger backing
    // buffer (e.g. when slicing a worklet output).
    const copy = samples.slice();
    this.send({
      type: 'audio',
      name,
      buffer: copy.buffer as ArrayBuffer,
      sampleRate,
      channels,
      samplesPerChannel,
    });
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

  flushBlackoutAndDestroy(target?: NdiOutputName, options?: BlackoutFlushOptions): void {
    if (this.destroyed || this.teardownStarted) return;
    try {
      this.send({ type: 'flushBlackout', options: { ...options, target } });
    } catch (error) {
      console.error('[NdiServiceProxy] Failed to dispatch blackout:', error);
    }
    if (options?.destroy !== false) {
      for (const name of Object.keys(this.desiredOutputState) as NdiOutputName[]) {
        if (target && name !== target) continue;
        this.outputIntentVersions[name] += 1;
        this.cachedOutputState = { ...this.cachedOutputState, [name]: false };
        this.desiredOutputState = { ...this.desiredOutputState, [name]: false };
        delete this.senderNameHints[name];
      }
      this.cachedDiagnostics = { ...this.cachedDiagnostics, outputState: this.getOutputState() };
    }
  }

  destroy(): void {
    if (this.destroyed || this.teardownStarted) return;
    this.teardownStarted = true;
    // Best-effort blackout before tearing the host down. Use the fast budget —
    // teardown can be triggered from `before-quit` and we cannot block app
    // exit longer than the user's window-close grace period.
    try {
      this.postToHost({ type: 'flushBlackout', options: { totalBudgetMs: 500 } });
    } catch {
      // ignore — proceed to destroy
    }
    try {
      this.postToHost({ type: 'destroy' });
    } catch {
      // ignore — fallback timer below will still kill the host
    }
    this.stateChangeListeners = [];
    this.diagnosticsChangeListeners = [];
    this.frameReleasedListeners = [];
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    this.teardownTimer = setTimeout(() => {
      this.finishDestroy();
    }, TEARDOWN_ACK_TIMEOUT_MS);
  }

  private send(cmd: NdiHostCommand): void {
    if (this.destroyed || this.teardownStarted) return;
    this.postToHost(cmd);
  }

  private postToHost(cmd: NdiHostCommand): void {
    // While the host is down the cached configs and desired state are replayed on restart.
    if (this.hostExited) return;
    this.host.postMessage(cmd);
  }

  private handleHostEvent(event: NdiHostEvent): void {
    if (event.type === 'teardownComplete') {
      this.finishDestroy();
      return;
    }
    if ((this.destroyed || this.teardownStarted) && event.type !== 'frameReleased') return;
    switch (event.type) {
      case 'ready':
        this.gpuTransport = event.gpuTransport ?? null;
        // A new host starts with all outputs off. Its startup snapshot can arrive
        // after commands have already been admitted by the proxy.
        this.cachedDiagnostics = { ...event.diagnostics, hostGeneration: this.hostGeneration, hostRestarting: false, outputState: this.getOutputState() };
        for (const listener of this.stateChangeListeners) listener(this.getOutputState());
        for (const listener of this.diagnosticsChangeListeners) listener(this.cachedDiagnostics);
        break;
      case 'outputConfigsChanged':
        // The host may be acknowledging an earlier edit. Main retains the
        // latest admitted preferences even while the live sender catches up.
        this.onOutputConfigsChanged(event.outputConfigs);
        break;
      case 'outputStateChanged':
        // State events acknowledge earlier commands. Only setOutputEnabled and
        // explicit teardown paths may change the user's latest intent.
        for (const listener of this.stateChangeListeners) listener(this.getOutputState());
        break;
      case 'diagnosticsChanged':
        // Keep acknowledged names across host failure. Startup diagnostics
        // arrive one output at a time, so retain hints for outputs not yet restored.
        for (const name of Object.keys(this.desiredOutputState) as NdiOutputName[]) {
          const hint = event.senderNameHints?.[name];
          if (this.desiredOutputState[name] && hint && hint.requestedName === this.cachedOutputConfigs[name]?.senderName?.trim()) {
            this.senderNameHints[name] = hint;
          }
        }
        this.cachedDiagnostics = { ...event.diagnostics, hostGeneration: this.hostGeneration, hostRestarting: this.cachedDiagnostics.hostRestarting, outputState: this.getOutputState() };
        for (const listener of this.diagnosticsChangeListeners) listener(this.cachedDiagnostics);
        break;
      case 'frameReleased': {
        const pending = event.release.attemptId ? this.gpuPending.get(event.release.attemptId) : undefined;
        if (pending) {
          clearTimeout(pending.timer);
          this.gpuPending.delete(event.release.attemptId!);
          if (event.release.accepted && event.release.gpuFrameResult) pending.resolve(event.release.gpuFrameResult);
          else pending.reject(new Error(`NDI GPU frame rejected: ${event.release.reason}`));
        }
        for (const listener of this.frameReleasedListeners) listener(event.release);
        break;
      }
    }
  }

  private finishDestroy(): void {
    if (this.hostKilled) return;
    this.hostKilled = true;
    this.destroyed = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    if (this.teardownTimer) {
      clearTimeout(this.teardownTimer);
      this.teardownTimer = null;
    }
    try {
      this.host.kill();
    } catch (error) {
      console.error('[NdiServiceProxy] Error killing host:', error);
    }
  }
}

function stripTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function createInitialDiagnostics(configs: NdiOutputConfigMap): NdiDiagnostics {
  return {
    outputState: ndiOutputRecord(() => false),
    outputConfig: { ...configs.audience },
    outputConfigs: { ...configs },
    runtimeLoaded: false,
    runtimePath: null,
    activeSender: null,
    senders: ndiOutputRecord(() => null),
    availabilityDrops: ndiOutputRecord(() => ({ outputDisabled: 0, senderUnavailable: 0 })),
    sourceStatus: 'idle',
    lastError: null,
    hostGeneration: 0,
    hostRestarting: false,
  };
}
