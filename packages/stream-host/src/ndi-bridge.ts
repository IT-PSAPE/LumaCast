import { ipcMain, MessageChannelMain, utilityProcess, type IpcMainInvokeEvent, type MessagePortMain, type UtilityProcess, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { NdiReceiveBandwidth, NdiSendSettings, NdiSource, StreamNdiAPI } from '@lumacast/stream-model';
import { IPC_CHANNELS, NDI_MAX_RECEIVERS } from '@lumacast/stream-model';
import { isTrustedInvocation } from './ipc';
import type { NdiHostCommand, NdiHostReply } from './ndi-host-protocol';

const MAX_VIDEO_WIDTH = 1920;
const MAX_VIDEO_HEIGHT = 1080;
const MAX_VIDEO_BYTES = MAX_VIDEO_WIDTH * MAX_VIDEO_HEIGHT * 4;
const MAX_AUDIO_CHANNELS = 8;
const MAX_AUDIO_SAMPLES_PER_CHANNEL = 8192;
const MAX_PENDING_REQUESTS = 256;
const CONTROL_TIMEOUT_MS = 10_000;
/** A late reply restarts the whole NDI process. A slow preview is no reason to interrupt live NDI. */
const PREVIEW_TIMEOUT_MS = 60_000;
const AUDIO_SEND_TIMEOUT_MS = 3_000;
const HOST_CLOSE_TIMEOUT_MS = 1_000;

const previewTimeout = (bandwidth: NdiReceiveBandwidth) => bandwidth === 'lowest' ? PREVIEW_TIMEOUT_MS : undefined;

type HostCommand = NdiHostCommand extends infer Command
  ? Command extends { requestId: string }
    ? Omit<Command, 'requestId'>
    : never
  : never;
type PendingRequest = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
};
type ReceiverSession = {
  nativeId: string;
  bandwidth: NdiReceiveBandwidth;
  stopTask: Promise<void> | null;
};
type UtilityProcessFork = typeof utilityProcess.fork;
export type NdiIpcOptions = {
  isClosing?: () => boolean;
  fork?: UtilityProcessFork;
  ipc?: Pick<typeof ipcMain, 'handle' | 'removeHandler'>;
  requestTimeoutMs?: number;
  audioSendTimeoutMs?: number;
  closeTimeoutMs?: number;
};

export interface NdiIpcRegistration {
  readonly isSending: boolean;
  unregister(): void;
  close(): Promise<void>;
}

/** Keeps all native NDI work in an Electron utility process. */
class NdiUtilityClient {
  private host: UtilityProcess | null = null;
  private nextRequestId = 0;
  private pending = new Map<string, PendingRequest>();
  private failureListeners = new Set<() => void>();
  private closing = false;
  private closed = false;
  private closeTask: Promise<void> | null = null;

  constructor(
    private readonly hostModulePath: string,
    private readonly fork: UtilityProcessFork,
    private readonly requestTimeoutMs = CONTROL_TIMEOUT_MS,
    private readonly closeTimeoutMs = HOST_CLOSE_TIMEOUT_MS,
  ) {}

  onHostFailure(listener: () => void): () => void {
    this.failureListeners.add(listener);
    return () => this.failureListeners.delete(listener);
  }

  terminate(error: Error): void {
    const host = this.host;
    if (!host) return;
    this.handleHostFailure(host, error);
    killQuietly(host);
  }

  request(command: HostCommand, timeoutMs = this.requestTimeoutMs, ports: MessagePortMain[] = []): Promise<unknown> {
    if (this.closing || this.closed) return Promise.reject(new Error('The NDI service is shutting down.'));
    let host: UtilityProcess;
    try {
      host = this.ensureHost();
    } catch (error) {
      return Promise.reject(asError(error, 'The NDI utility process could not start.'));
    }
    return this.post(host, command, timeoutMs, ports);
  }

  close(): Promise<void> {
    if (this.closeTask) return this.closeTask;
    this.closing = true;
    this.closeTask = this.closeHost();
    return this.closeTask;
  }

  private ensureHost(): UtilityProcess {
    if (this.host) return this.host;
    const host = this.fork(this.hostModulePath, [], {
      serviceName: 'stream-ndi',
      stdio: 'pipe',
    });
    this.host = host;
    // Surface native audio-drop warnings from the isolated NDI process.
    host.stderr?.on('data', (chunk: Buffer) => console.warn(chunk.toString().trimEnd()));
    // Electron UtilityProcess emits the structured-clone payload directly;
    // only the utility process's process.parentPort API wraps incoming data.
    host.on('message', (reply: NdiHostReply) => this.handleReply(host, reply));
    host.once('exit', (code) => this.handleHostFailure(host, new Error(`The NDI utility process exited (${String(code)}).`)));
    host.on('error', (error) => {
      this.handleHostFailure(host, asError(error, 'The NDI utility process failed.'));
      killQuietly(host);
    });
    return host;
  }

