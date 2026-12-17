import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { Readable, Writable } from 'node:stream';
import type { StreamOutputSettings, StreamRuntimeStatus } from '@lumacast/stream-model';
import { bundledMediaEnginePath } from './media-engine-path';
import { buildStreamVideoEncoderArguments } from './output-encoder';
import { parseFfmpegProgressLine } from './ffmpeg-progress';
import { reconnectDelayMs } from './reconnect-policy';

type OutputProcess = ChildProcessByStdio<Writable, null, Readable>;
export type StreamOutputStatusMode = 'transport' | 'external';

function totalDroppedFrames(session: { droppedFrames: number; droppedFramesBase: number }): number {
  return session.droppedFramesBase + session.droppedFrames;
}

interface StreamingSession {
  id: string;
  outputId: string;
  statusMode: StreamOutputStatusMode;
  destination: string;
  settings: StreamOutputSettings;
  child: OutputProcess;
  closed: Promise<void>;
  close: () => void;
  stopping: boolean;
  stopTask: Promise<void> | null;
  failure: Error | null;
  progressBuffer: string;
  bitrateKbps: number;
  /** Dropped frames reported by the current ffmpeg process. */
  droppedFrames: number;
  /** Frames dropped by earlier processes before reconnects, so the total survives respawns. */
  droppedFramesBase: number;
  externallyLive: boolean;
  webmHeader: Buffer | null;
  recoveryChunks: Buffer[];
  recoveryBytes: number;
  /** Sticky: set once the recovery buffer overflowed and video was discarded during an outage. */
  dataLost: boolean;
  retryCount: number;
  retryTimer: NodeJS.Timeout | null;
  startupTimer: NodeJS.Timeout | null;
  reconnecting: boolean;
}

export interface StreamOutputRetryOptions {
  /** Reconnect attempts before giving up. Infinity retries until the operator stops the output. */
  maxRetries: number;
  retryDelayMs: number;
  maxRetryDelayMs: number;
  /** Fraction of each delay randomised in both directions. */
  retryJitter: number;
  random: () => number;
  maxRecoveryBufferBytes: number;
  startupTimeoutMs: number;
}

const DEFAULT_RETRY_OPTIONS: StreamOutputRetryOptions = {
  maxRetries: Number.POSITIVE_INFINITY,
  retryDelayMs: 1000,
  maxRetryDelayMs: 15_000,
  retryJitter: 0.25,
  random: Math.random,
  maxRecoveryBufferBytes: 64 * 1024 * 1024,
  startupTimeoutMs: 30_000,
};

const SRT_QUERY_OPTIONS = new Set([
  'mode', 'latency', 'rcvlatency', 'peerlatency', 'passphrase', 'pbkeylen', 'streamid', 'maxbw', 'oheadbw',
  'connect_timeout', 'tlpktdrop', 'transtype', 'payload_size', 'pkt_size', 'ipttl', 'iptos', 'lossmaxttl',
  'minversion', 'enforced_encryption', 'nakreport', 'rcvbuf', 'sndbuf',
]);
const RIST_QUERY_OPTIONS = new Set([
  'rist_profile', 'buffer_size', 'fifo_size', 'overrun_nonfatal', 'pkt_size', 'log_level', 'secret', 'encryption',
]);
const QUERY_KEY_PATTERN = /^[a-z0-9_]{1,40}$/;
// Values are conservative: no whitespace, quotes, shell or FFmpeg option separators.
const QUERY_VALUE_PATTERN = /^[A-Za-z0-9._~:+-]{0,512}$/;

