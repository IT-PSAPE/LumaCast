import type { IpcMain, IpcMainEvent, WebContents } from 'electron';
import { IPC_CHANNELS } from '@lumacast/stream-model';

/** Keeps the renderer alive while its debounced project revision reaches disk. */
export class WorkspaceShutdown {
  private requestId = 0;
  private owner: 'close' | 'reload' | null = null;
  private terminating = false;
  get isClosing(): boolean { return this.terminating || this.owner !== null; }
  get acceptsRecordingOpens(): boolean { return !this.isClosing || this.flushing !== null; }
  prepareForTermination(): void { this.terminating = true; }
  private flushing: Promise<void> | null = null;
  /** The page whose studio is mounted and answers a flush. Any other page has no project to save. */
  private listening: WebContents | null = null;

  constructor(
    private readonly ipc: Pick<IpcMain, 'on' | 'removeListener'>,
    private readonly getContents: () => WebContents | null,
    private readonly isTrustedUrl: (url: string) => boolean,
    private readonly drainStore: () => Promise<void>,
    private readonly timeoutMs = 10_000,
    private readonly recordingExport?: {
      isExporting: () => boolean;
      offerCancellation: (signal: AbortSignal) => void;
    },
  ) {
    this.ipc.on(IPC_CHANNELS.projectFlushListening, this.trackListener);
  }

  /** The page reloaded or crashed: nothing in it answers until a studio mounts again. */
  pageLost(): void { this.listening = null; this.owner = null; }

  dispose(): void { this.ipc.removeListener(IPC_CHANNELS.projectFlushListening, this.trackListener); }

  private readonly trackListener = (event: IpcMainEvent, listening: unknown): void => {
    const contents = this.getContents();
    if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame || !this.isTrustedUrl(event.senderFrame.url)) return;
    this.listening = listening === true ? contents : null;
  };

  flush(owner: 'close' | 'reload' = 'close'): Promise<void> {
    // A confirmed close can take over an in-flight reload. Its freeze must
    // survive the reload handler backing out after the shared acknowledgement.
    if (owner === 'close' || !this.owner) this.owner = owner;
    if (this.flushing) return this.flushing;
    this.flushing = this.flushRenderer().then(() => this.drainStore()).catch((error) => {
      this.resume();
      throw error;
    }).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  resume(owner?: 'reload'): void {
    if (this.terminating || (owner && this.owner !== owner)) return;
    this.owner = null;
    const contents = this.getContents();
    if (contents && !contents.isDestroyed()) contents.send(IPC_CHANNELS.flushProject, this.requestId, false);
  }

  private flushRenderer(): Promise<void> {
    const contents = this.getContents();
    if (!contents || contents !== this.listening || contents.isDestroyed() || contents.isCrashed() || !this.isTrustedUrl(contents.mainFrame.url)) return Promise.resolve();
    const requestId = ++this.requestId;
    return new Promise<void>((resolve, reject) => {
      let exportPrompt: AbortController | undefined;
      const finish = (error?: Error) => {
        exportPrompt?.abort();
        clearTimeout(timer);
        this.ipc.removeListener(IPC_CHANNELS.projectFlushed, acknowledge);
        contents.removeListener('destroyed', destroyed);
        contents.removeListener('render-process-gone', destroyed);
        if (error) reject(error); else resolve();
      };
      const acknowledge = (event: IpcMainEvent, receivedId: unknown, saved: unknown, detail?: unknown) => {
        if (receivedId !== requestId || event.sender !== contents || event.senderFrame !== contents.mainFrame
          || !this.isTrustedUrl(event.senderFrame.url)) return;
        const message = typeof detail === 'string' && detail.trim() ? detail.slice(0, 2048)
          : 'Project settings could not be saved. Try closing Stream again after resolving the save error.';
        finish(saved === true ? undefined : new Error(message));
      };
      // A crashed renderer has no pending state we can recover; accepted main
      // process operations still drain before shutdown.
      const destroyed = () => finish();
      const checkDeadline = () => {
        // A progressing export can take much longer than an IPC round trip.
        // Its own idle watchdog still ends a hung encoder.
        if (!this.recordingExport?.isExporting()) {
          finish(new Error('Stream did not respond while saving. Try closing it again.'));
          return;
        }
        timer = setTimeout(checkDeadline, this.timeoutMs);
        if (!exportPrompt) {
          exportPrompt = new AbortController();
          this.recordingExport.offerCancellation(exportPrompt.signal);
        }
      };
      let timer = setTimeout(checkDeadline, this.timeoutMs);
      this.ipc.on(IPC_CHANNELS.projectFlushed, acknowledge);
      contents.once('destroyed', destroyed);
      contents.once('render-process-gone', destroyed);
      try { contents.send(IPC_CHANNELS.flushProject, requestId); }
      catch (error) { finish(error instanceof Error ? error : new Error('Project settings could not be saved.')); }
    });
  }
}