  private post(host: UtilityProcess, command: HostCommand, timeoutMs: number, ports: MessagePortMain[] = []): Promise<unknown> {
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new Error('The NDI utility process is busy.'));
    }
    const requestId = String(++this.nextRequestId);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.handleHostFailure(host, new Error('The NDI utility process did not respond in time.'));
        killQuietly(host);
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        host.postMessage({ ...command, requestId } as NdiHostCommand, ports);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        const failure = asError(error, 'The NDI utility process could not receive a request.');
        reject(failure);
        this.handleHostFailure(host, failure);
        killQuietly(host);
      }
    });
  }

  private handleReply(host: UtilityProcess, reply: NdiHostReply): void {
    if (this.host !== host || !reply || typeof reply.requestId !== 'string') return;
    const pending = this.pending.get(reply.requestId);
    if (!pending) return;
    this.pending.delete(reply.requestId);
    clearTimeout(pending.timer);
    if (reply.ok) pending.resolve(reply.value);
    else pending.reject(new Error(reply.error));
  }

  private handleHostFailure(host: UtilityProcess, error: Error): void {
    if (this.host !== host) return;
    this.host = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const listener of this.failureListeners) listener();
    if (this.closing) this.closed = true;
  }

  private async closeHost(): Promise<void> {
    const host = this.host;
    if (!host) {
      this.closed = true;
      return;
    }

    try {
      await this.post(host, { type: 'destroy' }, this.closeTimeoutMs);
    } catch {
      // Kill the isolated host below even if native cleanup fails or times out.
    }
    let closeTimer: NodeJS.Timeout | undefined;
    const exited = new Promise<void>((resolve) => {
      host.once('exit', () => resolve());
    });
    killQuietly(host);
    await Promise.race([
      exited,
      new Promise<void>((resolve) => { closeTimer = setTimeout(resolve, 500); }),
    ]);
    if (closeTimer) clearTimeout(closeTimer);
    if (this.host === host) {
      this.handleHostFailure(host, new Error('The NDI utility process was closed.'));
    }
    this.closed = true;
  }
}

/** Validated application API layered over the native host request protocol. */
class NdiBridge {
  private readonly receivers = new Map<string, ReceiverSession>();
  private readonly receiverStarts: Record<NdiReceiveBandwidth, number> = { highest: 0, lowest: 0 };
  private sender: { id: string; senderName: string; settings: NdiSendSettings } | null = null;
  private senderStarting = false;

  get isSending(): boolean { return this.senderStarting || this.sender !== null; }

  constructor(
    private readonly host: NdiUtilityClient,
    private readonly audioSendTimeoutMs = AUDIO_SEND_TIMEOUT_MS,
  ) {
    host.onHostFailure(() => {
      this.receivers.clear();
      this.sender = null;
    });
  }

  async discover(): Promise<NdiSource[]> {
    const raw = await this.host.request({ type: 'discover' });
    if (!Array.isArray(raw) || raw.length > 256) throw new Error('The NDI utility returned an invalid source list.');
    return raw.map(validateSource);
  }

  async startReceive(contents: WebContents, sourceValue: NdiSource, includeAudioValue?: unknown, bandwidthValue?: unknown): Promise<string> {
    const source = validateSource(sourceValue);
    if (includeAudioValue !== undefined && typeof includeAudioValue !== 'boolean') {
      throw new Error('NDI receive audio setting must be a boolean.');
    }
    if (bandwidthValue !== undefined && bandwidthValue !== 'highest' && bandwidthValue !== 'lowest') {
      throw new Error('NDI receive bandwidth must be highest or lowest.');
    }
    const includeAudio = includeAudioValue ?? true;
    const bandwidth = bandwidthValue ?? 'highest';
    const running = [...this.receivers.values()].filter((receiver) => receiver.bandwidth === bandwidth).length;
    if (running + this.receiverStarts[bandwidth] >= NDI_MAX_RECEIVERS[bandwidth]) {
      throw new Error(bandwidth === 'highest' ? 'Up to eight NDI receivers can run at a time.' : 'Up to two NDI previews can run at a time.');
    }
    this.receiverStarts[bandwidth] += 1;
    try {
      const { id, value: nativeId } = await this.openSession(contents, { type: 'startReceive', source, includeAudio, bandwidth }, previewTimeout(bandwidth));
      if (typeof nativeId !== 'string' || nativeId.length < 1 || nativeId.length > 256) {
        throw new Error('The NDI utility returned an invalid receiver ID.');
      }
      this.receivers.set(id, { nativeId, bandwidth, stopTask: null });
      return id;
    } finally {
      this.receiverStarts[bandwidth] -= 1;
    }
  }

