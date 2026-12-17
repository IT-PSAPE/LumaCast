// Renderer-side NDI audio capture pipeline.
//
// We tap each <audio> / <video> element the playback context exposes via a
// MediaElementAudioSourceNode, mix them through a single GainNode, and run an
// AudioWorklet that pulls planar Float32 PCM in fixed-size frames. The worklet
// sends those frames directly to the NDI utility process when its versioned
// MessagePort is ready, with the existing IPC route retained per output as a
// fail-safe.
//
// Crucially we also fan the mix back to ctx.destination so the user still
// hears the elements through their speakers — `createMediaElementSource`
// otherwise hijacks the element's native output.

import {
  NDI_AUDIO_TRANSPORT_VERSION,
  NDI_OUTPUT_NAMES,
  isNdiAudioTransportPortAnnouncement,
  type NdiOutputName,
} from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';

const TARGET_SAMPLE_RATE = 48000;
const FRAME_SAMPLES = 1024; // ~21 ms at 48 kHz
const CHANNELS = 2;
const AUDIO_TRANSPORT_RETRY_MS = 1_000;

type EnabledOutputs = ReadonlySet<NdiOutputName>;

// Inlined AudioWorklet processor. Buffers per-channel samples until we have
// FRAME_SAMPLES, then sends a separately owned planar Float32Array (ch0 then
// ch1) to each ready direct output. Outputs without a ready port are returned
// to renderer JS in one fallback message and keep using the existing IPC path.
// The worklet declares one output and writes silence to it so the audio graph
// keeps it scheduled — a worklet with zero outputs is considered unreachable
// from the destination and won't be processed.
// Inlining as a string + Blob URL avoids pulling Vite into the
// AudioWorklet module-loading path.
const WORKLET_CODE = `
const NDI_AUDIO_TRANSPORT_VERSION = ${NDI_AUDIO_TRANSPORT_VERSION};
const NDI_OUTPUT_NAMES = ${JSON.stringify(NDI_OUTPUT_NAMES)};
class NdiAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options.processorOptions || {};
    this.frameSamples = opts.frameSamples || 1024;
    this.channels = opts.channels || 2;
    this.buffers = [];
    for (let ch = 0; ch < this.channels; ch++) {
      this.buffers.push(new Float32Array(this.frameSamples));
    }
    this.write = 0;
    this.enabledOutputs = new Set();
    this.transports = new Map();
    this.port.onmessage = (event) => this.handleControl(event.data);
  }
  handleControl(data) {
    if (!data || typeof data !== 'object') return;
    if (data.type === 'set-enabled-outputs' && Array.isArray(data.names)) {
      const next = new Set(data.names.filter((name) => NDI_OUTPUT_NAMES.includes(name)));
      for (const name of this.transports.keys()) {
        if (!next.has(name)) this.closeTransport(name, false);
      }
      this.enabledOutputs = next;
      return;
    }
    if (data.type === 'attach-transport' && NDI_OUTPUT_NAMES.includes(data.name) && data.port) {
      this.attachTransport(data.name, data.port);
      return;
    }
    if (data.type === 'reset-transport' && NDI_OUTPUT_NAMES.includes(data.name)) {
      this.closeTransport(data.name, false);
      return;
    }
    if (data.type === 'reset-transports') {
      for (const name of [...this.transports.keys()]) this.closeTransport(name, false);
    }
  }
  attachTransport(name, port) {
    this.closeTransport(name, false);
    const transport = { port, ready: false };
    this.transports.set(name, transport);
    port.onmessage = (event) => {
      const message = event.data;
      if (
        message
        && message.type === 'ready'
        && message.version === NDI_AUDIO_TRANSPORT_VERSION
        && message.name === name
      ) {
        transport.ready = true;
        this.port.postMessage({ type: 'transport-ready', name });
        return;
      }
      this.failTransport(name, transport);
    };
    port.onmessageerror = () => this.failTransport(name, transport);
    port.start();
    try {
      port.postMessage({ type: 'handshake', version: NDI_AUDIO_TRANSPORT_VERSION, name });
    } catch {
      this.failTransport(name, transport);
    }
  }
  failTransport(name, transport) {
    if (this.transports.get(name) !== transport) return;
    this.closeTransport(name, true);
  }
  closeTransport(name, reportFallback) {
    const transport = this.transports.get(name);
    if (!transport) return;
    this.transports.delete(name);
    transport.port.onmessage = null;
    transport.port.onmessageerror = null;
    try { transport.port.postMessage({ type: 'close', name }); } catch {}
    try { transport.port.close(); } catch {}
    if (reportFallback) this.port.postMessage({ type: 'transport-fallback', name });
  }
  copyPlanarFrame() {
    const frame = new Float32Array(this.channels * this.frameSamples);
    for (let ch = 0; ch < this.channels; ch++) {
      frame.set(this.buffers[ch], ch * this.frameSamples);
    }
    return frame;
  }
  emitFrame() {
    const fallbackNames = [];
    for (const name of this.enabledOutputs) {
      const transport = this.transports.get(name);
      if (!transport || !transport.ready) {
        fallbackNames.push(name);
        continue;
      }
      const frame = this.copyPlanarFrame();
      try {
        // This Electron 44 utility MessagePortMain route receives intact data
        // by structured clone; transferring this ArrayBuffer produces null.
        transport.port.postMessage({
          type: 'audio',
          name,
          buffer: frame.buffer,
          sampleRate: Math.round(sampleRate),
          channels: this.channels,
          samplesPerChannel: this.frameSamples,
        });
      } catch {
        this.failTransport(name, transport);
        fallbackNames.push(name);
      }
    }
    if (fallbackNames.length > 0) {
      const fallback = this.copyPlanarFrame();
      this.port.postMessage({
        type: 'fallback-audio',
        names: fallbackNames,
        samples: fallback.buffer,
        sampleRate: Math.round(sampleRate),
        channels: this.channels,
        samplesPerChannel: this.frameSamples,
      }, [fallback.buffer]);
    }
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    // Always write silence to our output — we exist purely to capture, not
    // to contribute to the local mix.
    if (output) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
    }
    if (!input || input.length === 0) return true;
    const inCh = input.length;
    const blockSize = input[0] ? input[0].length : 0;
    for (let i = 0; i < blockSize; i++) {
      for (let ch = 0; ch < this.channels; ch++) {
        const src = input[Math.min(ch, inCh - 1)];
        this.buffers[ch][this.write] = src ? src[i] : 0;
      }
      this.write++;
      if (this.write >= this.frameSamples) {
        this.emitFrame();
        this.write = 0;
      }
    }
    return true;
  }
}
registerProcessor('ndi-audio-processor', NdiAudioProcessor);
`;