function validateTransportQuery(url: URL): void {
  const allowed = url.protocol === 'srt:' ? SRT_QUERY_OPTIONS : RIST_QUERY_OPTIONS;
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (!QUERY_KEY_PATTERN.test(key) || !allowed.has(key)) {
      throw new Error(`The ${url.protocol.slice(0, -1).toUpperCase()} option "${key.slice(0, 40)}" is not supported.`);
    }
    if (seen.has(key)) throw new Error(`The ${url.protocol.slice(0, -1).toUpperCase()} option "${key}" is repeated.`);
    seen.add(key);
    if (!QUERY_VALUE_PATTERN.test(value)) throw new Error(`The value for the "${key}" option contains unsupported characters.`);
  }
}

export function validateDestination(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value) || value.includes('#')) {
    throw new Error('Enter a valid RTMP, RTMPS, SRT, or RIST server URL.');
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Enter a valid RTMP, RTMPS, SRT, or RIST server URL.'); }
  if (url.username || url.password || url.hash) {
    throw new Error('Server URLs cannot contain user information or fragments.');
  }
  if (url.protocol === 'srt:' || url.protocol === 'rist:') {
    if (!url.hostname || !url.port || (url.pathname && url.pathname !== '/')) {
      throw new Error('Enter an SRT or RIST server URL with a host and port, followed by optional FFmpeg query options.');
    }
    validateTransportQuery(url);
    return url.toString();
  }
  if ((url.protocol !== 'rtmp:' && url.protocol !== 'rtmps:') || !url.hostname
    || !url.pathname || url.pathname === '/' || url.search) {
    throw new Error('Enter an RTMP or RTMPS endpoint URL with a stream key.');
  }
  return url.toString();
}

function validateSettings(value: StreamOutputSettings): StreamOutputSettings {
  if (!value || !Number.isInteger(value.width) || value.width < 320 || value.width > 7680 || value.width % 2 !== 0
    || !Number.isInteger(value.height) || value.height < 240 || value.height > 4320 || value.height % 2 !== 0
    || !Number.isFinite(value.frameRate) || value.frameRate < 1 || value.frameRate > 240
    || !Number.isInteger(value.videoBitrateKbps) || value.videoBitrateKbps < 250 || value.videoBitrateKbps > 50000
    || !Number.isInteger(value.audioBitrateKbps) || value.audioBitrateKbps < 32 || value.audioBitrateKbps > 320) {
    throw new Error('The streaming output settings are outside the supported range.');
  }
  return value;
}

export class StreamOutput {
  private readonly active = new Map<string, StreamingSession>();
  private readonly retryOptions: StreamOutputRetryOptions;

  constructor(
    private readonly getContents: () => WebContents | null,
    private readonly spawnProcess: typeof spawn = spawn,
    retryOptions: Partial<StreamOutputRetryOptions> = {},
  ) {
    this.retryOptions = { ...DEFAULT_RETRY_OPTIONS, ...retryOptions };
  }

  start(destinationValue: unknown, settingsValue: StreamOutputSettings, outputIdValue: unknown = 'primary', statusModeValue: unknown = 'transport'): string {
    const outputId = this.validateOutputId(outputIdValue);
    const statusMode = statusModeValue === 'transport' || statusModeValue === 'external' ? statusModeValue : null;
    if (!statusMode) throw new Error('The stream output status mode is invalid.');
    if ([...this.active.values()].some((session) => session.outputId === outputId)) {
      throw new Error('This stream output is already active.');
    }
    const destination = validateDestination(destinationValue);
    const settings = validateSettings(settingsValue);
    const child = this.spawnProcess(bundledMediaEnginePath(), this.arguments(destination, settings), {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });

    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    const session: StreamingSession = {
      id: randomUUID(), outputId, statusMode, destination, settings, child, closed, close, stopping: false, stopTask: null, failure: null, progressBuffer: '', bitrateKbps: 0, droppedFrames: 0, droppedFramesBase: 0,
      externallyLive: false,
      webmHeader: null, recoveryChunks: [], recoveryBytes: 0, dataLost: false, retryCount: 0, retryTimer: null, startupTimer: null, reconnecting: false,
    };
    this.active.set(session.id, session);
    session.startupTimer = setTimeout(() => this.failStartup(session), this.retryOptions.startupTimeoutMs);
    session.startupTimer.unref?.();
    this.sendStatus({ state: 'connecting' }, session.outputId, session);
    this.watchProcess(session, child);
    return session.id;
  }

