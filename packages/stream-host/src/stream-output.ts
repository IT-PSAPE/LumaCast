import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { Readable, Writable } from 'node:stream';
import { normalizeVideoRateControl, youtubeStreamSettings, type StreamOutputSettings, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { bundledMediaEnginePath } from './media-engine-path';
import { buildStreamVideoEncoderArguments } from './output-encoder';
import { parseFfmpegProgressLine } from './ffmpeg-progress';
import { reconnectDelayMs } from './reconnect-policy';

type OutputProcess = ChildProcessByStdio<Writable, null, Readable>;
export type StreamOutputStatusMode = 'transport' | 'external';
/** Called each time the output connects to its server and each time it loses it. */
export type StreamConnectionListener = (connected: boolean) => void;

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
  repeatedFrames: number;
  repeatedFramesBase: number;
  externallyLive: boolean;
  captureGeneration: number;
  receivedMedia: boolean;
  hasProgress: boolean;
  /** Sticky once media was discarded during an outage. */
  dataLost: boolean;
  retryCount: number;
  retryTimer: NodeJS.Timeout | null;
  startupTimer: NodeJS.Timeout | null;
  reconnecting: boolean;
  onConnection: StreamConnectionListener | undefined;
  connected: boolean;
  /** Since when the current encoder has been sending, or null. */
  sendingSince: number | null;
  /** Since when the output has been without a connection that lasted, or null. */
  outageSince: number | null;
  /** What was sent when, over the last few seconds. */
  sent: Array<{ at: number; bytes: number }>;
  /** As asked for. `settings` holds less while the output has to make do with less. */
  readonly fullSettings: StreamOutputSettings;
  reducedBitrateKbps: number | null;
  /** The last encoder could make nothing of what the recorder gave it. */
  captureUnreadable: boolean;
  /** The encoder's last complaints, for the log. */
  complaints: string[];
  /** What this encoder has sent, and what of it came before the output was live. */
  sentMs: number;
  notLiveMs: number;
  /** What earlier encoders sent while the output was live. */
  liveMsBase: number;
  lastSentAt: number;
  watch: NodeJS.Timeout | null;
  notSending: boolean;
}

export interface StreamOutputRetryOptions {
  /** Reconnect attempts before giving up. Infinity retries until the operator stops the output. */
  maxRetries: number;
  retryDelayMs: number;
  maxRetryDelayMs: number;
  /** Fraction of each delay randomised in both directions. */
  retryJitter: number;
  random: () => number;
  startupTimeoutMs: number;
  /** How long an output whose service decides when it is live may be without a connection before it ends. */
  reconnectWindowMs: number;
}

const DEFAULT_RETRY_OPTIONS: StreamOutputRetryOptions = {
  maxRetries: Number.POSITIVE_INFINITY,
  retryDelayMs: 1000,
  maxRetryDelayMs: 5_000,
  retryJitter: 0.25,
  random: Math.random,
  startupTimeoutMs: 30_000,
  reconnectWindowMs: 5 * 60_000,
};

/** A connection that lasts this long is over its outage. */
const STEADY_MS = 10_000;
/** Longer than a short hiccup, and well before the encoder gives up on a connection that went silent. */
const NOT_SENDING_MS = 3_000;
/** How far back the sending rate is measured. */
const SENT_WINDOW_MS = 8_000;
const MIN_REDUCED_BITRATE_KBPS = 500;
/** With less than this getting through, the connection is interrupted rather than slow. */
const INTERRUPTED_KBPS = 300;
const REDUCED_LINES = 720;
/** An output that ran this long starts again at full quality: what slowed it down is probably over. */
const RECOVERED_MS = 5 * 60_000;
const MAX_COMPLAINTS = 4;
/**
 * The recorder stamps sound a few milliseconds early or late, which a player renders as crackling. This lays it out
 * evenly, fills real holes with silence and follows a drifting clock by stretching the sound, by 1% at most. Without
 * `flags=res` the stretching starts only once it is needed, and then adds as much silence as has been played so far.
 */
export const STREAM_SOUND_FILTER = 'aresample=async=480:min_comp=0.04:flags=res:first_pts=0';
const UNREACHABLE = 'The streaming server could not be reached. Check your internet connection and try again.';