interface AudioCaptureContext {
  ctx: AudioContext;
  /** The NDI sample clock receives every captured media source here. */
  mixGain: GainNode;
  /** Local monitoring is gated per source before reaching this bus. */
  monitorGain: GainNode;
  worklet: AudioWorkletNode;
  analyser: AnalyserNode;
}

interface AudioSourceLease {
  monitorEnabled: boolean;
  captureConnected: boolean;
  onCaptureConnected?: () => void;
}

interface SourceRecord {
  leases: Set<AudioSourceLease>;
  source: MediaElementAudioSourceNode | null;
  monitorGain: GainNode | null;
  monitorConnected: boolean;
  monitorFallbackConnected: boolean;
  captureConnected: boolean;
  context: AudioContext | null;
  legacyLease: NdiAudioElementLease | null;
}

export interface NdiAudioElementLease {
  /** Gate local speaker output without stopping the NDI capture route. */
  setMonitorEnabled(enabled: boolean): void;
  /** True once capture and its independent speaker-monitor route are ready. */
  isCaptureConnected(): boolean;
  release(): void;
}

export interface NdiAudioElementOptions {
  /** Starts muted at the local speaker monitor while capture is connected. */
  monitorEnabled?: boolean;
  onCaptureConnected?: () => void;
}

let initPromise: Promise<AudioCaptureContext | null> | null = null;
let activeContext: AudioCaptureContext | null = null;
const sources = new WeakMap<HTMLMediaElement, SourceRecord>();
const pendingTransportPorts = new Map<NdiOutputName, MessagePort>();
const requestedTransportOutputs = new Set<NdiOutputName>();
const readyTransportOutputs = new Set<NdiOutputName>();
const transportRetryTimers = new Map<NdiOutputName, ReturnType<typeof setTimeout>>();

// Read-only handle for the observability page so it can sample the same
// AudioContext we're using for capture. Returns null when capture hasn't
// initialized yet (no media has been hooked up).
export function getActiveNdiAudioContext():
  | { ctx: AudioContext; analyser: AnalyserNode }
  | null {
  if (!activeContext) return null;
  return { ctx: activeContext.ctx, analyser: activeContext.analyser };
}