  async write(id: string, value: unknown): Promise<void> {
    const session = this.requireSession(id);
    if (session.failure) throw session.failure;
    if (session.stopping) throw new Error('The stream output is stopping.');
    let bytes: Buffer;
    if (value instanceof ArrayBuffer) bytes = Buffer.from(value);
    else if (ArrayBuffer.isView(value)) bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    else throw new Error('Stream data must be binary.');
    if (bytes.byteLength > 16 * 1024 * 1024) throw new Error('Stream media chunk is too large.');
    if (bytes.byteLength === 0) return;

    const isHeader = session.webmHeader === null;
    if (isHeader) session.webmHeader = Buffer.from(bytes);
    if (session.reconnecting || !this.isProcessAlive(session.child)) {
      if (!isHeader) this.bufferForRecovery(session, bytes);
      if (session.failure) throw session.failure;
      return;
    }

    const child = session.child;
    try {
      await this.writeTo(child, bytes);
    } catch {
      if (session.stopping) return;
      this.scheduleReconnect(session, child);
      if (!isHeader) this.bufferForRecovery(session, bytes);
    }
    if (session.failure) throw session.failure;
  }

  /** Number of stream outputs that have not finished stopping. */
  get activeCount(): number {
    return this.active.size;
  }

  /** Synchronous last resort for abnormal exit: kills every encoder and clears timers. */
  killAll(): void {
    for (const session of this.active.values()) {
      this.clearStartupTimer(session);
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.retryTimer = null;
      session.stopping = true;
      try { session.child.kill(); } catch { /* The encoder may already have exited. */ }
      session.close();
    }
    this.active.clear();
  }

  stop(id: string): Promise<void> {
    const session = this.active.get(id);
    if (!session) return Promise.resolve();
    if (session.stopTask) return session.stopTask;
    session.stopTask = this.finishStopping(session);
    return session.stopTask;
  }

