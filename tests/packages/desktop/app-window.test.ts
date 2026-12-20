import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { OVERLAY_COLORS, createAppWindow, type AppWindowOptions, type SecureWebPreferences } from '@lumacast/desktop';

const electron = vi.hoisted(() => {
  const windows: Array<{ overlays: unknown[] }> = [];
  return { windows, nativeTheme: null as unknown as (import('node:events').EventEmitter & { shouldUseDarkColors: boolean }) };
});

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  electron.nativeTheme = Object.assign(new Emitter(), { shouldUseDarkColors: false });
  class BrowserWindow extends Emitter {
    overlays: unknown[] = [];
    webContents = Object.assign(new Emitter(), { setWindowOpenHandler: () => {}, reload: () => {} });
    constructor() { super(); electron.windows.push(this); }
    isDestroyed() { return false; }
    setTitleBarOverlay(options: unknown) { this.overlays.push(options); }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    show() {}
  }
  return {
    app: new Emitter(),
    BrowserWindow,
    dialog: { showMessageBox: vi.fn() },
    get nativeTheme() { return electron.nativeTheme; },
    shell: { openExternal: vi.fn() },
  };
});

function options(overrides: Partial<AppWindowOptions> = {}): AppWindowOptions {
  return {
    title: 'App', width: 800, height: 600, minWidth: 400, minHeight: 300, backgroundColor: '#171717',
    webPreferences: {} as SecureWebPreferences,
    rendererIndexPath: '/app/index.html', devServerUrl: undefined,
    isTrustedUrl: () => true, describeUrlScheme: () => 'file:', showFallbackMs: 1,
    ...overrides,
  };
}

// Window buttons are only re-coloured on Windows and Linux.
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => { Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }); });
afterAll(() => { Object.defineProperty(process, 'platform', platform); });
beforeEach(() => { electron.windows.length = 0; });

it('keeps the window buttons on the app theme when it never follows the OS', () => {
  createAppWindow(options({ fixedTheme: 'dark' }));
  const [window] = electron.windows;
  electron.nativeTheme.shouldUseDarkColors = false;
  electron.nativeTheme.emit('updated');
  expect(window?.overlays).toEqual([expect.objectContaining(OVERLAY_COLORS.dark)]);
  expect(electron.nativeTheme.listenerCount('updated')).toBe(0);
});

it('follows the OS theme otherwise, and stops when the window closes', () => {
  electron.nativeTheme.shouldUseDarkColors = true;
  createAppWindow(options());
  const window = electron.windows[0] as unknown as EventEmitter & { overlays: unknown[] };
  electron.nativeTheme.shouldUseDarkColors = false;
  electron.nativeTheme.emit('updated');
  expect(window.overlays).toEqual([
    expect.objectContaining(OVERLAY_COLORS.dark),
    expect.objectContaining(OVERLAY_COLORS.light),
  ]);
  window.emit('closed');
  expect(electron.nativeTheme.listenerCount('updated')).toBe(0);
});
