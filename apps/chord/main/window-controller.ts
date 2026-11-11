// Owns the main window's lifecycle: creation (serialised behind the previous
// window's export drain), the close/quit handshake with the renderer, and
// delivery of "open this project" intents. Electron objects arrive through
// injected seams so the sequencing is testable without an Electron runtime.
import { WindowLifetime, type RetirableExportSinks } from './window-lifetime';

export interface ManagedWebContents {
  on(event: 'will-prevent-unload' | 'render-process-gone' | 'destroyed', listener: () => void): void;
  on(event: 'did-start-navigation', listener: (event: unknown, url: string, isInPlace: boolean, isMainFrame: boolean) => void): void;
}

export interface ManagedWindow {
  webContents: ManagedWebContents;
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): void;
  on(event: 'closed', listener: () => void): void;
  close(): void;
  show(): void;
  focus(): void;
  isDestroyed(): boolean;
}

export interface WindowControllerDeps {
  createWindow(): ManagedWindow;
  createSinks(): RetirableExportSinks;
  sendCloseRequest(window: ManagedWindow): void;
  sendOpenRequest(window: ManagedWindow, filePath: string): void;
  quitApp(): void;
  onError(message: string, error: unknown): void;
}

export class WindowController {
  private current: ManagedWindow | null = null;
  private lifetime: WindowLifetime | null = null;
  private predecessor: WindowLifetime | null = null;
  private predecessorDrain: Promise<void> = Promise.resolve();
  private opening: Promise<void> | null = null;
  private pendingOpenPath: string | null = null;
  private quitting = false;
  private allowQuit = false;
  private rendererIsReady = false;
  private initialized = false;

  constructor(private readonly deps: WindowControllerDeps) {}

  get window(): ManagedWindow | null { return this.current; }

  get sinks(): RetirableExportSinks {
    if (!this.lifetime) throw new Error('No active renderer');
    return this.lifetime.sinks as RetirableExportSinks;
  }

  /** Windows may be recreated on demand (dock click, open-file) once true. */
  markInitialized(): void { this.initialized = true; }

  /** The renderer reported its bridge mounted; flushes any queued open intent. */
  async documentNavigationReady(): Promise<void> {
    const lifetime = this.lifetime;
    const window = this.current;
    if (!lifetime || !window) return;
    const ready = await lifetime.rendererReady();
    if (!ready || this.lifetime !== lifetime || this.current !== window) return;
    this.rendererIsReady = true;
    this.flushOpenPath();
  }

  /** The renderer's answer to a close request: approve (drain and close) or veto. */
  requestWindowClose(approved: boolean): Promise<boolean> {
    return this.lifetime?.finishClose(approved) ?? Promise.resolve(false);
  }

  /** Records the intent first; the renderer owns consent, acquisition, and I/O. */
  openDocumentPath(filePath: string): void {
    this.pendingOpenPath = filePath;
    this.flushOpenPath();
    if (!this.current && this.initialized) {
      void this.open().catch((error: unknown) => this.deps.onError('window creation failed', error));
    }
  }

  focus(): void {
    this.current?.show();
    this.current?.focus();
  }

  /** `before-quit`: always vetoes the native quit; the window close handshake decides. */
  beginQuit(): void {
    if (this.allowQuit) return;
    this.quitting = true;
    if (this.current) {
      this.current.close();
      return;
    }
    void (this.predecessor?.retire() ?? this.predecessorDrain).then(
      () => this.finishQuitIfIdle(),
      (error: unknown) => { this.quitting = false; this.deps.onError('quit cleanup failed', error); },
    );
  }

  get quitAllowed(): boolean { return this.allowQuit; }

  open(): Promise<void> {
    if (this.current) return Promise.resolve();
    if (this.opening) return this.opening;
    this.opening = this.create().finally(() => { this.opening = null; });
    return this.opening;
  }

  private flushOpenPath(): void {
    if (!this.rendererIsReady || !this.current || !this.pendingOpenPath) return;
    const filePath = this.pendingOpenPath;
    this.pendingOpenPath = null;
    this.deps.sendOpenRequest(this.current, filePath);
    this.current.show();
    this.current.focus();
  }

  private finishQuitIfIdle(): void {
    if (this.quitting && !this.current && !this.allowQuit) {
      this.allowQuit = true;
      this.deps.quitApp();
    }
  }

  private async create(): Promise<void> {
    // A successor never admits export work before its predecessor drains.
    await (this.predecessor?.retire() ?? this.predecessorDrain);
    if (this.current || this.quitting || this.allowQuit) return;
    const window = this.deps.createWindow();
    this.current = window;
    this.rendererIsReady = false;
    const isCurrent = () => this.current === window && this.lifetime === lifetime;
    const lifetime: WindowLifetime = new WindowLifetime({
      createSinks: () => this.deps.createSinks(),
      sendCloseRequest: () => { if (isCurrent()) this.deps.sendCloseRequest(window); },
      replayClose: () => { if (isCurrent() && !window.isDestroyed()) window.close(); },
      onCloseSettled: (closed) => { if (!closed && this.lifetime === lifetime) this.quitting = false; },
    });
    this.lifetime = lifetime;
    window.on('close', (event) => lifetime.nativeClose(event));
    window.webContents.on('will-prevent-unload', () => lifetime.unloadPrevented());
    const retireRenderer = (gone: boolean) => {
      const current = isCurrent();
      if (current) this.rendererIsReady = false;
      const drain = lifetime.rendererLost(gone);
      if (current) { this.predecessor = lifetime; this.predecessorDrain = drain; }
      void drain.catch((error: unknown) => this.deps.onError('renderer cleanup failed', error));
    };
    window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) retireRenderer(false);
    });
    window.webContents.on('render-process-gone', () => retireRenderer(true));
    window.webContents.on('destroyed', () => retireRenderer(true));
    window.on('closed', () => {
      const drain = lifetime.closed();
      if (isCurrent()) {
        this.predecessorDrain = drain;
        this.predecessor = lifetime;
        this.current = null;
        this.lifetime = null;
        this.rendererIsReady = false;
      }
      void drain.then(
        () => this.finishQuitIfIdle(),
        (error: unknown) => this.deps.onError('window cleanup failed', error),
      );
    });
    this.flushOpenPath();
  }
}