/** Program's sound as a stream, for an output that is not NDI. Null when the audio system cannot start. */
export async function openProgramAudioFeed(): Promise<{ stream: MediaStream; close: () => void } | null> {
  const capture = await ensureContext();
  if (!capture) return null;
  const destination = capture.ctx.createMediaStreamDestination();
  capture.mixGain.connect(destination);
  return {
    stream: destination.stream,
    close: () => {
      try { capture.mixGain.disconnect(destination); } catch { /* The context has already closed. */ }
      for (const track of destination.stream.getTracks()) track.stop();
    },
  };
}

// Outputs that should receive audio. Updated externally when the user toggles
// NDI outputs on/off. We always run capture (so the speaker output stays
// hooked up via Web Audio) but only ship frames to outputs in this set.
let enabledOutputs: EnabledOutputs = new Set();

export function setNdiAudioEnabledOutputs(outputs: EnabledOutputs): void {
  const next = new Set(outputs);
  for (const name of enabledOutputs) {
    if (next.has(name)) continue;
    disableAudioTransport(name);
  }
  enabledOutputs = next;
  activeContext?.worklet.port.postMessage({ type: 'set-enabled-outputs', names: [...next] });
  if (activeContext) {
    for (const name of next) requestAudioTransport(name);
  }
}

function clearTransportRetry(name: NdiOutputName): void {
  const timer = transportRetryTimers.get(name);
  if (timer) clearTimeout(timer);
  transportRetryTimers.delete(name);
}

function scheduleTransportRetry(name: NdiOutputName): void {
  if (!enabledOutputs.has(name)) return;
  clearTransportRetry(name);
  transportRetryTimers.set(name, setTimeout(() => {
    transportRetryTimers.delete(name);
    requestedTransportOutputs.delete(name);
    readyTransportOutputs.delete(name);
    activeContext?.worklet.port.postMessage({ type: 'reset-transport', name });
    requestAudioTransport(name);
  }, AUDIO_TRANSPORT_RETRY_MS));
}

function requestAudioTransport(name: NdiOutputName): void {
  if (!enabledOutputs.has(name) || readyTransportOutputs.has(name) || requestedTransportOutputs.has(name)) return;
  requestedTransportOutputs.add(name);
  castApi.requestNdiAudioTransport(name);
  scheduleTransportRetry(name);
}

function attachAudioTransport(name: NdiOutputName, port: MessagePort): void {
  if (!enabledOutputs.has(name)) {
    port.close();
    return;
  }
  const capture = activeContext;
  if (!capture) {
    pendingTransportPorts.get(name)?.close();
    pendingTransportPorts.set(name, port);
    return;
  }
  try {
    capture.worklet.port.postMessage({ type: 'attach-transport', name, port }, [port]);
  } catch {
    port.close();
    scheduleTransportRetry(name);
  }
}

function disableAudioTransport(name: NdiOutputName): void {
  clearTransportRetry(name);
  requestedTransportOutputs.delete(name);
  readyTransportOutputs.delete(name);
  pendingTransportPorts.get(name)?.close();
  pendingTransportPorts.delete(name);
  activeContext?.worklet.port.postMessage({ type: 'reset-transport', name });
}

function closeUnexpectedPorts(ports: readonly MessagePort[]): void {
  for (const port of ports) port.close();
}

function handleAudioTransportPort(event: MessageEvent<unknown>): void {
  // Chromium serializes a file document's opaque message origin as "null";
  // Electron's location.origin still reports "file://" for that document.
  const serializedOrigin = window.location.protocol === 'file:' ? 'null' : window.location.origin;
  if (event.source !== window || event.origin !== serializedOrigin) {
    closeUnexpectedPorts(event.ports);
    return;
  }
  if (!isNdiAudioTransportPortAnnouncement(event.data) || event.ports.length !== 1) {
    closeUnexpectedPorts(event.ports);
    return;
  }
  requestedTransportOutputs.delete(event.data.name);
  attachAudioTransport(event.data.name, event.ports[0]!);
}

const transportListenerWindow = window as typeof window & {
  __lumacastNdiAudioTransportHandler?: (event: MessageEvent<unknown>) => void;
};
if (transportListenerWindow.__lumacastNdiAudioTransportHandler) {
  window.removeEventListener('message', transportListenerWindow.__lumacastNdiAudioTransportHandler);
}
transportListenerWindow.__lumacastNdiAudioTransportHandler = handleAudioTransportPort;
window.addEventListener('message', handleAudioTransportPort);

function resetClosedContext(capture: AudioCaptureContext): void {
  try { capture.worklet.port.postMessage({ type: 'reset-transports' }); } catch { /* closed context */ }
  readyTransportOutputs.clear();
  activeContext = null;
  initPromise = null;
  for (const name of enabledOutputs) scheduleTransportRetry(name);
}

