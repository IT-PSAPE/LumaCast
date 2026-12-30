import { spawn, type ChildProcessByStdio, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, setPriority } from 'node:os';
import type { WebContents } from 'electron';
import type { Readable, Writable } from 'node:stream';
import { normalizeVideoRateControl, youtubeStreamSettings, type StreamOutputSettings, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { bundledMediaEnginePath } from './media-engine-path';
import { buildStreamVideoEncoderArguments } from './output-encoder';
import { parseFfmpegProgressLine, type FfmpegProgressUpdate } from './ffmpeg-progress';
import { reconnectDelayMs } from './reconnect-policy';
import { StreamBacklog } from './stream-backlog';

type Encoder = ChildProcessByStdio<Writable, Readable, Readable>;
type Sender = ChildProcessByStdio<Writable, null, Readable>;
type OutputProcess = Encoder | Sender;
export type StreamOutputStatusMode = 'transport' | 'external';
/** Called each time the output connects to its server and each time it loses it. */
export type StreamConnectionListener = (connected: boolean) => void;

interface StreamingSession {
  id: string;
  outputId: string;
  statusMode: StreamOutputStatusMode;
  destination: string;
  /** What the encoder makes now, and what was asked for. */
  settings: StreamOutputSettings;
  fullSettings: StreamOutputSettings;
  reduced: Pick<StreamRuntimeStatus, 'reducedBitrateKbps' | 'reducedFor'>;
  closed: Promise<void>;
  close: () => void;
  stopping: boolean;
  stopTask: Promise<void> | null;
  failure: Error | null;
  /** Between the encoder and the sender, so that neither waits for the other. */
  backlog: StreamBacklog;

  encoder: Encoder;
  /** The renderer has encoded the video for the service, so only the sound still needs it. */
  encoded: boolean;
  /** From the end of one encoder to the start of the next. */
  encoderLost: boolean;
  encoderTimer: NodeJS.Timeout | null;
  /** Encoders in a row that did not last. */
  encoderFailures: number;
  encoderSince: number;
  /** When this encoder first made something. */
  encodingSince: number | null;
  /** Since when it has been given media without making anything. */
  unansweredSince: number | null;
  captureGeneration: number;
  receivedMedia: boolean;
  /** The last encoder could make nothing of what the recorder gave it. */
  captureUnreadable: boolean;
  /** Dropped frames reported by the current encoder, and by those before it. */
  droppedFrames: number;
  droppedFramesBase: number;
  repeatedFrames: number;
  repeatedFramesBase: number;
  /** Sticky once media was discarded. */
  dataLost: boolean;

  sender: Sender | null;
  /** Which encoder's work the sender carries. */
  senderSerial: number;
  senderTimer: NodeJS.Timeout | null;
  /** The sender still has to take what it was given last. */
  senderFull: boolean;
  onConnection?: StreamConnectionListener;
  /** The server has accepted the output's media since the last disconnect. */
  connected: boolean;
  /** When the current sender started sending. */
  sendingSince: number | null;
  /** When the output lost its connection, until a new one has lasted a while. */
  outageSince: number | null;
  retryCount: number;
  bitrateKbps: number;
  /** What the sender had sent at each report of the last few seconds. */
  sent: { at: number; bytes: number }[];
  /** How far behind the output was at each check of the last few seconds. */
  behind: number[];
  /** Checks in a row that found the connection too slow. */
  slowChecks: number;
  /** Where in the programme the sender began, and how far the service has it. */
  sentFrom: number;
  sentUntil: number;
  lastSentAt: number;
  notSending: boolean;

  externallyLive: boolean;
  /** Where in the programme the output went live, not counting what was lost before. */
  liveFrom: number;
  hasProgress: boolean;
  startupTimer: NodeJS.Timeout | null;
  watch: NodeJS.Timeout | null;
  /** The encoder's and the sender's last complaints, for the log. */
  complaints: string[];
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
/** An encoder that takes media and makes nothing of it for this long is stuck. */
const STUCK_MS = 4_000;
const ENCODER_START_MS = 15_000;
/** Given up sooner than FFmpeg does, which waits this long for each of several things in turn. */
const SILENT_MS = 10_000;
/** How far back the sending rate is measured. */
const SENT_WINDOW_MS = 8_000;
const RECENT_MS = 4_000;
const MIN_REDUCED_BITRATE_KBPS = 500;
/** With less than this getting through, the connection is interrupted rather than slow. */
const INTERRUPTED_KBPS = 300;
const REDUCED_LINES = 720;
/** An output that ran this long starts again at full quality: what slowed it down is probably over. */
const RECOVERED_MS = 5 * 60_000;
const MAX_COMPLAINTS = 4;
const MIN_SEND_BUFFER_BYTES = 128 * 1024;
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
/** What is still waiting when an output ends gets this long to arrive. */
const STOP_SEND_GRACE_MS = 20_000;
const STOP_UNCONNECTED_GRACE_MS = 3_000;
/** Farther behind than this without catching up, the connection is too slow for the bitrate. */
const SLOW_BEHIND_MS = 15_000;
/** Gaining less than this in five seconds, it would take too long to catch up. */
const CATCHING_UP_MS = 250;
const SLOW_CHECKS = 5;
/** Less than this is what the encoder and the network always hold. */
const BEHIND_MS = 4_000;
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

/** The app raises its own processes while it is live, and one that encodes or sends must not come after them. */
const spawnFirst = ((command: string, args: string[], options: SpawnOptions) => {
  const child = spawn(command, args, options);
  if (child.pid) try { setPriority(child.pid, constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* It has ended, or the system does not allow it. */ }
  return child;
}) as typeof spawn;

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
    private readonly spawnProcess: typeof spawn = spawnFirst,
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
    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    const session: StreamingSession = {
      id: randomUUID(), outputId, statusMode, destination, settings, fullSettings: settings, reduced: {}, closed, close, stopping: false, stopTask: null, failure: null,
      backlog: new StreamBacklog(),
      encoder: this.spawnEncoder(settings, false), encoded: false, encoderLost: false, encoderTimer: null, encoderFailures: 0, encoderSince: Date.now(), encodingSince: null, unansweredSince: null, captureGeneration: 0, receivedMedia: false, captureUnreadable: false,
      droppedFrames: 0, droppedFramesBase: 0, repeatedFrames: 0, repeatedFramesBase: 0, dataLost: false,
      sender: null, senderSerial: 0, senderTimer: null, senderFull: false, onConnection, connected: false, sendingSince: null, outageSince: null, retryCount: 0,
      bitrateKbps: 0, sent: [], behind: [], slowChecks: 0, sentFrom: 0, sentUntil: 0, lastSentAt: 0, notSending: false,
      externallyLive: false, liveFrom: 0, hasProgress: false, startupTimer: null, watch: null, complaints: [],
    };
    this.active.set(session.id, session);
    session.watch = setInterval(() => this.check(session), 1_000);
    session.watch.unref?.();
    session.startupTimer = setTimeout(() => this.failStartup(session), this.retryOptions.startupTimeoutMs);
    session.startupTimer.unref?.();
    this.sendStatus({ state: 'connecting' }, session.outputId, session);
    this.watchEncoder(session, session.encoder);
    return session.id;
  }

  async write(id: string, value: unknown, captureGeneration: unknown = 0, encoded = false): Promise<void> {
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
    if (captureGeneration !== session.captureGeneration || session.encoderLost) {
      session.dataLost = true;
      return;
    }
    if (encoded !== session.encoded && !session.receivedMedia) this.matchCapture(session, encoded);
    const { encoder } = session;
    if (!this.isProcessAlive(encoder) || encoder.stdin.destroyed) {
      this.loseEncoder(session, encoder);
      if (session.failure) throw session.failure;
      return;
    }

    session.receivedMedia = true;
    session.unansweredSince ??= Date.now();
    try {
      await this.writeTo(encoder, bytes);
    } catch {
      if (session.stopping) return;
      this.loseEncoder(session, encoder);
    }
    if (session.failure) throw session.failure;
  }

  /** The first piece of a capture says what it is, and the encoder that waits for it may expect the other kind. */
  private matchCapture(session: StreamingSession, encoded: boolean): void {
    const waiting = session.encoder;
    session.encoder = this.spawnEncoder(session.settings, encoded);
    session.encoded = encoded;
    this.terminateProcess(waiting);
    session.encoderSince = Date.now();
    this.watchEncoder(session, session.encoder);
  }

  /**
   * Starts the encoder again with a new capture, because the recorder failed or, when `behind`, because media came
   * faster than this computer could encode it. The network cannot be the reason: the encoder never waits for it.
   */
  restart(id: string, captureGeneration: unknown, behind = false): void {
    const session = this.requireSession(id);
    if (session.failure) throw session.failure;
    // The renderer may ask again before it hears of the encoder that is already on its way.
    if (session.stopping || session.encoderLost || captureGeneration !== session.captureGeneration) return;
    this.loseEncoder(session, session.encoder, behind ? 'computer' : undefined);
  }

  /** Whether the service still takes what the output sends. */
  isConnected(id: string): boolean {
    return this.active.get(id)?.connected ?? false;
  }

  private forget(session: StreamingSession): void {
    this.clearTimers(session);
    this.active.delete(session.id);
  }

  /** Number of stream outputs that have not finished stopping. */
  get activeCount(): number {
    return this.active.size;
  }

  /** Synchronous last resort for abnormal exit: kills every process and clears timers. */
  killAll(): void {
    for (const session of this.active.values()) {
      session.stopping = true;
      this.terminateAll(session);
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
      this.clearTimers(session);
      const { encoder } = session;
      if (!this.isProcessAlive(encoder)) session.backlog.end();
      else if (encoder.stdin.destroyed) this.terminateProcess(encoder);
      else {
        // Let an in-flight write finish before closing stdin. A blocked pipe
        // must not prevent the encoder from receiving a stop.
        if (encoder.stdin.writableLength > 0) {
          writeGrace = setTimeout(() => {
            if (encoder.stdin.writableLength > 0) this.terminateProcess(encoder);
          }, STOP_WRITE_GRACE_MS);
        }
        try { encoder.stdin.end(); }
        catch { this.terminateProcess(encoder); }
      }
      // Without a connection nobody waits for one only to send the end.
      if (!session.sender) this.finishSending(session);
      else this.pump(session);
    }
    if (this.isProcessAlive(session.encoder)) await this.within(STOP_PROCESS_GRACE_MS, this.gone(session.encoder));
    if (writeGrace) clearTimeout(writeGrace);
    if (this.isProcessAlive(session.encoder)) {
      this.terminateProcess(session.encoder);
      session.backlog.end();
      this.pump(session);
    }
    await this.within(session.connected ? STOP_SEND_GRACE_MS : STOP_UNCONNECTED_GRACE_MS, session.closed);
    const processes = [session.encoder, session.sender].filter((child): child is OutputProcess => child !== null && this.isProcessAlive(child));
    this.terminateAll(session);
    await this.within(STOP_KILL_GRACE_MS, Promise.all(processes.map((child) => this.gone(child))));
    this.forget(session);
    if (session.failure) this.sendStatus({ state: 'error', message: session.failure.message }, session.outputId, session);
    else this.sendStatus({ state: 'stopped' }, session.outputId, session);
  }

  private async within(ms: number, task: Promise<unknown>): Promise<void> {
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([task, new Promise<void>((resolve) => { timeout = setTimeout(resolve, ms); })]);
    clearTimeout(timeout);
  }

  private gone(child: OutputProcess): Promise<void> {
    return this.isProcessAlive(child) ? new Promise((resolve) => { child.once('close', () => resolve()); }) : Promise.resolve();
  }

  /** The last sender is done, or there will be none. */
  private finishSending(session: StreamingSession): void {
    if (session.sender) this.terminateProcess(session.sender);
    session.sender = null;
    session.close();
  }

  reportStatus(id: string, status: StreamRuntimeStatus): void {
    const session = this.requireSession(id);
    if (status.state === 'error') {
      session.failure = new Error(status.message ?? 'The streaming service reported an error.');
      this.clearStartupTimer(session);
    }
    if (status.state === 'live' && !session.externallyLive) {
      session.externallyLive = true;
      session.liveFrom = session.sentUntil - session.backlog.lostMs;
    }
    this.sendStatus(status.state === 'live' ? { ...status, ...this.figures(session) } : status, session.outputId, session);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.active.values()].map((session) => this.stop(session.id).catch(() => {
      this.terminateAll(session);
      this.forget(session);
    })));
  }

  private isLive(session: StreamingSession): boolean {
    return session.statusMode === 'transport' || session.externallyLive;
  }

  /** One that has never been live is still connecting for the first time. */
  private attempt(session: StreamingSession): Partial<StreamRuntimeStatus> {
    return this.isLive(session) ? { reconnectAttempt: session.retryCount } : {};
  }

  private figures(session: StreamingSession): Partial<StreamRuntimeStatus> {
    const { behindMs } = session.backlog;
    return {
      // The sender reports an average since it started, which hides that a connection has slowed down.
      bitrateKbps: Math.round(this.throughputKbps(session)) || session.bitrateKbps, liveMs: this.liveMs(session),
      droppedFrames: session.droppedFramesBase + session.droppedFrames, repeatedFrames: session.repeatedFramesBase + session.repeatedFrames,
      ...(behindMs > BEHIND_MS ? { behindMs } : {}),
      ...session.reduced,
    };
  }

  private liveMs(session: StreamingSession): number {
    return this.isLive(session) ? Math.max(0, session.sentUntil - session.liveFrom - session.backlog.lostMs) : 0;
  }

  private check(session: StreamingSession): void {
    if (!this.isActive(session) || session.stopping || session.failure) return;
    this.noticeSlowConnection(session);
    if (session.encodingSince !== null && !session.encoderLost && Date.now() - session.encodingSince >= STEADY_MS) session.encoderFailures = 0;
    // One that has made nothing yet may still be starting. The very first has the output's own deadline.
    const makesNothing = session.encodingSince !== null ? session.unansweredSince !== null && Date.now() - session.unansweredSince >= STUCK_MS
      : session.captureGeneration > 0 && Date.now() - session.encoderSince >= ENCODER_START_MS;
    if (makesNothing && !session.encoderLost) {
      this.log(session, 'the encoder makes nothing; starting another');
      this.loseEncoder(session, session.encoder);
    }
    if (session.sender && session.connected && session.backlog.behindMs > BEHIND_MS && Date.now() - session.lastSentAt >= SILENT_MS) {
      this.log(session, 'the server takes nothing any more; connecting again');
      this.loseSender(session, session.sender);
      return;
    }
    // A sender whose connection went silent says nothing, so nobody would hear of it before it is given up.
    if (session.notSending || !session.connected || !this.isLive(session) || Date.now() - session.lastSentAt < NOT_SENDING_MS) return;
    session.notSending = true;
    this.sendStatus({ state: 'live', ...this.figures(session), bitrateKbps: 0, notSending: true }, session.outputId, session);
  }

  /** Asks for less when the connection has been too slow for several checks in a row. */
  private noticeSlowConnection(session: StreamingSession): void {
    const steady = session.sendingSince !== null && Date.now() - session.sendingSince >= STEADY_MS;
    // What an earlier encoder made at a higher bitrate says nothing about this one.
    if (!steady || !session.backlog.current || session.encoderLost) { session.behind = []; session.slowChecks = 0; return; }
    session.behind = [...session.behind, session.backlog.behindMs].slice(-STEADY_MS / 1_000);
    session.slowChecks = this.isTooSlow(session) ? session.slowChecks + 1 : 0;
    if (session.slowChecks >= SLOW_CHECKS) this.loseEncoder(session, session.encoder, 'connection');
  }

  /** Behind after an outage is normal, as long as it catches up. */
  private isTooSlow(session: StreamingSession): boolean {
    const { behind, backlog } = session;
    if (behind.length * 1_000 < STEADY_MS || backlog.behindMs < SLOW_BEHIND_MS) return false;
    // A slow connection is reported in bursts, so one figure says little.
    const half = behind.length / 2;
    const sum = (samples: number[]) => samples.reduce((total, ms) => total + ms, 0);
    const catchingUp = sum(behind.slice(half)) < sum(behind.slice(0, half)) - CATCHING_UP_MS * half;
    return !catchingUp && this.throughputKbps(session, RECENT_MS) >= INTERRUPTED_KBPS;
  }

  private spawnEncoder(settings: StreamOutputSettings, encoded: boolean): Encoder {
    return this.spawnProcess(bundledMediaEnginePath(), [
      '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:2',
      // Each destination has its own decoder and filter graph. Keep their
      // worker pools bounded so simultaneous outputs leave CPU for capture.
      // The container's header says everything there is to know, so little needs to arrive before it can start.
      '-filter_threads', '2', '-probesize', '1048576', '-analyzeduration', '100000', '-threads', '2',
      '-f', 'webm', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a:0?',
      ...(encoded ? ['-c:v', 'copy'] : buildStreamVideoEncoderArguments(settings)),
      '-af', STREAM_SOUND_FILTER,
      '-c:a', 'aac', '-b:a', String(settings.audioBitrateKbps) + 'k',
      '-ar', '48000', '-ac', '2',
      '-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', 'pipe:1',
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }) as Encoder;
  }

  private spawnSender({ destination, settings }: StreamingSession): Sender {
    const protocol = new URL(destination).protocol;
    const outputFormat = protocol === 'srt:' || protocol === 'rist:' ? 'mpegts' : 'flv';
    return this.spawnProcess(bundledMediaEnginePath(), [
      '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:2',
      '-probesize', '32768', '-analyzeduration', '0', '-f', 'flv', '-i', 'pipe:0',
      '-map', '0', '-c', 'copy',
      // Otherwise a server that goes silent is noticed only when the system gives up on it, minutes later.
      // What waits in the system's buffer counts as sent and is lost with the connection, so it holds half a second.
      ...(outputFormat === 'flv' ? ['-rw_timeout', '8000000', '-send_buffer_size', String(Math.max(MIN_SEND_BUFFER_BYTES, Math.round(settings.videoBitrateKbps * 1000 / 16)))] : []),
      '-f', outputFormat, destination,
    ], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }) as Sender;
  }

  /** Reads a process's reports line by line; what is not a figure is a complaint. */
  private readReports(session: StreamingSession, child: OutputProcess, take: (update: FfmpegProgressUpdate) => void, onReport: () => void): void {
    let rest = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (!this.isActive(session) || (session.encoder !== child && session.sender !== child)) return;
      const lines = (rest + chunk.toString('utf8')).split(/\r?\n/);
      rest = lines.pop() ?? '';
      let reported = false;
      for (const line of lines) {
        const update = parseFfmpegProgressLine(line);
        if (update) take(update);
        else if (line.startsWith('progress=') && line !== 'progress=end') reported = true;
        else if (line && !/^\w+=/.test(line)) session.complaints = [...session.complaints, line].slice(-MAX_COMPLAINTS);
      }
      if (reported && !session.failure && !session.stopping) onReport();
    });
  }

  private watchEncoder(session: StreamingSession, encoder: Encoder): void {
    session.backlog.begin();
    // Writable errors are separate from the write callback result. A child can
    // close stdin while a WriteWrap is pending, causing the callback to reject
    // and the stream to emit an asynchronous `error` event as well.
    encoder.stdin.on('error', () => this.loseEncoder(session, encoder));
    encoder.stdout.on('data', (chunk: Buffer) => {
      if (!this.isActive(session) || session.encoder !== encoder || session.encoderLost) return;
      session.encodingSince ??= Date.now();
      session.unansweredSince = null;
      session.backlog.push(chunk);
      this.pump(session);
    });
    this.readReports(session, encoder, (update) => {
      if (update.droppedFrames !== undefined) session.droppedFrames = update.droppedFrames;
      if (update.repeatedFrames !== undefined) session.repeatedFrames = update.repeatedFrames;
    }, () => undefined);
    encoder.on('error', (error) => {
      session.complaints = [...session.complaints, error.message].slice(-MAX_COMPLAINTS);
      this.loseEncoder(session, encoder);
    });
    encoder.on('close', (code, signal) => {
      if (!this.isActive(session) || session.encoder !== encoder) return;
      if (session.stopping) {
        session.backlog.end();
        this.pump(session);
        return;
      }
      if (session.encoderLost) return;
      // One that was killed to start again has been logged with its reason.
      if (signal !== 'SIGKILL') this.log(session, `encoder ended by itself (${signal ?? code}): ${session.complaints.join(' | ') || 'no reason given'}`);
      session.captureUnreadable = session.encodingSince === null && session.complaints.some((line) => line.includes('Error opening input'));
      this.loseEncoder(session, encoder);
    });
  }

  /** Gives the sender what it can take, and starts one when there is something to send. */
  private pump(session: StreamingSession): void {
    const { backlog, sender } = session;
    if (session.failure) return;
    if (!sender) {
      if (session.stopping && (backlog.exhausted || !session.connected)) this.finishSending(session);
      else if (backlog.ready && !session.senderTimer) this.startSender(session);
      return;
    }
    if (backlog.serial !== session.senderSerial) {
      // Its connection was so slow that its work was given up.
      this.loseSender(session, sender);
      return;
    }
    while (!session.senderFull && !sender.stdin.destroyed && !sender.stdin.writableEnded) {
      const bytes = backlog.take();
      if (!bytes) break;
      if (!sender.stdin.write(bytes)) {
        session.senderFull = true;
        sender.stdin.once('drain', () => {
          if (session.sender !== sender) return;
          session.senderFull = false;
          this.pump(session);
        });
      }
    }
    if (backlog.exhausted && !sender.stdin.writableEnded) sender.stdin.end();
  }

  private startSender(session: StreamingSession): void {
    const { backlog } = session;
    if (!session.hasProgress) backlog.skipToNewest();
    let sender: Sender;
    try { sender = this.spawnSender(session); }
    catch (error) {
      this.log(session, `the sender could not start: ${String(error)}`);
      this.retrySender(session);
      return;
    }
    session.sender = sender;
    session.senderSerial = backlog.serial;
    session.senderFull = false;
    session.lastSentAt = Date.now();
    session.sent = [];
    session.bitrateKbps = 0;
    const { setup, from } = backlog.open();
    session.sentFrom = from;
    if (session.hasProgress) {
      // A replacement can also stall before it sends anything.
      this.clearStartupTimer(session);
      session.startupTimer = setTimeout(() => {
        session.startupTimer = null;
        this.loseSender(session, sender);
      }, this.retryOptions.startupTimeoutMs);
      session.startupTimer.unref?.();
    }
    // It closes with its reason right after.
    sender.stdin.on('error', () => undefined);
    this.readReports(session, sender, (update) => {
      if (update.bitrateKbps !== undefined) session.bitrateKbps = update.bitrateKbps;
      if (update.sentBytes !== undefined) this.recordSent(session, update.sentBytes);
      if (update.sentMs !== undefined) {
        session.sentUntil = Math.max(session.sentUntil, session.sentFrom + update.sentMs);
        backlog.confirm(session.sentUntil);
      }
    }, () => {
      session.hasProgress = true;
      this.clearStartupTimer(session);
      this.noteSending(session);
      if (!session.notSending && this.isLive(session)) this.sendStatus({ state: 'live', ...this.figures(session) }, session.outputId, session);
    });
    sender.on('error', (error) => {
      session.complaints = [...session.complaints, error.message].slice(-MAX_COMPLAINTS);
      this.loseSender(session, sender);
    });
    sender.on('close', (code, signal) => {
      if (!this.isActive(session) || session.sender !== sender) return;
      if (code === 0 && sender.stdin.writableEnded) {
        backlog.close();
        session.sender = null;
        session.sendingSince = null;
        this.pump(session);
        return;
      }
      if (signal !== 'SIGKILL') this.log(session, `connection ended (${signal ?? code}): ${session.complaints.join(' | ') || 'no reason given'}`);
      this.loseSender(session, sender);
    });
    sender.stdin.write(setup);
    this.pump(session);
  }

  /** Only once the server has answered does the sender report progress. */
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
    if (session.outageSince !== null) this.log(session, `reconnected, ${Math.round(session.backlog.behindMs / 1000)} s behind`);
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
  private throughputKbps(session: StreamingSession, lastMs = SENT_WINDOW_MS): number {
    const sent = session.sent.filter(({ at }) => Date.now() - at <= lastMs);
    const [first, last] = [sent[0], sent.at(-1)];
    if (!first || !last || last.at - first.at < 2_000 || Date.now() - last.at > 3_000) return 0;
    return (last.bytes - first.bytes) * 8 / (last.at - first.at);
  }

  /**
   * For a slow connection, asks for less than what just got through, though never for less than a third at once: a still
   * picture takes little, whatever the connection could carry. A lower bitrate hardly helps a computer that cannot keep
   * up, so that gets a smaller picture.
   */
  private reduceQuality(session: StreamingSession, reason: 'connection' | 'computer'): void {
    const { settings } = session;
    const [asked, again] = [settings.videoBitrateKbps, session.reduced.reducedBitrateKbps !== undefined];
    const carried = this.throughputKbps(session);
    const target = Math.max(MIN_REDUCED_BITRATE_KBPS, asked / 3, Math.min(asked * 0.7, reason === 'connection' ? carried * 0.85 - settings.audioBitrateKbps : Infinity));
    const scale = reason === 'computer' || again ? Math.min(1, REDUCED_LINES / Math.min(settings.width, settings.height)) : 1;
    const videoBitrateKbps = Math.min(asked, Math.round(target / 50) * 50);
    session.reduced = { reducedBitrateKbps: videoBitrateKbps, reducedFor: reason };
    session.settings = {
      ...settings, videoBitrateKbps,
      width: Math.round(settings.width * scale / 2) * 2, height: Math.round(settings.height * scale / 2) * 2,
      // A quality target takes whatever bitrate the picture needs.
      rateControl: normalizeVideoRateControl(settings.encoder, settings.rateControl === 'quality' ? 'cbr' : settings.rateControl),
    };
    this.log(session, `the ${reason} could not keep up (${asked} kbps asked, ${Math.round(carried)} kbps sent, ${Math.round(session.backlog.behindMs / 1000)} s behind); going on at ${session.settings.height} lines and ${videoBitrateKbps} kbps`);
  }

  /** The address holds the stream key and the encoder repeats it, so neither may reach the log. */
  private log(session: StreamingSession, message: string): void {
    const { destination } = session;
    const secrets = [destination, destination.split('/').pop()!, ...destination.split(/[?&]/).slice(1).map((pair) => pair.slice(pair.indexOf('=') + 1))];
    const text = secrets.reduce((result, secret) => secret.length > 3 ? result.replaceAll(secret, '…') : result, message);
    console.warn(`[stream] ${session.outputId}: ${text}`);
  }

  /** Ends an output that has been without a connection, or an encoder, for too long. */
  private givesUp(session: StreamingSession, attempts: number): boolean {
    session.outageSince ??= Date.now();
    if (session.statusMode === 'external' && Date.now() - session.outageSince >= this.retryOptions.reconnectWindowMs) {
      const minutes = Math.round(this.retryOptions.reconnectWindowMs / 60_000);
      const encoderFails = session.connected || session.encoderFailures > 1;
      this.failSession(session, new Error(session.externallyLive
        ? `The stream has ended. ${encoderFails ? 'The encoder kept failing' : 'The connection was lost'} for ${minutes} minutes.`
        : encoderFails ? 'The streaming encoder keeps failing. Choose another encoder and try again.' : UNREACHABLE));
      return true;
    }
    if (attempts < this.retryOptions.maxRetries) return false;
    this.failSession(session, new Error('The stream could not reconnect after several attempts. Check the server URL and your network connection.'));
    return true;
  }

  private retryDelay(attempt: number): number {
    return reconnectDelayMs(attempt, {
      baseDelayMs: this.retryOptions.retryDelayMs, maxDelayMs: this.retryOptions.maxRetryDelayMs,
      jitter: this.retryOptions.retryJitter, random: this.retryOptions.random,
    });
  }

  /** The connection failed. What the encoder makes meanwhile waits for the next one, which starts just before the break. */
  private loseSender(session: StreamingSession, sender: Sender): void {
    if (!this.isActive(session) || session.sender !== sender) return;
    session.sender = null;
    session.sendingSince = null;
    session.behind = [];
    session.complaints = [];
    if (this.isProcessAlive(sender)) this.terminateProcess(sender);
    if (session.failure) return;
    if (session.stopping) { this.finishSending(session); return; }
    if (session.hasProgress) this.clearStartupTimer(session);
    if (session.connected) {
      session.connected = false;
      session.onConnection?.(false);
      // The service may have taken the news as a reason to end the output.
      if (session.failure || session.stopping) return;
    }
    this.retrySender(session);
  }

  private retrySender(session: StreamingSession): void {
    if (this.givesUp(session, session.retryCount)) return;
    session.retryCount += 1;
    const delay = this.retryDelay(session.retryCount);
    this.sendStatus({
      state: 'connecting', ...this.attempt(session), nextRetryMs: delay,
      message: `Connection lost. Reconnecting (attempt ${session.retryCount}).`,
    }, session.outputId, session);
    session.senderTimer = setTimeout(() => {
      session.senderTimer = null;
      if (this.isActive(session) && !session.stopping) this.pump(session);
    }, delay);
  }

  /** The encoder failed or has to change. The sender goes on with what there is while a new one starts. */
  private loseEncoder(session: StreamingSession, encoder: Encoder, reason?: 'connection' | 'computer'): void {
    if (!this.isActive(session) || session.stopping || session.failure || session.encoder !== encoder || session.encoderLost) return;
    const ranFor = session.encodingSince === null ? 0 : Date.now() - session.encodingSince;
    session.encoderLost = true;
    session.dataLost = true;
    session.backlog.end();
    if (this.isProcessAlive(encoder)) this.terminateProcess(encoder);
    this.pump(session);
    if (ranFor >= STEADY_MS) session.encoderFailures = 0;
    if (ranFor < STEADY_MS && !reason && this.givesUp(session, session.encoderFailures)) return;
    if (ranFor >= RECOVERED_MS && !reason) { session.settings = session.fullSettings; session.reduced = {}; }
    if (reason) this.reduceQuality(session, reason);
    // One that ran well is replaced at once: every moment without an encoder is missing from the stream.
    this.replaceEncoder(session, ranFor >= STEADY_MS || reason ? 0 : this.retryDelay(session.encoderFailures += 1));
  }

  private replaceEncoder(session: StreamingSession, delay: number): void {
    session.encoderTimer = setTimeout(() => {
      session.encoderTimer = null;
      if (!this.isActive(session) || session.stopping || session.failure) return;
      try { session.encoder = this.spawnEncoder(session.settings, session.encoded); }
      catch (error) {
        this.log(session, `the encoder could not start: ${String(error)}`);
        if (!this.givesUp(session, session.encoderFailures)) this.replaceEncoder(session, this.retryDelay(session.encoderFailures += 1));
        return;
      }
      session.encoderSince = Date.now();
      session.droppedFramesBase += session.droppedFrames;
      session.droppedFrames = 0;
      session.repeatedFramesBase += session.repeatedFrames;
      session.repeatedFrames = 0;
      session.complaints = [];
      session.encoderLost = false;
      session.encodingSince = null;
      session.unansweredSince = null;
      session.captureGeneration += 1;
      session.receivedMedia = false;
      this.watchEncoder(session, session.encoder);
      // A new WebM demuxer needs the complete stream from a new recorder.
      // The renderer tags subsequent chunks so late data from the old recorder is ignored.
      // One that fails again and again leaves viewers with nothing.
      const live = session.connected && this.isLive(session) && session.encoderFailures < 2;
      this.sendStatus({
        ...(live ? { state: 'live', ...this.figures(session), ...(session.notSending ? { notSending: true as const } : {}) } : {
          state: 'connecting', message: 'Restarting stream capture.',
          // Reconnecting, whichever half of it fails now, unless it has yet to connect for the first time.
          ...((session.hasProgress || session.retryCount > 0) && this.isLive(session) ? { reconnectAttempt: Math.max(session.retryCount, session.encoderFailures) } : {}),
        }),
        captureGeneration: session.captureGeneration, captureSettings: session.settings,
        // Copying video that somehow cannot be sent would fail the same way each time.
        ...(session.captureUnreadable || (session.encoded && session.encoderFailures >= 2) ? { captureUnreadable: true as const } : {}),
      }, session.outputId, session);
    }, delay);
  }

  private failSession(session: StreamingSession, error: Error): void {
    session.failure = error;
    this.log(session, error.message);
    this.clearTimers(session);
    this.sendStatus({ state: 'error', message: error.message }, session.outputId, session);
    this.terminateAll(session);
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

  private clearTimers(session: StreamingSession): void {
    this.clearStartupTimer(session);
    if (session.senderTimer) clearTimeout(session.senderTimer);
    if (session.encoderTimer) clearTimeout(session.encoderTimer);
    if (session.watch) clearInterval(session.watch);
    session.senderTimer = null;
    session.encoderTimer = null;
    session.watch = null;
  }

  private terminateAll(session: StreamingSession): void {
    this.terminateProcess(session.encoder);
    if (session.sender) this.terminateProcess(session.sender);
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