  async stopReceive(idValue: string): Promise<void> {
    const id = validateSessionId(idValue);
    const receiver = this.receivers.get(id);
    if (!receiver) return;
    if (receiver.stopTask) return receiver.stopTask;
    const timeoutMs = previewTimeout(receiver.bandwidth);
    const stopTask = this.host.request({ type: 'stopReceive', receiverId: receiver.nativeId }, timeoutMs).then(
      () => {
        if (this.receivers.get(id) === receiver) this.receivers.delete(id);
      },
      (error: unknown) => {
        // A lost host already took its receivers with it.
        if (this.receivers.get(id) !== receiver) return;
        this.host.terminate(asError(error, 'The NDI receiver could not be stopped.'));
        if (this.receivers.get(id) === receiver) receiver.stopTask = null;
        throw error;
      },
    );
    receiver.stopTask = stopTask;
    return stopTask;
  }

  async startSend(contents: WebContents, settingsValue: NdiSendSettings): Promise<string> {
    const settings = validateSendSettings(settingsValue);
    if (this.sender || this.senderStarting) throw new Error('Only one NDI sender can run at a time.');
    this.senderStarting = true;
    try {
      const { id, value: senderName } = await this.openSession(contents, { type: 'startSend', settings });
      if (senderName !== settings.senderName) throw new Error('The NDI utility returned an invalid sender name.');
      this.sender = { id, senderName, settings };
      return id;
    } finally {
      this.senderStarting = false;
    }
  }

  async sendAudio(idValue: string, frameValue: { data: Float32Array; sampleRate: number; channels: number; samplesPerChannel: number }): Promise<void> {
    const sender = this.requireSender(idValue);
    if (!frameValue || !(frameValue.data instanceof Float32Array)
      || !Number.isInteger(frameValue.sampleRate) || frameValue.sampleRate < 8000 || frameValue.sampleRate > 192000
      || !Number.isInteger(frameValue.channels) || frameValue.channels < 1 || frameValue.channels > MAX_AUDIO_CHANNELS
      || !Number.isInteger(frameValue.samplesPerChannel) || frameValue.samplesPerChannel < 1 || frameValue.samplesPerChannel > MAX_AUDIO_SAMPLES_PER_CHANNEL
      || frameValue.data.length !== frameValue.channels * frameValue.samplesPerChannel) {
      throw new Error('NDI audio frames must contain bounded planar Float32 samples with matching channel dimensions.');
    }
    await this.host.request({
      type: 'sendAudio',
      senderName: sender.senderName,
      sampleRate: frameValue.sampleRate,
      channels: frameValue.channels,
      samplesPerChannel: frameValue.samplesPerChannel,
      data: frameValue.data,
    }, this.audioSendTimeoutMs);
  }

  async stopSend(idValue: string): Promise<void> {
    const sender = this.sender;
    if (!sender || sender.id !== validateSessionId(idValue)) return;
    try {
      await this.host.request({ type: 'stopSend', senderName: sender.senderName });
    } catch (error) {
      if (this.sender !== sender) return;
      // Native teardown failure leaves sender state unknown. Discard the whole
      // isolated host so the next session starts from a clean native runtime.
      this.host.terminate(asError(error, 'The NDI sender could not be stopped.'));
      throw error;
    }
    if (this.sender === sender) this.sender = null;
  }

  close(): Promise<void> {
    return this.host.close();
  }

  /** Start a host session and hand the renderer the other end of its media port. */
  private async openSession(contents: WebContents, command: HostCommand, timeoutMs?: number): Promise<{ id: string; value: unknown }> {
    const id = randomUUID();
    const { port1, port2 } = new MessageChannelMain();
    let started = false;
    try {
      const value = await this.host.request(command, timeoutMs, [port2]);
      started = true;
      contents.postMessage(IPC_CHANNELS.ndiMediaPort, id, [port1]);
      return { id, value };
    } catch (error) {
      port1.close();
      port2.close();
      // The window is gone, and nothing else knows about the native session.
      if (started) this.host.terminate(asError(error, 'The NDI media port could not be delivered.'));
      throw error;
    }
  }

  private requireSender(idValue: string) {
    const sender = this.sender;
    if (!sender || sender.id !== validateSessionId(idValue)) throw new Error('The NDI sender session was not found.');
    return sender;
  }
}