async function ensureContext(): Promise<AudioCaptureContext | null> {
  if (activeContext?.ctx.state === 'closed') {
    resetClosedContext(activeContext);
  }
  if (initPromise) return initPromise;
  initPromise = (async () => {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    } catch (error) {
      console.error('[ndi-audio-capture] AudioContext init failed:', error);
      return null;
    }

    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
    } catch (error) {
      console.error('[ndi-audio-capture] addModule failed:', error);
      URL.revokeObjectURL(url);
      try { await ctx.close(); } catch { /* ignore */ }
      return null;
    }
    URL.revokeObjectURL(url);

    let mixGain: GainNode;
    let monitorGain: GainNode;
    let worklet: AudioWorkletNode;
    let analyser: AnalyserNode;
    try {
      mixGain = new GainNode(ctx, { gain: 1 });
      monitorGain = new GainNode(ctx, { gain: 1 });
      worklet = new AudioWorkletNode(ctx, 'ndi-audio-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [CHANNELS],
        channelCount: CHANNELS,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: { frameSamples: FRAME_SAMPLES, channels: CHANNELS },
      });
      analyser = new AnalyserNode(ctx, { fftSize: 1024 });

      mixGain.connect(worklet);
      // The worklet writes silence to its output — connect it to destination
      // anyway so the audio graph keeps it reachable and scheduled.
      worklet.connect(ctx.destination);
      monitorGain.connect(ctx.destination);
      mixGain.connect(analyser);
    } catch (error) {
      console.error('[ndi-audio-capture] Audio graph init failed:', error);
      try { await ctx.close(); } catch { /* ignore */ }
      return null;
    }

    worklet.port.onmessage = (event) => {
      const data = event.data as
        | {
            type: 'fallback-audio';
            names: NdiOutputName[];
            samples: ArrayBuffer;
            sampleRate: number;
            channels: number;
            samplesPerChannel: number;
          }
        | { type: 'transport-ready' | 'transport-fallback'; name: NdiOutputName }
        | undefined;
      if (!data) return;
      if (data.type === 'transport-ready') {
        if (!enabledOutputs.has(data.name)) {
          worklet.port.postMessage({ type: 'reset-transport', name: data.name });
          return;
        }
        requestedTransportOutputs.delete(data.name);
        readyTransportOutputs.add(data.name);
        clearTransportRetry(data.name);
        return;
      }
      if (data.type === 'transport-fallback') {
        requestedTransportOutputs.delete(data.name);
        readyTransportOutputs.delete(data.name);
        scheduleTransportRetry(data.name);
        return;
      }
      if (data.type !== 'fallback-audio' || !(data.samples instanceof ArrayBuffer)) return;
      const samples = new Float32Array(data.samples);
      for (const name of data.names) {
        if (!enabledOutputs.has(name) || readyTransportOutputs.has(name)) continue;
        castApi.sendNdiAudio(
          name,
          samples,
          data.sampleRate,
          data.channels,
          data.samplesPerChannel,
        );
      }
    };

    const capture: AudioCaptureContext = { ctx, mixGain, monitorGain, worklet, analyser };
    activeContext = capture;
    capture.worklet.port.postMessage({ type: 'set-enabled-outputs', names: [...enabledOutputs] });
    for (const [name, port] of pendingTransportPorts) {
      pendingTransportPorts.delete(name);
      attachAudioTransport(name, port);
    }
    for (const name of enabledOutputs) requestAudioTransport(name);
    return capture;
  })();
  return initPromise;
}

function getSourceRecord(element: HTMLMediaElement): SourceRecord {
  let record = sources.get(element);
  if (!record) {
    record = {
      leases: new Set(),
      source: null,
      monitorGain: null,
      monitorConnected: false,
      monitorFallbackConnected: false,
      captureConnected: false,
      context: null,
      legacyLease: null,
    };
    sources.set(element, record);
  }
  return record;
}

function setSourceMonitorGain(record: SourceRecord): void {
  if (!record.monitorGain) return;
  try {
    record.monitorGain.gain.value = [...record.leases].some((lease) => lease.monitorEnabled) ? 1 : 0;
  } catch (error) {
    console.error('[ndi-audio-capture] speaker monitor gain update failed:', error);
  }
}

function disconnectSourceRoutes(record: SourceRecord): void {
  try { record.source?.disconnect(); } catch { /* ignore */ }
  try { record.monitorGain?.disconnect(); } catch { /* ignore */ }
  record.monitorConnected = false;
  record.monitorFallbackConnected = false;
  record.captureConnected = false;
  for (const lease of record.leases) lease.captureConnected = false;
}

