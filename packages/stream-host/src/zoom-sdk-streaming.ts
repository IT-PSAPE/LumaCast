import { MessageChannelMain, app, type MessagePortMain, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { StreamOutputSettings, StreamRuntimeStatus } from '@lumacast/stream-model';
import { IPC_CHANNELS } from '@lumacast/stream-model';
import { ZoomLiveService } from './zoom-live';

interface ZoomSdkResult { ok: boolean; message: string }
interface ZoomSdkEvent { state: string; message: string }
type SpotlightStatus = 'applied' | 'waiting-for-video' | 'waiting-for-participants' | 'no-privilege' | 'limit-reached' | 'failed';
interface ZoomSdkAddon {
  initialize(publicAppKey: string, onEvent: (event: ZoomSdkEvent) => void): ZoomSdkResult;
  startMeeting(meetingNumber: string, zak: string, zoomUserId: string, displayName: string): ZoomSdkResult;
  startProductionStudio(width: number, height: number): ZoomSdkResult;
  spotlightProductionFeed(): SpotlightStatus;
  sendVideoFrame(data: Buffer, width: number, height: number): ZoomSdkResult;
  sendAudioFrame(data: Buffer, sampleRate: number, channels: number): ZoomSdkResult;
  stop(): void;
}

interface ZoomMediaMessage {
  type?: unknown;
  data?: unknown;
  width?: unknown;
  height?: unknown;
  sampleRate?: unknown;
  channels?: unknown;
}

interface ZoomSession {
  id: string;
  meetingId: string;
  settings: StreamOutputSettings;
  port: MessagePortMain;
  addon: ZoomSdkAddon;
  stopping: boolean;
  meetingStarted: boolean;
  studioRequested: boolean;
  liveStatus?: StreamRuntimeStatus;
  spotlightRetry?: ReturnType<typeof setTimeout>;
}

const MAX_VIDEO_PIXELS = 3840 * 2160;
const MAX_PCM_BYTES = 3840;
const START_TIMEOUT_MS = 25_000;

// Release the start reservation even if a credential lookup ignores abort.
function waitForZoomStart<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener('abort', onAbort); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    task.then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, (error: unknown) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    if (signal.aborted) onAbort();
  });
}

function validSettings(value: StreamOutputSettings): boolean {
  return Number.isInteger(value.width) && Number.isInteger(value.height)
    && value.width >= 320 && value.width <= 3840 && value.width % 2 === 0
    && value.height >= 240 && value.height <= 2160 && value.height % 2 === 0
    && value.width * value.height <= MAX_VIDEO_PIXELS;
}

function failIfRejected(result: ZoomSdkResult): void {
  if (!result?.ok) throw new Error(result?.message || 'Zoom Meeting SDK operation failed.');
}

/** Main-process owner for the single Zoom SDK session and its transferred media port. */
export interface ZoomSdkPaths {
  /** Where an unpackaged build finds the addon (`native/zoom/build/Release` of the host). A packaged app loads it from the resources directory. */
  developmentAddonDirectory: string;
}

export class ZoomSdkStreaming {
  private active: ZoomSession | null = null;
  private starting: AbortController | null = null;

  constructor(
    private readonly zoomLive: ZoomLiveService,
    private readonly getContents: () => WebContents | null,
    private readonly paths: ZoomSdkPaths,
  ) {}

  /** A Zoom output is running or being started. */
  get isActive(): boolean { return this.active !== null || this.starting !== null; }

  async start(meetingId: string, settings: StreamOutputSettings): Promise<string> {
    if (this.isActive) throw new Error('A Zoom output is already active.');
    if (!/^\d{9,11}$/.test(meetingId)) throw new Error('Select a valid scheduled Zoom meeting.');
    if (!validSettings(settings)) throw new Error('Zoom output must be between 320×240 and 3840×2160 with even dimensions.');
    const contents = this.getContents();
    if (!contents || contents.isDestroyed()) throw new Error('The Stream window is not available.');
    // Reserve before either credential lookup. stopAll can retire this exact
    // attempt without allowing its late result to replace a newer session.
    const attempt = new AbortController();
    this.starting = attempt;
    const timeout = setTimeout(() => attempt.abort(new Error('Zoom output start timed out. Try again.')), START_TIMEOUT_MS);
    try {
      return await waitForZoomStart(this.startSession(attempt, contents, meetingId, { ...settings }), attempt.signal);
    } finally {
      clearTimeout(timeout);
      if (this.starting === attempt) this.starting = null;
    }
  }