  private async finishStopping(session: StreamingSession): Promise<void> {
    if (!session.stopping) {
      session.stopping = true;
      session.reconnecting = false;
      this.clearStartupTimer(session);
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.retryTimer = null;
      if (this.isProcessAlive(session.child)) session.child.stdin.end();
      else session.close();
    }
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      session.closed,
      new Promise<void>((resolve) => { timeout = setTimeout(resolve, 12000); }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (this.isProcessAlive(session.child)) session.child.kill();
    if (this.isProcessAlive(session.child)) {
      await Promise.race([session.closed, new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
    }
    this.active.delete(session.id);
    if (session.failure) this.sendStatus({ state: 'error', message: session.failure.message }, session.outputId, session);
    else this.sendStatus({ state: 'stopped' }, session.outputId, session);
  }

  reportStatus(id: string, status: StreamRuntimeStatus): void {
    const session = this.requireSession(id);
    if (status.state === 'error') {
      session.failure = new Error(status.message ?? 'The streaming service reported an error.');
      this.clearStartupTimer(session);
    }
    if (status.state === 'live') session.externallyLive = true;
    const withBitrate = status.state === 'live' ? { ...status, bitrateKbps: session.bitrateKbps, droppedFrames: totalDroppedFrames(session) } : status;
    this.sendStatus(withBitrate, session.outputId, session);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.active.values()].map((session) => this.stop(session.id).catch(() => {
      this.clearStartupTimer(session);
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.child.kill();
      this.active.delete(session.id);
    })));
  }

  private arguments(destination: string, settings: StreamOutputSettings): string[] {
    const protocol = new URL(destination).protocol;
    const outputFormat = protocol === 'srt:' || protocol === 'rist:' ? 'mpegts' : 'flv';
    return [
      '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:2',
      '-f', 'webm', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?',
      ...buildStreamVideoEncoderArguments(settings),
      '-c:a', 'aac', '-b:a', String(settings.audioBitrateKbps) + 'k',
      '-ar', '48000', '-ac', '2', '-f', outputFormat, destination,
    ];
  }

  private watchProcess(session: StreamingSession, child: OutputProcess): void {
    // Writable errors are separate from the write callback result. A child can
    // close stdin while a WriteWrap is pending, causing the callback to reject
    // and the stream to emit an asynchronous `error` event as well.
    child.stdin.on('error', () => this.scheduleReconnect(session, child));
    child.stderr.on('data', (chunk: Buffer) => {
      if (!this.isActive(session) || session.child !== child || session.failure || session.stopping) return;
      session.progressBuffer += chunk.toString('utf8');
      const lines = session.progressBuffer.split(/\r?\n/);
      session.progressBuffer = lines.pop() ?? '';
      let sawProgress = false;
      for (const line of lines) {
        const update = parseFfmpegProgressLine(line);
        if (update?.bitrateKbps !== undefined) session.bitrateKbps = update.bitrateKbps;
        if (update?.droppedFrames !== undefined) session.droppedFrames = update.droppedFrames;
        if (line.startsWith('progress=') && line !== 'progress=end') sawProgress = true;
      }
      if (sawProgress) {
        this.clearStartupTimer(session);
        if (session.statusMode === 'transport' || session.externallyLive) {
          this.sendStatus({ state: 'live', bitrateKbps: session.bitrateKbps, droppedFrames: totalDroppedFrames(session) }, session.outputId, session);
        }
      }
    });
    child.on('error', () => this.scheduleReconnect(session, child));
    child.on('close', () => {
      if (!this.isActive(session) || session.child !== child) return;
      if (session.stopping) {
        session.close();
        return;
      }
      this.scheduleReconnect(session, child);
    });
  }

  private scheduleReconnect(session: StreamingSession, failedChild: OutputProcess): void {
    if (!this.isActive(session) || session.stopping || session.failure || session.child !== failedChild || session.retryTimer) return;
    session.reconnecting = true;
    if (session.retryCount >= this.retryOptions.maxRetries) {
      this.failSession(session, new Error('The stream could not reconnect after several attempts. Check the server URL and your network connection.'));
      return;
    }

    session.retryCount += 1;
    const delay = reconnectDelayMs(session.retryCount, {
      baseDelayMs: this.retryOptions.retryDelayMs,
      maxDelayMs: this.retryOptions.maxRetryDelayMs,
      jitter: this.retryOptions.retryJitter,
      random: this.retryOptions.random,
    });
    this.sendStatus({
      state: 'connecting',
      reconnectAttempt: session.retryCount,
      nextRetryMs: delay,
      message: `Connection lost. Reconnecting (attempt ${session.retryCount}).`,
    }, session.outputId, session);
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null;
      if (!this.isActive(session) || session.stopping || session.failure) return;
      let child: OutputProcess;
      try {
        child = this.spawnProcess(bundledMediaEnginePath(), this.arguments(session.destination, session.settings), {
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe'],
        });
      } catch {
        this.scheduleReconnect(session, failedChild);
        return;
      }
      session.child = child;
      session.progressBuffer = '';
      session.droppedFramesBase = totalDroppedFrames(session);
      session.droppedFrames = 0;
      this.watchProcess(session, child);
      void this.replayAfterReconnect(session, child);
    }, delay);
  }

  private async replayAfterReconnect(session: StreamingSession, child: OutputProcess): Promise<void> {
    try {
      if (session.webmHeader) await this.writeTo(child, session.webmHeader);
      while (session.recoveryChunks.length > 0 && this.isActive(session) && session.child === child && !session.stopping) {
        const next = session.recoveryChunks[0]!;
        await this.writeTo(child, next);
        if (session.recoveryChunks[0] === next) {
          session.recoveryChunks.shift();
          session.recoveryBytes -= next.byteLength;
        }
      }
      if (this.isActive(session) && session.child === child && !session.stopping) session.reconnecting = false;
    } catch {
      this.scheduleReconnect(session, child);
    }
  }

  private bufferForRecovery(session: StreamingSession, bytes: Buffer): void {
    if (session.recoveryBytes + bytes.byteLength > this.retryOptions.maxRecoveryBufferBytes) {
      // Keep retrying through a long outage: discard the stale backlog (the
      // header is replayed separately) rather than ending the broadcast. The
      // loss is surfaced to the operator (sticky `dataLoss` status) and logged.
      const discardedBytes = session.recoveryBytes + bytes.byteLength;
      session.recoveryChunks = [];
      session.recoveryBytes = 0;
      this.markDataLoss(session, discardedBytes);
      if (bytes.byteLength > this.retryOptions.maxRecoveryBufferBytes) return;
    }
    session.recoveryChunks.push(Buffer.from(bytes));
    session.recoveryBytes += bytes.byteLength;
  }

  private markDataLoss(session: StreamingSession, discardedBytes: number): void {
    const firstLoss = !session.dataLost;
    session.dataLost = true;
    console.warn(`[StreamOutput] Recovery buffer full on output "${session.outputId}"; discarded ${discardedBytes} bytes of video while reconnecting.`);
    if (!firstLoss) return;
    this.sendStatus({
      state: 'connecting',
      ...(session.retryCount > 0 ? { reconnectAttempt: session.retryCount } : {}),
      message: 'Some video was lost while reconnecting.',
    }, session.outputId, session);
  }

  private failSession(session: StreamingSession, error: Error): void {
    session.failure = error;
    session.reconnecting = false;
    this.clearStartupTimer(session);
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = null;
    this.sendStatus({ state: 'error', message: error.message }, session.outputId, session);
    if (this.isProcessAlive(session.child)) session.child.kill();
    session.close();
  }

  private failStartup(session: StreamingSession): void {
    session.startupTimer = null;
    if (!this.isActive(session) || session.stopping || session.failure) return;
    const message = session.webmHeader === null
      ? 'No media reached the streaming encoder. Check the program output and try again.'
      : 'The streaming encoder did not start sending data. Check the server and output settings, then try again.';
    this.failSession(session, new Error(message));
  }

  private clearStartupTimer(session: StreamingSession): void {
    if (session.startupTimer) clearTimeout(session.startupTimer);
    session.startupTimer = null;
  }

  private writeTo(child: OutputProcess, bytes: Buffer): Promise<void> {
    if (child.stdin.destroyed || child.stdin.writableEnded) return Promise.reject(new Error('The stream output is no longer accepting media.'));
    return new Promise<void>((resolve, reject) => {
      try { child.stdin.write(bytes, (error) => error ? reject(error) : resolve()); }
      catch (error) { reject(error); }
    });
  }

  private isProcessAlive(child: OutputProcess): boolean {
    return child.exitCode === null && child.signalCode === null && !child.stdin.destroyed;
  }

  private requireSession(id: string): StreamingSession {
    const session = this.active.get(id);
    if (!session) throw new Error('The stream session was not found.');
    return session;
  }

  private validateOutputId(value: unknown): string {
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value)) {
      throw new Error('The stream output identifier is invalid.');
    }
    return value;
  }

  private isActive(session: StreamingSession): boolean {
    return this.active.get(session.id) === session;
  }

  private sendStatus(status: StreamRuntimeStatus, outputId: string, session?: StreamingSession): void {
    const contents = this.getContents();
    const dataLoss = session?.dataLost && status.state !== 'stopped' ? { dataLoss: true } : {};
    if (contents && !contents.isDestroyed()) contents.send('stream:output-status', { ...status, ...dataLoss, outputId });
  }
}
