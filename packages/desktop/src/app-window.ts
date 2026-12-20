import { app, BrowserWindow, dialog, nativeTheme, shell, type BrowserWindowConstructorOptions } from 'electron';
import type { SecureWebPreferences } from './navigation-policy';
import { createRendererRecovery, type RendererRecoveryOptions } from './renderer-recovery';
import { applyTitleBarOverlay, type OverlayTheme } from './window-chrome';

export interface AppWindowOptions {
  title: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  backgroundColor: string;
  icon?: BrowserWindowConstructorOptions['icon'];
  /**
   * The secure posture from `createSecureWebPreferences(preloadPath)`. The type
   * pins every trust-boundary flag to its safe literal, so no unsafe override
   * (or unrelated `WebPreferences` key) can be passed here.
   */
  webPreferences: SecureWebPreferences;
  /** Extra constructor options, e.g. `windowChromeOptions(process.platform)`. Cannot override the options above. */
  chrome?: Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay' | 'trafficLightPosition'>;
  /**
   * The app's theme when its interface never follows the OS (LumaFlux and
   * LumaSoundboard are dark only). The native window buttons on Windows and
   * Linux then keep it. Omit for an app that follows the OS theme.
   */
  fixedTheme?: OverlayTheme;
  /** Absolute path of the packaged renderer's index.html. */
  rendererIndexPath: string;
  /** Dev-server URL (`ELECTRON_RENDERER_URL`); when set it is loaded instead of the packaged file. */
  devServerUrl: string | undefined;
  /** True when navigation to `url` may stay inside the window. */
  isTrustedUrl: (url: string) => boolean;
  /** True when a window-open request may be handed to the OS browser. Omit to deny all. */
  isApprovedExternalUrl?: (url: string) => boolean;
  /** Log-safe description of a URL (scheme only: a file: URL carries a filesystem path). */
  describeUrlScheme: (url: string) => string;
  /** Show the window anyway after this many ms if `ready-to-show` never arrives. Default 5000. */
  showFallbackMs?: number;
  /**
   * Renderer crash recovery: one automatic reload, then a Reload / Quit dialog
   * if it fails again inside the loop window; a hung renderer is force-crashed
   * after the grace period so it takes the same path. Always on.
   */
  recovery?: RendererRecoveryOptions & {
    /** Run before any recovery action, e.g. to blank live outputs fed by the renderer. */
    beforeRecovery?: () => void | Promise<void>;
  };
}

/**
 * Creates a main window with the behaviour LumaChord, LumaCloud, LumaFlux,
 * LumaSoundboard and Recast share: shown on first paint with a timed fallback (a never-visible window
 * reads as a hung app), diagnostic logging of load/renderer/preload failures,
 * navigation confined to the app's own renderer, no in-app windows (approved
 * https URLs go to the OS browser), and dev-server-or-file loading. Size,
 * title, colors and web preferences stay the caller's.
 */
export function createAppWindow(options: AppWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    title: options.title,
    width: options.width,
    height: options.height,
    minWidth: options.minWidth,
    minHeight: options.minHeight,
    show: false,
    backgroundColor: options.backgroundColor,
    ...(options.icon ? { icon: options.icon } : {}),
    ...options.chrome,
    webPreferences: options.webPreferences,
  });

  // The native window buttons (Windows/Linux) match the app's interface: a
  // fixed-theme app keeps its theme; any other follows the OS, as its renderer
  // does, initially and on every change.
  const fixedTheme = options.fixedTheme;
  if (fixedTheme) {
    applyTitleBarOverlay(window, fixedTheme);
  } else {
    const syncOverlay = (): void => applyTitleBarOverlay(window, nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
    syncOverlay();
    nativeTheme.on('updated', syncOverlay);
    window.once('closed', () => nativeTheme.off('updated', syncOverlay));
  }

  let shown = false;
  const showWindow = (reason: string): void => {
    if (shown || window.isDestroyed()) return;
    shown = true;
    console.log(`[window] showing (${reason})`);
    window.show();
  };

  window.once('ready-to-show', () => showWindow('ready-to-show'));
  const showFallback = setTimeout(() => showWindow('fallback-timeout'), options.showFallbackMs ?? 5000);
  showFallback.unref();

  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, isMainFrame) => {
    if (!isMainFrame) return;
    console.error('[renderer] did-fail-load', { errorCode, errorDescription });
    showWindow('did-fail-load');
  });
  let quitting = false;
  const markQuitting = (): void => { quitting = true; };
  app.on('before-quit', markQuitting);
  const recovery = createRendererRecovery(
    {
      now: () => Date.now(),
      beforeRecovery: () => options.recovery?.beforeRecovery?.(),
      reload: () => {
        if (!window.isDestroyed()) window.webContents.reload();
        showWindow('renderer-recovery');
      },
      forceCrash: () => {
        if (!window.isDestroyed()) window.webContents.forcefullyCrashRenderer();
      },
      prompt: async () => {
        showWindow('renderer-recovery-prompt');
        const result = await dialog.showMessageBox(window, {
          type: 'error',
          title: options.title,
          message: `${options.title} stopped responding and could not recover automatically.`,
          detail: 'Reload the window to continue, or quit.',
          buttons: ['Reload', 'Quit'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        return result.response === 0 ? 'reload' : 'quit';
      },
      quit: () => app.quit(),
      isShuttingDown: () => quitting,
      isWindowDestroyed: () => window.isDestroyed(),
      log: (message, detail) => console.error(`[renderer-recovery] ${message}`, detail ?? ''),
      setTimer: (callback, ms) => setTimeout(callback, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    options.recovery,
  );
  window.once('closed', () => {
    recovery.dispose();
    app.off('before-quit', markQuitting);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[renderer] render-process-gone', details);
    showWindow('render-process-gone');
    void recovery.onProcessGone(details).catch((error: unknown) => {
      console.error('[renderer-recovery] failed', error);
    });
  });
  window.on('unresponsive', () => {
    console.warn('[window] unresponsive');
    recovery.onUnresponsive();
  });
  window.on('responsive', () => recovery.onResponsive());
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('[renderer] preload-error', { preloadPath, message: error?.message });
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (options.isTrustedUrl(url)) return;
    event.preventDefault();
    console.warn('[security] denied navigation to untrusted origin', { scheme: options.describeUrlScheme(url) });
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (options.isApprovedExternalUrl?.(url)) {
      void shell.openExternal(url);
    } else {
      console.warn('[security] denied window-open request', { scheme: options.describeUrlScheme(url) });
    }
    return { action: 'deny' };
  });

  if (options.devServerUrl) void window.loadURL(options.devServerUrl);
  else void window.loadFile(options.rendererIndexPath);
  return window;
}