function markCaptureConnected(record: SourceRecord): void {
  for (const lease of record.leases) {
    if (lease.captureConnected) continue;
    lease.captureConnected = true;
    try { lease.onCaptureConnected?.(); } catch (error) {
      console.error('[ndi-audio-capture] capture-ready callback failed:', error);
    }
  }
}

function connectSourceRoutes(
  element: HTMLMediaElement,
  record: SourceRecord,
  capture: AudioCaptureContext,
): void {
  if (record.leases.size === 0) return;
  if (record.context && record.context !== capture.ctx) {
    disconnectSourceRoutes(record);
    record.source = null;
    record.monitorGain = null;
    record.monitorFallbackConnected = false;
    record.context = null;
  }
  record.context = capture.ctx;
  if (!record.source) {
    try {
      record.source = capture.ctx.createMediaElementSource(element);
    } catch (error) {
      // No source node means the element keeps its native speaker route.
      console.error('[ndi-audio-capture] createMediaElementSource failed:', error);
      return;
    }
  }
  if (!record.monitorGain) {
    try {
      record.monitorGain = new GainNode(capture.ctx, { gain: 0 });
    } catch (error) {
      console.error('[ndi-audio-capture] speaker monitor gain creation failed:', error);
    }
  }

  if (record.monitorGain) {
    setSourceMonitorGain(record);
  }
  if (!record.monitorConnected && record.monitorGain) {
    try {
      record.source.connect(record.monitorGain);
      record.monitorGain.connect(capture.monitorGain);
      record.monitorConnected = true;
      if (record.monitorFallbackConnected) {
        try { record.source.disconnect(capture.ctx.destination); } catch { /* ignore */ }
        record.monitorFallbackConnected = false;
      }
    } catch (error) {
      console.error('[ndi-audio-capture] speaker monitor connect failed:', error);
    }
  }
  if (!record.monitorConnected && !record.monitorFallbackConnected) {
    try {
      // Keep the visible Program's native speaker path usable if Web Audio
      // cannot build its independent monitor route. The Program remains muted
      // while hidden until the full route reports ready.
      record.source.connect(capture.ctx.destination);
      record.monitorFallbackConnected = true;
    } catch (error) {
      console.error('[ndi-audio-capture] local audio fallback connect failed:', error);
    }
  }
  if (!record.captureConnected) {
    try {
      record.source.connect(capture.mixGain);
      record.captureConnected = true;
    } catch (error) {
      console.error('[ndi-audio-capture] NDI source connect failed:', error);
    }
  }
  if (record.monitorConnected && record.captureConnected) markCaptureConnected(record);
  if (capture.ctx.state === 'suspended') {
    void capture.ctx.resume().catch(() => undefined);
  }
}

/**
 * Retain one media element on the shared NDI sample clock. Capture and local
 * monitoring have separate routes so a hidden Program can mute speakers
 * without muting its live Audience feed.
 */
export function retainNdiAudioElement(
  element: HTMLMediaElement,
  options: NdiAudioElementOptions = {},
): NdiAudioElementLease {
  const record = getSourceRecord(element);
  const lease: AudioSourceLease = {
    monitorEnabled: options.monitorEnabled ?? false,
    captureConnected: record.captureConnected && record.monitorConnected,
    ...(options.onCaptureConnected ? { onCaptureConnected: options.onCaptureConnected } : {}),
  };
  record.leases.add(lease);
  setSourceMonitorGain(record);

  void ensureContext().then((capture) => {
    if (!capture || !record.leases.has(lease)) return;
    connectSourceRoutes(element, record, capture);
  });

  let released = false;
  return {
    setMonitorEnabled(enabled) {
      if (released) return;
      lease.monitorEnabled = enabled;
      setSourceMonitorGain(record);
    },
    isCaptureConnected() { return lease.captureConnected; },
    release() {
      if (released) return;
      released = true;
      record.leases.delete(lease);
      setSourceMonitorGain(record);
      if (record.leases.size === 0) disconnectSourceRoutes(record);
    },
  };
}

/** Legacy one-owner registration used by the playback-context audio and layer-video elements. */
export function addNdiAudioElement(element: HTMLMediaElement): void {
  const record = getSourceRecord(element);
  if (record.legacyLease) return;
  record.legacyLease = retainNdiAudioElement(element, { monitorEnabled: true });
}

export function removeNdiAudioElement(element: HTMLMediaElement): void {
  const record = sources.get(element);
  const lease = record?.legacyLease;
  if (!lease) return;
  record.legacyLease = null;
  lease.release();
}