  private async startSession(attempt: AbortController, contents: WebContents, meetingId: string, settings: StreamOutputSettings): Promise<string> {
    const assertOwner = (): void => {
      attempt.signal.throwIfAborted();
      if (this.starting !== attempt) throw new Error('Zoom output start was cancelled.');
      if (contents.isDestroyed() || this.getContents() !== contents) {
        throw new Error('The Stream window is not available.');
      }
    };
    const account = await this.zoomLive.getAccount(attempt.signal);
    assertOwner();
    if (!account) throw new Error('Connect a Zoom account before starting a Zoom output.');
    const publicAppKey = this.zoomLive.getSdkPublicAppKey();
    const zak = await this.zoomLive.getZak(attempt.signal, account.userId);
    assertOwner();
    const addon = this.loadAddon();
    const id = randomUUID();
    const channel = new MessageChannelMain();
    const session: ZoomSession = {
      id, meetingId, settings: { ...settings }, port: channel.port1, addon,
      stopping: false, meetingStarted: false, studioRequested: false,
    };
    this.active = session;
    channel.port1.on('message', (event) => this.onMediaMessage(session, event.data as ZoomMediaMessage));
    channel.port1.start();
    this.emit({ outputId: 'zoom', state: 'connecting', message: 'Connecting to Zoom Meeting SDK.' });

    try {
      failIfRejected(addon.initialize(publicAppKey, (event) => this.onSdkEvent(session, event, account.userId, account.displayName, zak)));
      contents.postMessage(IPC_CHANNELS.zoomMediaPort, id, [channel.port2]);
      return id;
    } catch (error) {
      channel.port2.close();
      this.stopSession(session);
      this.emit({ outputId: 'zoom', state: 'error', message: error instanceof Error ? error.message : 'Zoom Meeting SDK could not initialize.' });
      throw error;
    }
  }

  stop(id: string): void {
    if (!this.active || this.active.id !== id) return;
    const session = this.active;
    this.stopSession(session);
    this.emit({ outputId: 'zoom', state: 'stopped', message: 'Zoom output stopped.' });
  }

  cancelPendingStart(): void {
    const starting = this.starting;
    this.starting = null;
    starting?.abort(new Error('Zoom output start was cancelled.'));
    if (starting && !this.active) this.emit({ outputId: 'zoom', state: 'stopped', message: 'Zoom output stopped.' });
  }

  stopAll(): void {
    this.cancelPendingStart();
    if (!this.active) return;
    const session = this.active;
    this.stopSession(session);
    this.emit({ outputId: 'zoom', state: 'stopped', message: 'Zoom output stopped.' });
  }

