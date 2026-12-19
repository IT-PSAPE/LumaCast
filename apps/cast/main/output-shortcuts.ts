import { globalShortcut, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { normalizeGlobalShortcut, unavailableGlobalShortcut } from '@lumacast/stream-model';
import { OUTPUT_SHORTCUT_CHANNELS } from './bridge-channels';
import { assertTrustedIpcSender } from './security';

interface ShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

const REPEAT_QUIET_MS = 700;
const emptyBindings = (): Record<string, string> => Object.create(null) as Record<string, string>;

function validateBindings(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid output shortcuts.');
  const entries = Object.entries(value);
  if (entries.length > 12) throw new Error('Too many output shortcuts.');
  const next = emptyBindings();
  const owners = new Set<string>();
  for (const [id, raw] of entries) {
    if (!id || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id) || typeof raw !== 'string') {
      throw new Error('Invalid output shortcut.');
    }
    const accelerator = normalizeGlobalShortcut(raw, process.platform);
    if (accelerator) {
      const identity = accelerator.toLowerCase();
      if (owners.has(identity)) throw new Error('Each output shortcut must be unique.');
      owners.add(identity);
      next[id] = accelerator;
    }
  }
  return next;
}

/** Owns only Cast output shortcuts. Stream's shortcut manager retains its own registrations. */
export class OutputShortcutBridge {
  private desired: Record<string, string> = emptyBindings();
  private registered: Record<string, string> = emptyBindings();
  private beforeCapture: Record<string, string> = emptyBindings();
  private captured = false;
  private streamRestorePending = false;
  private lastActivation = new Map<string, number>();
  private registrationEpoch = 0;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly streamHost: { setShortcutCapture(active: boolean): void },
    private readonly shortcuts: ShortcutRegistry = globalShortcut,
  ) {}

  start(): void {
    ipcMain.handle(OUTPUT_SHORTCUT_CHANNELS.set, (event: IpcMainInvokeEvent, bindings: unknown) => {
      this.authorize(event);
      this.set(bindings);
    });
    ipcMain.handle(OUTPUT_SHORTCUT_CHANNELS.capture, (event: IpcMainInvokeEvent, active: unknown) => {
      this.authorize(event);
      if (typeof active !== 'boolean') throw new Error('Invalid shortcut capture state.');
      this.setCapture(active);
    });
  }

  stop(): void {
    ipcMain.removeHandler(OUTPUT_SHORTCUT_CHANNELS.set);
    ipcMain.removeHandler(OUTPUT_SHORTCUT_CHANNELS.capture);
    this.releaseWindow();
  }

  attachWindow(window: BrowserWindow): void {
    window.webContents.on('did-navigate', () => this.releaseWindow());
    window.webContents.on('render-process-gone', () => this.releaseWindow());
    window.on('closed', () => this.releaseWindow());
    window.on('blur', () => window.webContents.setIgnoreMenuShortcuts(false));
    window.on('focus', () => {
      if (this.captured && !window.isDestroyed()) window.webContents.setIgnoreMenuShortcuts(true);
    });
  }

  private authorize(event: IpcMainInvokeEvent): void {
    assertTrustedIpcSender(event);
    const window = this.getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error('Output shortcuts are available only from the workbench window.');
    }
  }

  private set(value: unknown): void {
    const next = validateBindings(value);
    // Stream may have lost a shortcut while capture was active. Let the
    // operator replace that binding before explicitly retrying restoration.
    if (this.same(next, this.desired) && (this.captured || this.same(next, this.registered))) return;
    if (!this.captured) this.install(next);
    this.desired = next;
    if (!this.captured && !this.streamRestorePending) this.beforeCapture = emptyBindings();
  }

  private setCapture(active: boolean): void {
    if (active === this.captured && (active || !this.streamRestorePending && this.same(this.desired, this.registered))) return;
    const window = this.getWindow();
    if (active) {
      this.streamHost.setShortcutCapture(true);
      this.beforeCapture = { ...this.registered };
      this.captured = true;
      this.unregister();
      if (window && !window.isDestroyed() && window.isFocused()) window.webContents.setIgnoreMenuShortcuts(true);
      return;
    }
    let streamError: unknown;
    try {
      this.streamHost.setShortcutCapture(false);
      this.streamRestorePending = false;
    } catch (error) {
      streamError = error;
      this.streamRestorePending = true;
    }
    let outputError: unknown;
    try { this.install(this.desired); }
    catch (error) {
      outputError = error;
      // Capture released the last working set. Bring back every available
      // binding from it, then any unaffected new channels in the desired set.
      this.restoreAvailable(this.beforeCapture);
      this.restoreAvailable(this.desired);
    }
    this.captured = false;
    if (window && !window.isDestroyed()) window.webContents.setIgnoreMenuShortcuts(false);
    if (!streamError && !outputError) this.beforeCapture = emptyBindings();
    if (streamError || outputError) {
      const messages = [streamError, outputError].filter(Boolean).map((error) => error instanceof Error ? error.message : 'Could not restore shortcuts.');
      throw new Error(messages.join(' '));
    }
  }

  private install(next: Record<string, string>): void {
    if (this.same(next, this.registered)) return;
    const previous = this.registered;
    this.unregister();
    try {
      this.registerAll(next);
    } catch (error) {
      this.unregister();
      try { this.registerAll(previous); }
      catch { throw new Error(`${error instanceof Error ? error.message : 'Could not register output shortcuts.'} The previous shortcuts could not all be restored.`); }
      throw error;
    }
  }

  private registerAll(bindings: Record<string, string>): void {
    for (const [id, accelerator] of Object.entries(bindings)) {
      if (!this.registerOne(id, accelerator)) throw new Error(unavailableGlobalShortcut(accelerator, process.platform));
    }
  }

  private registerOne(id: string, accelerator: string): boolean {
    let registered = false;
    const epoch = this.registrationEpoch;
    try { registered = this.shortcuts.register(accelerator, () => {
      if (this.registrationEpoch === epoch) this.activate(id, accelerator);
    }); }
    catch { /* Electron and some platform registries throw instead of returning false. */ }
    if (registered) this.registered[id] = accelerator;
    return registered;
  }

  private restoreAvailable(bindings: Record<string, string>): void {
    for (const [id, accelerator] of Object.entries(bindings)) {
      if (this.registered[id] || Object.values(this.registered).some((value) => value.toLowerCase() === accelerator.toLowerCase())) continue;
      this.registerOne(id, accelerator);
    }
  }

  private activate(id: string, accelerator: string): void {
    if (this.captured || this.registered[id] !== accelerator) return;
    const now = Date.now();
    const previous = this.lastActivation.get(id) ?? -Infinity;
    this.lastActivation.set(id, now);
    if (now - previous < REPEAT_QUIET_MS) return;
    const window = this.getWindow();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(OUTPUT_SHORTCUT_CHANNELS.activated, id);
    }
  }

  private unregister(): void {
    this.registrationEpoch++;
    for (const accelerator of Object.values(this.registered)) this.shortcuts.unregister(accelerator);
    this.registered = emptyBindings();
    this.lastActivation.clear();
  }

  private releaseWindow(): void {
    this.unregister();
    this.desired = emptyBindings();
    this.beforeCapture = emptyBindings();
    this.streamRestorePending = false;
    if (this.captured) {
      this.captured = false;
      try { this.streamHost.setShortcutCapture(false); }
      catch (error) { console.error('[output-shortcuts] could not end shortcut capture', error); }
    }
    const window = this.getWindow();
    if (window && !window.isDestroyed()) window.webContents.setIgnoreMenuShortcuts(false);
  }

  private same(a: Record<string, string>, b: Record<string, string>): boolean {
    return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, value]) => b[id] === value);
  }
}