const WRITE_TIMEOUT_MS = 10_000;
const STOP_WRITE_GRACE_MS = 2_000;
const STOP_PROCESS_GRACE_MS = 12_000;
const STOP_KILL_GRACE_MS = 2_000;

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

  start(destinationValue: unknown, settingsValue: StreamOutputSettings, outputIdValue: unknown = 'primary', statusModeValue: unknown = 'transport', onConnection?: StreamConnectionListener): string {
    const outputId = this.validateOutputId(outputIdValue);
    const statusMode = statusModeValue === 'transport' || statusModeValue === 'external' ? statusModeValue : null;
    if (!statusMode) throw new Error('The stream output status mode is invalid.');
    if ([...this.active.values()].some((session) => session.outputId === outputId)) {
      throw new Error('This stream output is already active.');
    }
    const destination = validateDestination(destinationValue);
    const validatedSettings = validateSettings(settingsValue);
    const settings = outputId === 'youtube' ? youtubeStreamSettings(validatedSettings) : validatedSettings;
    const child = this.spawnProcess(bundledMediaEnginePath(), this.arguments(destination, settings), {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });

    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    const session: StreamingSession = {
      id: randomUUID(), outputId, statusMode, destination, settings, child, closed, close, stopping: false, stopTask: null, failure: null, progressBuffer: '', bitrateKbps: 0, droppedFrames: 0, droppedFramesBase: 0,
      repeatedFrames: 0, repeatedFramesBase: 0,
      externallyLive: false,
      captureGeneration: 0, receivedMedia: false, hasProgress: false, dataLost: false, retryCount: 0, retryTimer: null, startupTimer: null, reconnecting: false,
      onConnection, connected: false, sendingSince: null, outageSince: null, sent: [], fullSettings: settings, reducedBitrateKbps: null, captureUnreadable: false, complaints: [],
      sentMs: 0, notLiveMs: 0, liveMsBase: 0, lastSentAt: 0, watch: null, notSending: false,
    };
    this.active.set(session.id, session);
    session.watch = setInterval(() => this.watchSending(session), 1_000);
    session.watch.unref?.();
    session.startupTimer = setTimeout(() => this.failStartup(session), this.retryOptions.startupTimeoutMs);
    session.startupTimer.unref?.();
    this.sendStatus({ state: 'connecting' }, session.outputId, session);
    this.watchProcess(session, child);
    return session.id;
  }

  async write(id: string, value: unknown, captureGeneration: unknown = 0): Promise<void> {
    const session = this.requireSession(id);
    if (session.failure) throw session.failure;
    if (session.stopping) throw new Error('The stream output is stopping.');
    let bytes: Buffer;
    if (value instanceof ArrayBuffer) bytes = Buffer.from(value);
    else if (ArrayBuffer.isView(value)) bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    else throw new Error('Stream data must be binary.');
    if (bytes.byteLength > 16 * 1024 * 1024) throw new Error('Stream media chunk is too large.');
    if (bytes.byteLength === 0) return;
    if (typeof captureGeneration !== 'number' || !Number.isSafeInteger(captureGeneration)
      || captureGeneration < 0 || captureGeneration > session.captureGeneration) {
      throw new Error('The stream capture generation is invalid.');
    }
    // Chunks from an older recorder can arrive after the replacement encoder
    // starts. They cannot be combined with its new WebM stream.
    if (captureGeneration !== session.captureGeneration || session.reconnecting) {
      this.markDataLoss(session);
      return;
    }
    if (!this.isProcessAlive(session.child) || session.child.stdin.destroyed) {
      this.scheduleReconnect(session, session.child);
      this.markDataLoss(session);
      if (session.failure) throw session.failure;
      return;
    }

    session.receivedMedia = true;
    const child = session.child;
    try {
      await this.writeTo(child, bytes);
    } catch {
      if (session.stopping) return;
      this.scheduleReconnect(session, child);
      this.markDataLoss(session);
    }
    if (session.failure) throw session.failure;
  }

  /**
   * Starts the encoder again with a new capture, because the recorder failed or, when `behind`, because media came
   * faster than this computer or its connection could send it.
   */
  restart(id: string, captureGeneration: unknown, behind = false): void {
    const session = this.requireSession(id);
    if (session.failure) throw session.failure;
    // The renderer may ask again before it hears of the encoder that is already on its way.
    if (session.stopping || session.reconnecting || captureGeneration !== session.captureGeneration) return;
    this.markDataLoss(session);
    const throughput = behind ? this.throughputKbps(session) : 0;
    this.scheduleReconnect(session, session.child, throughput >= INTERRUPTED_KBPS ? throughput : null);
  }

  private forget(session: StreamingSession): void {
    if (session.watch) clearInterval(session.watch);
    session.watch = null;
    this.active.delete(session.id);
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
      this.terminateProcess(session.child);
      session.close();
      this.forget(session);
    }
  }

  stop(id: string): Promise<void> {
    const session = this.active.get(id);
    if (!session) return Promise.resolve();
    if (session.stopTask) return session.stopTask;
    session.stopTask = this.finishStopping(session);
    return session.stopTask;
  }

  private async finishStopping(session: StreamingSession): Promise<void> {
    let writeGrace: NodeJS.Timeout | undefined;
    if (!session.stopping) {
      session.stopping = true;
      session.reconnecting = false;
      this.clearStartupTimer(session);
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.retryTimer = null;
      const child = session.child;
      if (!this.isProcessAlive(child)) session.close();
      else if (child.stdin.destroyed) this.terminateProcess(child);
      else {
        // Let an in-flight write finish before closing stdin. A blocked pipe
        // must not prevent the encoder from receiving a stop.
        if (child.stdin.writableLength > 0) {
          writeGrace = setTimeout(() => {
            if (child.stdin.writableLength > 0) this.terminateProcess(child);
          }, STOP_WRITE_GRACE_MS);
        }
        try { child.stdin.end(); }
        catch { this.terminateProcess(child); }
      }
    }
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      session.closed,
      new Promise<void>((resolve) => { timeout = setTimeout(resolve, STOP_PROCESS_GRACE_MS); }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (writeGrace) clearTimeout(writeGrace);
    if (this.isProcessAlive(session.child)) this.terminateProcess(session.child);
    if (this.isProcessAlive(session.child)) {
      let killTimeout: NodeJS.Timeout | undefined;
      await Promise.race([session.closed, new Promise<void>((resolve) => { killTimeout = setTimeout(resolve, STOP_KILL_GRACE_MS); })]);
      if (killTimeout) clearTimeout(killTimeout);
    }
    this.forget(session);
    if (session.failure) this.sendStatus({ state: 'error', message: session.failure.message }, session.outputId, session);
    else this.sendStatus({ state: 'stopped' }, session.outputId, session);
  }

  reportStatus(id: string, status: StreamRuntimeStatus): void {
    const session = this.requireSession(id);
    if (status.state === 'error') {
      session.failure = new Error(status.message ?? 'The streaming service reported an error.');
      this.clearStartupTimer(session);
    }
    if (status.state === 'live' && !session.externallyLive) {
      session.externallyLive = true;
      session.notLiveMs = session.sentMs;
    }
    this.sendStatus(status.state === 'live' ? { ...status, ...this.figures(session) } : status, session.outputId, session);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.active.values()].map((session) => this.stop(session.id).catch(() => {
      this.clearStartupTimer(session);
      if (session.retryTimer) clearTimeout(session.retryTimer);
      session.child.kill();
      this.forget(session);
    })));
  }

  /** One that has never been live is still connecting for the first time. */
  private attempt(session: StreamingSession): Partial<StreamRuntimeStatus> {
    return session.statusMode === 'transport' || session.externallyLive ? { reconnectAttempt: session.retryCount } : {};
  }

  private figures(session: StreamingSession): Partial<StreamRuntimeStatus> {
    return {
      // The encoder reports an average since it started, which hides that a connection has slowed down.
      bitrateKbps: Math.round(this.throughputKbps(session)) || session.bitrateKbps, liveMs: this.liveMs(session), droppedFrames: totalDroppedFrames(session), repeatedFrames: session.repeatedFramesBase + session.repeatedFrames,
      ...(session.reducedBitrateKbps !== null ? { reducedBitrateKbps: session.reducedBitrateKbps } : {}),
    };
  }

  private liveMs(session: StreamingSession): number {
    if (session.statusMode === 'external' && !session.externallyLive) return 0;
    return session.liveMsBase + Math.max(0, session.sentMs - session.notLiveMs);
  }

  /** An encoder whose connection went silent says nothing, so nobody would hear of it before it is given up. */
  private watchSending(session: StreamingSession): void {
    if (!this.isActive(session) || session.stopping || session.failure || session.reconnecting || session.notSending) return;
    if (!session.connected || (session.statusMode === 'external' && !session.externallyLive)) return;
    if (Date.now() - session.lastSentAt < NOT_SENDING_MS) return;
    session.notSending = true;
    this.sendStatus({ state: 'live', ...this.figures(session), bitrateKbps: 0, notSending: true }, session.outputId, session);
  }

  private arguments(destination: string, settings: StreamOutputSettings): string[] {
    const protocol = new URL(destination).protocol;
    const outputFormat = protocol === 'srt:' || protocol === 'rist:' ? 'mpegts' : 'flv';
    return [
      '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:2',
      // Each destination has its own decoder and filter graph. Keep their
      // worker pools bounded so simultaneous outputs leave CPU for capture.
      // The container's header says everything there is to know, so little needs to arrive before it can start.
      '-filter_threads', '2', '-probesize', '1048576', '-analyzeduration', '100000', '-threads', '2',
      '-f', 'webm', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?',
      ...buildStreamVideoEncoderArguments(settings),
      '-af', STREAM_SOUND_FILTER,
      '-c:a', 'aac', '-b:a', String(settings.audioBitrateKbps) + 'k',
      '-ar', '48000', '-ac', '2',
      // Otherwise a server that goes silent is noticed only when the system gives up on it, minutes later.
      ...(outputFormat === 'flv' ? ['-rw_timeout', '8000000'] : []),
      '-f', outputFormat, destination,
    ];
  }

  private watchProcess(session: StreamingSession, child: OutputProcess): void {
    // Writable errors are separate from the write callback result. A child can
    // close stdin while a WriteWrap is pending, causing the callback to reject
    // and the stream to emit an asynchronous `error` event as well.
    child.stdin.on('error', () => this.scheduleReconnect(session, child));
    child.stderr.on('data', (chunk: Buffer) => {
      if (!this.isActive(session) || session.child !== child || session.failure || session.stopping || session.reconnecting) return;
      session.progressBuffer += chunk.toString('utf8');
      const lines = session.progressBuffer.split(/\r?\n/);
      session.progressBuffer = lines.pop() ?? '';
      let sawProgress = false;
      for (const line of lines) {
        const update = parseFfmpegProgressLine(line);
        if (update?.bitrateKbps !== undefined) session.bitrateKbps = update.bitrateKbps;
        if (update?.droppedFrames !== undefined) session.droppedFrames = update.droppedFrames;
        if (update?.repeatedFrames !== undefined) session.repeatedFrames = update.repeatedFrames;
        if (update?.sentBytes !== undefined) this.recordSent(session, update.sentBytes);
        if (update?.sentMs !== undefined) session.sentMs = Math.max(session.sentMs, update.sentMs);
        if (line.startsWith('progress=') && line !== 'progress=end') sawProgress = true;
        else if (line && !/^\w+=/.test(line)) session.complaints = [...session.complaints, line].slice(-MAX_COMPLAINTS);
      }
      if (sawProgress) {
        session.hasProgress = true;
        this.clearStartupTimer(session);
        this.noteSending(session);
        if (!session.notSending && (session.statusMode === 'transport' || session.externallyLive)) {
          this.sendStatus({ state: 'live', ...this.figures(session) }, session.outputId, session);
        }
      }
    });
    child.on('error', (error) => {
      session.complaints = [...session.complaints, error.message].slice(-MAX_COMPLAINTS);
      this.scheduleReconnect(session, child);
    });
    child.on('close', (code, signal) => {
      if (!this.isActive(session) || session.child !== child) return;
      if (session.stopping) {
        session.close();
        return;
      }
      // One that was killed to start again has been logged with its reason.
      if (signal !== 'SIGKILL') this.log(session, `encoder ended by itself (${signal ?? code}): ${session.complaints.join(' | ') || 'no reason given'}`);
      session.captureUnreadable = session.sendingSince === null && session.complaints.some((line) => line.includes('Error opening input'));
      this.scheduleReconnect(session, child);
    });
  }

  /** Only once the server has answered does the encoder report progress. */
  private noteSending(session: StreamingSession): void {
    const now = Date.now();
    session.sendingSince ??= now;
    if (now - session.sendingSince >= STEADY_MS) {
      session.outageSince = null;
      session.retryCount = 0;
    }
    if (session.connected) return;
    session.connected = true;
    session.lastSentAt = now;
    if (session.outageSince !== null) this.log(session, 'reconnected');
    session.onConnection?.(true);
  }

  private recordSent(session: StreamingSession, bytes: number): void {
    const at = Date.now();
    if (bytes > (session.sent.at(-1)?.bytes ?? 0)) {
      session.lastSentAt = at;
      session.notSending = false;
    }
    session.sent = [...session.sent.filter((sample) => at - sample.at <= SENT_WINDOW_MS), { at, bytes }];
  }

  /** What got through lately; 0 while that is not known. */
  private throughputKbps({ sent }: StreamingSession): number {
    const [first, last] = [sent[0], sent.at(-1)];
    if (!first || !last || last.at - first.at < 2_000 || Date.now() - last.at > 3_000) return 0;
    return (last.bytes - first.bytes) * 8 / (last.at - first.at);
  }

  /**
   * Asks for less than what just got through, though never for less than a third at once: a still picture takes little,
   * whatever the connection could carry. When that has not been enough, the picture gets smaller too, because a lower
   * bitrate alone hardly helps a computer that cannot keep up.
   */
  private reduceQuality(session: StreamingSession, throughputKbps: number): void {
    const { settings } = session;
    const target = Math.max(MIN_REDUCED_BITRATE_KBPS, settings.videoBitrateKbps / 3, Math.min(settings.videoBitrateKbps * 0.7, throughputKbps * 0.85 - settings.audioBitrateKbps));
    const scale = session.reducedBitrateKbps === null ? 1 : Math.min(1, REDUCED_LINES / Math.min(settings.width, settings.height));
    session.reducedBitrateKbps = Math.min(settings.videoBitrateKbps, Math.round(target / 50) * 50);
    session.settings = {
      ...settings, videoBitrateKbps: session.reducedBitrateKbps,
      width: Math.round(settings.width * scale / 2) * 2, height: Math.round(settings.height * scale / 2) * 2,
      // A quality target takes whatever bitrate the picture needs.
      rateControl: normalizeVideoRateControl(settings.encoder, settings.rateControl === 'quality' ? 'cbr' : settings.rateControl),
    };
    this.log(session, `could not keep up; starting again at ${session.settings.height} lines and ${session.reducedBitrateKbps} kbps`);
  }

  /** The address holds the stream key and the encoder repeats it, so neither may reach the log. */
  private log(session: StreamingSession, message: string): void {
    const { destination } = session;
    const secrets = [destination, destination.split('/').pop()!, ...destination.split(/[?&]/).slice(1).map((pair) => pair.slice(pair.indexOf('=') + 1))];
    const text = secrets.reduce((result, secret) => secret.length > 3 ? result.replaceAll(secret, '…') : result, message);
    console.warn(`[stream] ${session.outputId}: ${text}`);
  }

  /** `throughputKbps` is what got through when the output had more than that to send. */
  private scheduleReconnect(session: StreamingSession, failedChild: OutputProcess, throughputKbps: number | null = null): void {
    if (!this.isActive(session) || session.stopping || session.failure || session.child !== failedChild || session.retryTimer) return;
    session.reconnecting = true;
    if (session.sendingSince !== null && Date.now() - session.sendingSince >= RECOVERED_MS) {
      session.settings = session.fullSettings;
      session.reducedBitrateKbps = null;
    }
    if (throughputKbps !== null) this.reduceQuality(session, throughputKbps);
    session.sendingSince = null;
    session.outageSince ??= Date.now();
    if (session.hasProgress) this.clearStartupTimer(session);
    if (session.connected) {
      session.connected = false;
      session.onConnection?.(false);
      // The service may have taken the news as a reason to end the output.
      if (session.failure || session.stopping) return;
    }
    if (session.statusMode === 'external' && Date.now() - session.outageSince >= this.retryOptions.reconnectWindowMs) {
      this.failSession(session, new Error(session.externallyLive
        ? `The stream has ended. The connection was lost for ${Math.round(this.retryOptions.reconnectWindowMs / 60_000)} minutes.`
        : UNREACHABLE));
      return;
    }
    if (session.retryCount >= this.retryOptions.maxRetries) {
      this.failSession(session, new Error('The stream could not reconnect after several attempts. Check the server URL and your network connection.'));
      return;
    }

    session.retryCount += 1;
    const delay = throughputKbps !== null ? 0 : reconnectDelayMs(session.retryCount, {
      baseDelayMs: this.retryOptions.retryDelayMs,
      maxDelayMs: this.retryOptions.maxRetryDelayMs,
      jitter: this.retryOptions.retryJitter,
      random: this.retryOptions.random,
    });
    this.sendStatus({
      state: 'connecting',
      ...this.attempt(session),
      nextRetryMs: delay,
      message: throughputKbps !== null ? 'The stream fell behind. Starting again at a lower bitrate.' : `Connection lost. Reconnecting (attempt ${session.retryCount}).`,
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
      session.complaints = [];
      session.sent = [];
      session.droppedFramesBase = totalDroppedFrames(session);
      session.droppedFrames = 0;
      session.repeatedFramesBase += session.repeatedFrames;
      session.repeatedFrames = 0;
      session.liveMsBase = this.liveMs(session);
      session.sentMs = 0;
      session.notLiveMs = 0;
      session.notSending = false;
      session.captureGeneration += 1;
      session.receivedMedia = false;
      session.reconnecting = false;
      this.watchProcess(session, child);
      if (session.hasProgress) {
        // A replacement can also stall before producing its first progress record.
        session.startupTimer = setTimeout(() => {
          session.startupTimer = null;
          this.scheduleReconnect(session, child);
        }, this.retryOptions.startupTimeoutMs);
        session.startupTimer.unref?.();
      }
      // A new WebM demuxer needs the complete stream from a new recorder.
      // The renderer tags subsequent chunks so late data from the old recorder is ignored.
      this.sendStatus({
        state: 'connecting',
        ...this.attempt(session),
        captureGeneration: session.captureGeneration,
        ...(session.captureUnreadable ? { captureUnreadable: true as const } : {}),
        message: 'Restarting stream capture.',
      }, session.outputId, session);
    }, delay);
    if (this.isProcessAlive(failedChild)) this.terminateProcess(failedChild);
  }

  private markDataLoss(session: StreamingSession): void {
    if (session.dataLost || session.failure || session.stopping || !this.isActive(session)) return;
    session.dataLost = true;
    if (!session.reconnecting) return;
    this.sendStatus({
      state: 'connecting',
      ...(session.retryCount > 0 ? this.attempt(session) : {}),
      message: 'Video sent during reconnection was discarded.',
    }, session.outputId, session);
  }

  private failSession(session: StreamingSession, error: Error): void {
    session.failure = error;
    session.reconnecting = false;
    this.log(session, error.message);
    this.clearStartupTimer(session);
    if (session.retryTimer) clearTimeout(session.retryTimer);
    session.retryTimer = null;
    this.sendStatus({ state: 'error', message: error.message }, session.outputId, session);
    if (this.isProcessAlive(session.child)) this.terminateProcess(session.child);
    session.close();
  }

  private failStartup(session: StreamingSession): void {
    session.startupTimer = null;
    if (!this.isActive(session) || session.stopping || session.failure) return;
    const message = session.retryCount > 0 ? UNREACHABLE
      : !session.receivedMedia ? 'No media reached the streaming encoder. Check the program output and try again.'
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
      let settled = false;
      const finish = (error?: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        child.stdin.off('close', onClose);
        child.stdin.off('error', onError);
        child.off('close', onClose);
        if (error) reject(error);
        else resolve();
      };
      const onClose = () => finish(new Error('The stream output is no longer accepting media.'));
      const onError = (error: Error) => finish(error);
      const timeout = setTimeout(() => {
        finish(new Error('The streaming encoder stopped accepting media.'));
        this.terminateProcess(child);
      }, WRITE_TIMEOUT_MS);
      child.stdin.once('close', onClose);
      child.stdin.once('error', onError);
      child.once('close', onClose);
      try { child.stdin.write(bytes, finish); }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    });
  }

  private isProcessAlive(child: OutputProcess): boolean {
    return child.exitCode === null && child.signalCode === null;
  }

  private terminateProcess(child: OutputProcess): void {
    // stdin can already be destroyed while the encoder is still running.
    try { child.stdin.destroy(); } catch { /* The pipe may already be closed. */ }
    if (this.isProcessAlive(child)) {
      try { child.kill('SIGKILL'); } catch { /* The encoder may already have exited. */ }
    }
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
    const rate = session && status.state !== 'stopped' ? { frameRate: session.settings.frameRate } : {};
    if (contents && !contents.isDestroyed()) contents.send('stream:output-status', { ...status, ...dataLoss, ...rate, outputId });
  }
}
