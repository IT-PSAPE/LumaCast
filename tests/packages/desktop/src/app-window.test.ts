// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const { construct, window, electronApp, showMessageBox } = vi.hoisted(() => ({
  construct: vi.fn(),
  window: {
    once: vi.fn(), on: vi.fn(), show: vi.fn(), isDestroyed: () => false,
    loadFile: vi.fn(), loadURL: vi.fn(), setTitleBarOverlay: vi.fn(),
    webContents: { on: vi.fn(), setWindowOpenHandler: vi.fn(), reload: vi.fn(), forcefullyCrashRenderer: vi.fn() },
  },
  electronApp: { on: vi.fn(), off: vi.fn(), quit: vi.fn() },
  showMessageBox: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: class { constructor(options: unknown) { construct(options); return window; } },
  nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn() },
  shell: { openExternal: vi.fn() },
  app: electronApp,
  dialog: { showMessageBox },
}));

import { createAppWindow, type AppWindowOptions } from '../../../../packages/desktop/src/app-window';
import { createSecureWebPreferences } from '../../../../packages/desktop/src/navigation-policy';

const options: AppWindowOptions = {
  title: 'Test', width: 1000, height: 800, minWidth: 400, minHeight: 300,
  backgroundColor: '#000000', webPreferences: createSecureWebPreferences('/app/out/preload/index.js'),
  rendererIndexPath: '/app/out/renderer/index.html', devServerUrl: undefined,
  isTrustedUrl: () => true, describeUrlScheme: () => 'file:',
};

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('application window icon', () => {
  it('passes the app-owned icon to Electron when creating the window', () => {
    vi.useFakeTimers();
    createAppWindow({ ...options, icon: '/app/resources/icon.ico' });
    expect(construct).toHaveBeenCalledWith(expect.objectContaining({ icon: '/app/resources/icon.ico' }));
  });

  it('preserves the default icon for callers without their own artwork', () => {
    vi.useFakeTimers();
    createAppWindow(options);
    expect(construct.mock.calls[0][0]).not.toHaveProperty('icon');
  });
});

describe('web preferences posture', () => {
  it('only accepts the secure posture', () => {
    const secure = createSecureWebPreferences('/app/out/preload/index.js');
    // @ts-expect-error an unsafe override must not type-check
    const unsafe: AppWindowOptions['webPreferences'] = { ...secure, sandbox: false };
    // @ts-expect-error unrelated WebPreferences keys are not accepted either
    const extra: AppWindowOptions['webPreferences'] = { ...secure, nodeIntegration: true };
    expect([unsafe, extra]).toHaveLength(2);
  });
});

describe('renderer crash recovery', () => {
  function gone(): (event: unknown, details: { reason: string }) => void {
    const call = window.webContents.on.mock.calls.find(([name]) => name === 'render-process-gone');
    return call![1];
  }

  it('reloads once automatically, then asks the operator instead of looping', async () => {
    vi.useFakeTimers();
    showMessageBox.mockResolvedValue({ response: 1 });
    const beforeRecovery = vi.fn();
    createAppWindow({ ...options, recovery: { beforeRecovery } });
    const onGone = gone();

    onGone({}, { reason: 'crashed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(beforeRecovery).toHaveBeenCalledTimes(1);
    expect(window.webContents.reload).toHaveBeenCalledTimes(1);
    expect(showMessageBox).not.toHaveBeenCalled();

    onGone({}, { reason: 'crashed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    expect(window.webContents.reload).toHaveBeenCalledTimes(1);
    expect(electronApp.quit).toHaveBeenCalledTimes(1);
  });

  it('ignores a clean renderer exit', async () => {
    vi.useFakeTimers();
    createAppWindow(options);
    gone()({}, { reason: 'clean-exit' });
    await vi.advanceTimersByTimeAsync(0);
    expect(window.webContents.reload).not.toHaveBeenCalled();
  });
});