export function registerNdiIpc(
  getContents: () => WebContents | null,
  isTrustedUrl: (url: string) => boolean,
  hostModulePath: string,
  options: NdiIpcOptions = {},
): NdiIpcRegistration {
  const ipc = options.ipc ?? ipcMain;
  const host = new NdiUtilityClient(
    hostModulePath,
    options.fork ?? ((...args) => utilityProcess.fork(...args)),
    options.requestTimeoutMs,
    options.closeTimeoutMs,
  );
  const bridge = new NdiBridge(host, options.audioSendTimeoutMs);
  const authorize = (event: IpcMainInvokeEvent): void => {
    const contents = getContents();
    if (!contents || !isTrustedInvocation(event, contents, isTrustedUrl)) throw new Error('Untrusted renderer invocation.');
  };
  const handlers: Array<[string, Parameters<typeof ipcMain.handle>[1]]> = [
    [IPC_CHANNELS.ndiDiscover, (event) => { authorize(event); return bridge.discover(); }],
    [IPC_CHANNELS.ndiStartReceive, (event, source: NdiSource, includeAudio?: unknown, bandwidth?: unknown) => { authorize(event); return bridge.startReceive(event.sender, source, includeAudio, bandwidth); }],
    [IPC_CHANNELS.ndiStopReceive, (event, id: string) => { authorize(event); return bridge.stopReceive(id); }],
    [IPC_CHANNELS.ndiStartSend, (event, settings: NdiSendSettings) => {
      authorize(event);
      if (options.isClosing?.()) throw new Error('Stream is closing.');
      return bridge.startSend(event.sender, settings);
    }],
    [IPC_CHANNELS.ndiSendAudio, (event, id: string, frame: Parameters<StreamNdiAPI['sendAudio']>[1]) => { authorize(event); return bridge.sendAudio(id, frame); }],
    [IPC_CHANNELS.ndiStopSend, (event, id: string) => { authorize(event); return bridge.stopSend(id); }],
  ];
  for (const [channel, handler] of handlers) ipc.handle(channel, handler);

  let unregistered = false;
  return {
    get isSending() { return bridge.isSending; },
    unregister() {
      if (unregistered) return;
      unregistered = true;
      for (const [channel] of handlers) ipc.removeHandler(channel);
    },
    close: () => bridge.close(),
  };
}

function validateSource(value: unknown): NdiSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The NDI source is invalid.');
  const source = value as Record<string, unknown>;
  if (typeof source.name !== 'string' || source.name.trim().length === 0 || source.name.length > 512
    || /[\u0000-\u001f\u007f]/.test(source.name)
    || (source.urlAddress !== undefined && (typeof source.urlAddress !== 'string' || source.urlAddress.length > 2048 || /[\u0000-\u001f\u007f]/.test(source.urlAddress)))) {
    throw new Error('The NDI source is invalid.');
  }
  return {
    name: source.name,
    ...(typeof source.urlAddress === 'string' ? { urlAddress: source.urlAddress } : {}),
  };
}

function validateSendSettings(value: unknown): NdiSendSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('NDI sender settings are invalid.');
  const settings = value as Record<string, unknown>;
  const frameRateN = settings.frameRateN;
  const frameRateD = settings.frameRateD;
  if (typeof settings.senderName !== 'string' || settings.senderName.trim().length === 0 || settings.senderName.length > 128
    || /[\u0000-\u001f\u007f]/.test(settings.senderName)
    || !Number.isInteger(settings.width) || Number(settings.width) < 1 || Number(settings.width) > MAX_VIDEO_WIDTH
    || !Number.isInteger(settings.height) || Number(settings.height) < 1 || Number(settings.height) > MAX_VIDEO_HEIGHT
    || Number(settings.width) * Number(settings.height) * 4 > MAX_VIDEO_BYTES
    || !Number.isInteger(frameRateN) || !Number.isInteger(frameRateD)
    || Number(frameRateN) < 1 || Number(frameRateN) > 240000 || Number(frameRateD) < 1 || Number(frameRateD) > 10000
    || Number(frameRateN) / Number(frameRateD) < 1 || Number(frameRateN) / Number(frameRateD) > 120) {
    throw new Error('NDI sender settings must use a valid name, dimensions up to 1920×1080, and supported frame rate.');
  }
  return {
    senderName: settings.senderName,
    width: settings.width as number,
    height: settings.height as number,
    frameRateN: frameRateN as number,
    frameRateD: frameRateD as number,
  };
}

function validateSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) throw new Error('The NDI session ID is invalid.');
  return value;
}

function asError(value: unknown, fallback: string): Error {
  return value instanceof Error ? value : new Error(fallback);
}

/** The utility process may already have exited. */
function killQuietly(host: UtilityProcess): void {
  try { host.kill(); } catch { /* Nothing left to stop. */ }
}