  private loadAddon(): ZoomSdkAddon {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      throw new Error('Zoom Meeting SDK streaming is supported on Windows and macOS only.');
    }
    const filename = process.platform === 'win32' ? 'lumastream-zoom-sdk.node' : 'lumastream-zoom-sdk.node';
    const addonPath = app.isPackaged
      ? path.join(process.resourcesPath, 'zoom-sdk', filename)
      : path.join(this.paths.developmentAddonDirectory, filename);
    try {
      if (process.platform === 'win32') {
        const sdkRoot = process.env.ZOOM_MEETING_SDK_ROOT;
        const runtimeBin = app.isPackaged ? path.join(process.resourcesPath, 'zoom-sdk', 'bin') : sdkRoot ? path.join(sdkRoot, 'bin') : '';
        if (runtimeBin && !process.env.PATH?.split(path.delimiter).includes(runtimeBin)) {
          process.env.PATH = [runtimeBin, process.env.PATH ?? ''].filter(Boolean).join(path.delimiter);
        }
      }
      const addon = createRequire(addonPath)(addonPath) as ZoomSdkAddon;
      return addon;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'native module unavailable';
      throw new Error(`Zoom Meeting SDK is not built or its runtime files are missing. Prepare the SDK for this platform, then restart the app. (${reason})`, { cause: error });
    }
  }

  private onSdkEvent(session: ZoomSession, event: ZoomSdkEvent, userId: string, displayName: string, zak: string): void {
    if (this.active !== session || session.stopping) return;
    if (event.state === 'authenticated' && !session.meetingStarted) {
      session.meetingStarted = true;
      this.emit({ outputId: 'zoom', state: 'connecting', connectionPhase: 'joining', message: 'Joining Zoom meeting.' });
      try { failIfRejected(session.addon.startMeeting(session.meetingId, zak, userId, displayName)); }
      catch (error) { this.fail(session, error instanceof Error ? error.message : 'Zoom could not join the selected meeting.'); }
      return;
    }
    if (event.state === 'meeting') {
      if (session.studioRequested) return;
      session.studioRequested = true;
      this.emit({ outputId: 'zoom', state: 'connecting', connectionPhase: 'starting-output', message: 'Starting Zoom output.' });
      try { failIfRejected(session.addon.startProductionStudio(session.settings.width, session.settings.height)); }
      catch (error) { this.fail(session, error instanceof Error ? error.message : 'Zoom Production Studio could not start.'); }
      return;
    }
    if (event.state === 'production-studio') {
      if (session.liveStatus) return;
      session.liveStatus = { outputId: 'zoom', state: 'live', message: event.message || 'Zoom is receiving the production output.' };
      this.emit(session.liveStatus);
      this.spotlightProductionFeed(session);
      return;
    }
    if (event.state === 'production-studio-stopped') {
      this.fail(session, 'Zoom Production Studio stopped sending. Start the output again.');
      return;
    }
    if (event.state === 'error') {
      this.fail(session, event.message || 'Zoom Meeting SDK reported an error.');
      return;
    }
    if (event.state === 'meeting-ended' || event.state === 'stopped') {
      this.stopSession(session);
      this.emit({ outputId: 'zoom', state: 'stopped', message: event.message || 'Zoom meeting ended.' });
      return;
    }
    if (event.state === 'meeting-connecting' && !session.liveStatus) {
      this.emit({ outputId: 'zoom', state: 'connecting', connectionPhase: 'joining', message: event.message || 'Joining Zoom meeting.' });
      return;
    }
    if (event.state === 'production-studio-starting' && !session.liveStatus) {
      this.emit({ outputId: 'zoom', state: 'connecting', connectionPhase: 'starting-output', message: event.message || 'Starting Zoom output.' });
    }
  }

  private spotlightProductionFeed(session: ZoomSession, videoRetries = 0): void {
    if (this.active !== session || session.stopping || !session.liveStatus) return;
    let result: SpotlightStatus;
    try {
      result = session.addon.spotlightProductionFeed();
    } catch {
      // Older installed addons may not expose spotlighting. Never interrupt media for it.
      result = 'failed';
    }

    let warning: string | undefined;
    if (result === 'waiting-for-video' && videoRetries < 10) {
      // The SDK can create the Production Studio user after the first video frame.
      session.spotlightRetry = setTimeout(() => this.spotlightProductionFeed(session, videoRetries + 1), 1000);
      return;
    }
    if (result === 'waiting-for-participants') {
      // Let Zoom decide the threshold. A host may start well before attendees arrive.
      warning = 'Waiting for more participants with video on to spotlight the program feed.';
      session.spotlightRetry = setTimeout(() => this.spotlightProductionFeed(session), 5000);
    } else if (result === 'no-privilege') {
      warning = 'Zoom requires host or co-host permission to spotlight the program feed.';
    } else if (result === 'limit-reached') {
      warning = 'Zoom’s spotlight limit is full. The program feed is live without a spotlight.';
    } else if (result !== 'applied') {
      warning = 'Zoom couldn’t spotlight the program feed. The output is still live.';
    }

    if (session.liveStatus.zoomSpotlightWarning !== warning) {
      session.liveStatus = { ...session.liveStatus, zoomSpotlightWarning: warning };
      this.emit(session.liveStatus);
    }
  }

  private onMediaMessage(session: ZoomSession, value: ZoomMediaMessage): void {
    if (this.active !== session || session.stopping) return;
    if (!value || typeof value !== 'object' || !(value.data instanceof ArrayBuffer)) {
      this.fail(session, 'The Zoom media connection received an invalid frame.');
      return;
    }
    const data = Buffer.from(value.data);
    try {
      if (value.type === 'video') {
        if (!Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height)
          || value.width !== session.settings.width || value.height !== session.settings.height
          || data.byteLength !== (value.width as number) * (value.height as number) * 3 / 2
          || data.byteLength > MAX_VIDEO_PIXELS * 3 / 2) {
          this.fail(session, 'The Zoom video frame does not match the selected output dimensions.');
          return;
        }
        failIfRejected(session.addon.sendVideoFrame(data, value.width as number, value.height as number));
        session.port.postMessage({ type: 'ack', media: 'video' });
      } else if (value.type === 'audio') {
        if (value.sampleRate !== 48000 || value.channels !== 2 || data.byteLength < 4
          || data.byteLength > MAX_PCM_BYTES || data.byteLength % 4 !== 0) {
          this.fail(session, 'Zoom audio must be stereo 48 kHz PCM in 20 ms packets.');
          return;
        }
        failIfRejected(session.addon.sendAudioFrame(data, 48000, 2));
        session.port.postMessage({ type: 'ack', media: 'audio' });
      } else {
        this.fail(session, 'The Zoom media connection received an unsupported frame type.');
      }
    } catch (error) {
      this.fail(session, error instanceof Error ? error.message : 'Zoom could not send a media frame.');
    }
  }

  private fail(session: ZoomSession, message: string): void {
    if (this.active !== session || session.stopping) return;
    this.stopSession(session);
    this.emit({ outputId: 'zoom', state: 'error', message });
  }

  private stopSession(session: ZoomSession): void {
    if (session.stopping) return;
    session.stopping = true;
    clearTimeout(session.spotlightRetry);
    if (this.active === session) this.active = null;
    session.port.removeAllListeners();
    session.port.close();
    try { session.addon.stop(); } catch { /* The SDK may already have shut itself down. */ }
  }

  private emit(status: StreamRuntimeStatus): void {
    const contents = this.getContents();
    if (contents && !contents.isDestroyed()) contents.send(IPC_CHANNELS.streamStatus, status);
  }
}
