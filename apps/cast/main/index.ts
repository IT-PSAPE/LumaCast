import { app, BrowserWindow, dialog, Menu, nativeImage, protocol, session, shell, type BrowserWindowConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { OVERLAY_COLORS, createRendererRecovery, windowChromeOptions } from '@lumacast/desktop';
import { STREAM_HOST_SCHEMES, attachUnloadGate } from '@lumacast/stream-host';
import { PERSISTENCE_EVENTS, type PersistenceProgress } from '@lumacast/protocol';
import { createApplicationMenu } from './application-menu';
import { workbenchReloadHandlers } from './stream/workbench-reload';
import { createWorkbenchWebPreferences } from './web-preferences';
import { disposeIpcHandlers, fetchSessionMedia, registerIpcHandlers } from './ipc';
import { installPermissionPolicy } from './permissions';
import { QuitGate, createStreamQuitPreparation } from './stream/quit-gate';
import { createOutputDisplays } from './output-displays';
import { OutputShortcutBridge } from './output-shortcuts';
import { createCastStreamHost, registerStreamStartHandler } from './stream/stream-runtime';
import { createRecoveryStateStore } from './recovery-state';
import { putLiveFirst } from './live-priority';
import { initializeLogger, getLogFilePath } from './logger';
import { NdiGpuOutput } from './ndi/ndi-gpu-output';
import { stopWorkbenchNdi } from './ndi/workbench-ndi-lifecycle';
import { NdiServiceProxy } from './ndi/ndi-service-proxy';
import { NoopNdiService, NdiConfigStore, type NdiServiceLike } from '@lumacast/engine';
import { resolveAppIdentity } from './app-identity';
import { PersistenceServiceProxy } from './persistence/persistence-service-proxy';
import { readAhead } from './persistence/read-ahead';
import { startPersistenceShell } from './persistence/start-persistence-shell';
import { forkPersistenceHost } from './persistence/utility-process-transport';
import { describeLibraryFailure } from './persistence/library-failure';
import {
  createForbiddenResponse,
  createNotFoundResponse,
  describeUrlSchemeForLogging,
  fetchMediaResponse,
  getDevServerUrl,
  isApprovedExternalUrl,
  isTrustedWebContentsUrl,
  resolveTrustedCastMediaRequest,
} from './security';

// Electron allows one call: Cast's own scheme and the stream runtime's are registered together.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cast-media',
    privileges: { secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  ...STREAM_HOST_SCHEMES,
]);

const { name: APP_NAME, id: APP_ID } = resolveAppIdentity(import.meta.env);
const userDataOverride = process.argv.slice(2).reverse().find((arg) => arg.startsWith('--user-data-dir='))
  ?.slice('--user-data-dir='.length).trim();
app.setName(APP_NAME);
if (userDataOverride) {
  app.setPath('userData', path.resolve(userDataOverride));
}

// The OS Documents folder can be independent of HOME and --user-data-dir.
const documentsDataDir = path.join(process.env.LUMACAST_DOCUMENTS_DIR || app.getPath('documents'), APP_NAME);
try {
  fs.mkdirSync(documentsDataDir, { recursive: true });
} catch (error) {
  // Logger will fall back to stderr-only if the Documents dir is not writable.
  console.error('[Main process documents dir mkdir failed]', error);
}
initializeLogger(documentsDataDir, { appVersion: app.getVersion() });
const userDataPath = app.getPath('userData');
console.log(`[main] userData=${userDataPath}`);
console.log(`[main] documentsDataDir=${documentsDataDir}`);
console.log(`[main] logFile=${getLogFilePath()}`);
console.log(`[main] argv=${process.argv.slice(1).join(' ')}`);

let mainWindow: BrowserWindow | null = null;
const NDI_BLACKOUT_TIMEOUT_MS = 3_000;
const PERSISTENCE_DRAIN_TIMEOUT_MS = 3_000;
// The widest screen's panel minimums (Stream: left + centre + right), so no panel is ever cut off.
const WORKBENCH_MIN_WIDTH = 220 + 360 + 250;
const WORKBENCH_MIN_HEIGHT = Math.max(360 + 96, 240 + 120) + 96;
const ndiConfigStore = new NdiConfigStore(userDataPath);
let ndiService: NdiServiceLike | null = null;
let ndiGpuOutput: NdiGpuOutput | null = null;
let ndiGpuResetPromise: Promise<void> | null = null;
let ndiTeardownPromise: Promise<void> | null = null;
let persistenceService: PersistenceServiceProxy | null = null;
let latestPersistenceProgress: PersistenceProgress | null = null;
let persistenceShutdownPromise: Promise<void> | null = null;
let persistenceShutdownComplete = false;
let isShuttingDown = false;
const recoveryState = createRecoveryStateStore();
// Costs nothing until the renderer first opens Stream (`cast:stream:start`), then runs until quit.
const streamHost = createCastStreamHost({ userDataPath, getWindow: () => mainWindow, windowIcon: getAppIcon() });
const outputDisplays = createOutputDisplays(() => mainWindow);
const outputShortcuts = new OutputShortcutBridge(() => mainWindow, streamHost);
const streamSaveErrorMessage = (error: unknown): string => (
  error instanceof Error ? error.message : 'Stream work could not be saved. Try again.'
);
const showStreamSaveError = (error: unknown): void => {
  dialog.showErrorBox(`${APP_NAME} could not save Stream work`, streamSaveErrorMessage(error));
};
/** Quit and window close may go ahead without saving, but only when the operator chooses to. */
const confirmDiscardStreamWork = async (error: unknown): Promise<boolean> => {
  const options = {
    type: 'warning' as const,
    title: APP_NAME,
    message: `${APP_NAME} could not save Stream work`,
    detail: `${streamSaveErrorMessage(error)}\n\nIf you continue, unsaved Stream changes will be lost.`,
    buttons: ['Cancel', 'Continue Without Saving'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return response === 1;
};
const reportStreamTeardownError = (error: unknown, suppressDialog = false): void => {
  console.error('[Main process stream teardown failure]', error);
  if (!quitGate.isForced && !suppressDialog) {
    dialog.showErrorBox(`${APP_NAME} could not finish stopping Stream`, error instanceof Error ? error.message : 'Some Stream outputs could not be stopped. Check the recording directory before restarting.');
  }
};
const quitGate = new QuitGate({
  hasStreamRuntime: () => streamHost.started,
  prepare: createStreamQuitPreparation(streamHost, confirmDiscardStreamWork),
  flush: () => streamHost.flush(),
  prepareForTermination: () => streamHost.prepareForTermination(),
  onForceError: (error) => console.error('[Main process forced stream save failure]', error),
  quit: () => app.quit(),
});
let stopPuttingLiveFirst: (() => void) | null = null;
let unregisterStreamStart: (() => void) | null = null;
let windowCloseTask: Promise<void> | null = null;
let windowCloseApproved = false;

/** Bounded NDI blackout shared by crash recovery and renderer-initiated reloads. */
function blackoutNdiOutputs(): Promise<void> | undefined {
  return ndiService
    ? Promise.race([resetGpuOutput(), new Promise<void>((resolve) => setTimeout(resolve, NDI_BLACKOUT_TIMEOUT_MS).unref())])
    : undefined;
}
function resetGpuOutput(): Promise<void> {
  if (ndiGpuResetPromise) return ndiGpuResetPromise;
  const output = ndiGpuOutput;
  ndiGpuOutput = null;
  ndiGpuResetPromise = stopWorkbenchNdi(output, ndiService).catch((error: unknown) => {
    // A lost device must not block recovery or a later macOS activation.
    console.error('[Main process NDI blackout failed]', error);
  }).finally(() => {
    ndiGpuResetPromise = null;
    if (!isShuttingDown && mainWindow && !mainWindow.isDestroyed() && ndiService instanceof NdiServiceProxy) {
      ndiGpuOutput = new NdiGpuOutput(ndiService, __dirname);
    }
  });
  return ndiGpuResetPromise;
}

function teardownNdi(reason: string, error?: unknown) {
  if (error !== undefined) {
    console.error(`[Main process ${reason}]`, error);
  }
  if (!ndiService || ndiTeardownPromise) return;
  const service = ndiService;
  console.log(`[Main process NDI teardown] reason=${reason}`);
  ndiTeardownPromise = (async () => {
    try {
      await (ndiGpuOutput?.stop() ?? ndiGpuResetPromise);
    } finally {
      // Release the native sender even when the GPU device was lost.
      service.destroy();
    }
  })().catch((error: unknown) => console.error('[Main process NDI teardown failure]', error));
}

function reportPersistenceProgress(progress: PersistenceProgress): void {
  latestPersistenceProgress = progress;
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  try {
    window.webContents.send(PERSISTENCE_EVENTS.progress, progress);
  } catch {
    // Progress is observational and cannot alter persistence work.
  }
}

function quitAfterFatalMainProcessError(reason: string, error: unknown): void {
  if (isShuttingDown) {
    return;
  }
  quitGate.approve();
  isShuttingDown = true;
  teardownNdi(reason, error);

  const exit = () => {
    try {
      app.exit(1);
    } catch (exitError) {
      console.error('[Main process fatal exit failure]', exitError);
      process.exitCode = 1;
      process.exit(1);
    }
  };

  if (app.isReady()) {
    app.quit();
    setTimeout(exit, 1500).unref();
    return;
  }

  exit();
}

/** A library that cannot be used ends the app; the operator is told why instead of watching the window vanish. */
function quitAfterLibraryFailure(error: unknown, databasePath: string): void {
  if (!isShuttingDown) {
    const { message, detail } = describeLibraryFailure(error, { appName: APP_NAME, databasePath, logPath: getLogFilePath() });
    try {
      dialog.showErrorBox(message, detail);
    } catch (dialogError) {
      console.error('[Main process library failure dialog]', dialogError);
    }
  }
  quitAfterFatalMainProcessError('persistence host failure', error);
}

process.on('uncaughtException', (error) => {
  quitAfterFatalMainProcessError('uncaughtException', error);
});

process.on('unhandledRejection', (reason) => {
  quitAfterFatalMainProcessError('unhandledRejection', reason);
});

process.on('exit', () => {
  // app.exit() skips before-quit. A utility host exiting during teardown
  // must not open a blocking library-failure dialog.
  isShuttingDown = true;
  streamHost.killAll();
  teardownNdi('exit');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { if (!persistenceShutdownComplete) quitGate.forceQuit(); });
}

function getAppIcon(): string {
  const resourcesPath = app.isPackaged
    ? path.join(process.resourcesPath)
    : path.join(__dirname, '../../resources');

  if (process.platform === 'win32') {
    return path.join(resourcesPath, 'icon.ico');
  }
  return path.join(resourcesPath, 'icon.png');
}

function createRendererWindowOptions(width: number, height: number): BrowserWindowConstructorOptions {
  return {
    title: APP_NAME,
    width,
    height,
    minWidth: WORKBENCH_MIN_WIDTH,
    minHeight: WORKBENCH_MIN_HEIGHT,
    show: false,
    // The loading screen's own background, so the window opens in one colour.
    backgroundColor: OVERLAY_COLORS.dark.color,
    icon: getAppIcon(),
    // Windows and Linux open the native application menu from the toolbar.
    ...windowChromeOptions(process.platform),
    // The preload is one bundled file that needs only contextBridge,
    // ipcRenderer, webUtils and process.platform, so the sandbox stays on.
    webPreferences: createWorkbenchWebPreferences(path.join(__dirname, '../preload/preload.js')),
  };
}

function createMainWindow(): void {
  const window = new BrowserWindow(createRendererWindowOptions(1680, 980));
  mainWindow = window;
  window.setTitle(APP_NAME);
  if (process.platform === 'win32' || process.platform === 'linux') {
    window.setMenuBarVisibility(false);
  }
  let shown = false;
  const showWindow = (reason: string) => {
    if (shown || window.isDestroyed()) return;
    shown = true;
    console.log(`[window] showing (${reason})`);
    window.show();
  };

  window.once('ready-to-show', () => showWindow('ready-to-show'));

  // Fallback: if ready-to-show never fires (renderer crash, blocked load),
  // show the window anyway so the user isn't stuck with a hidden process.
  setTimeout(() => showWindow('fallback-timeout'), 5000);

  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    console.error('[renderer] did-fail-load', { errorCode, errorDescription, scheme: describeUrlSchemeForLogging(validatedURL) });
    showWindow('did-fail-load');
  });
  // The renderer is the source of NDI frames, so a crash or hang blacks out
  // the receivers first, then recovers once automatically and prompts
  // (Reload / Quit) if it fails again inside the loop window.
  const recovery = createRendererRecovery({
    now: () => Date.now(),
    beforeRecovery: async () => { await blackoutNdiOutputs(); },
    reload: () => {
      recoveryState.markRecovered();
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
        title: APP_NAME,
        message: `${APP_NAME} stopped responding and could not recover automatically.`,
        detail: 'NDI outputs have been blanked. Reload the window to continue, or quit.',
        buttons: ['Reload', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      return result.response === 0 ? 'reload' : 'quit';
    },
    quit: () => app.quit(),
    isShuttingDown: () => isShuttingDown,
    isWindowDestroyed: () => window.isDestroyed(),
    log: (message, detail) => console.error(`[renderer-recovery] ${message}`, detail ?? ''),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
  window.once('closed', () => recovery.dispose());
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[renderer] render-process-gone', details);
    showWindow('render-process-gone');
    void recovery.onProcessGone(details).catch((error: unknown) => {
      console.error('[renderer-recovery] failed', error);
    });
  });
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('[renderer] preload-error', { preloadPath, message: error?.message, stack: error?.stack });
  });
  window.webContents.on('console-message', (event) => {
    // Under its own level, or the log would call a problem of the renderer information.
    const method = event.level === 'error' ? 'error' : event.level === 'warning' ? 'warn' : 'log';
    console[method](`[renderer:console] ${event.message} (${event.sourceId}:${event.lineNumber})`);
  });
  window.on('unresponsive', () => {
    console.warn('[window] unresponsive');
    recovery.onUnresponsive();
  });
  window.on('responsive', () => recovery.onResponsive());

  // Deny-by-default renderer trust boundary (issue #158): navigation may
  // only stay within the application's own origin, and new-window requests
  // are never fulfilled — an approved https: destination is instead handed
  // to the OS default browser via shell.openExternal, and window creation is
  // still denied either way. Never log the denied URL itself: a file: URL
  // can carry an absolute filesystem path.
  window.webContents.on('will-navigate', (event, url) => {
    if (isTrustedWebContentsUrl(url)) return;
    event.preventDefault();
    console.warn('[security] denied navigation to untrusted origin', { scheme: describeUrlSchemeForLogging(url) });
  });

  // Output windows, and Stream's projector and multiview windows (blank, named, hardened), are the only windows the
  // workbench may open. The stream host hardens every one of them.
  // Attaching also ends Stream's outputs when this page reloads or crashes: it was drawing them.
  streamHost.attachWindow(window);
  outputDisplays.attachWindow(window);
  outputShortcuts.attachWindow(window);
  window.webContents.setWindowOpenHandler((details) => {
    const outputWindow = outputDisplays.windowOpenPolicy(details);
    if (outputWindow) return outputWindow;
    const streamWindow = streamHost.windowOpenPolicy(details);
    if (streamWindow.action === 'allow') return streamWindow;
    const { url } = details;
    if (isApprovedExternalUrl(url)) {
      void shell.openExternal(url).catch(() => {
        console.warn('[window] failed to open external link', { scheme: describeUrlSchemeForLogging(url) });
      });
    } else {
      console.warn('[security] denied window-open request', { scheme: describeUrlSchemeForLogging(url) });
    }
    return { action: 'deny' };
  });

  // Closing the window ends the stream runtime's outputs, so a live stream or recording is confirmed first.
  window.on('close', (event) => {
    if (windowCloseApproved || quitGate.approved || !streamHost.started) return;
    event.preventDefault();
    if (windowCloseTask) return;
    windowCloseTask = quitGate.prepareWindowClose().then(async (proceed) => {
      if (!proceed) return;
      // Confirmed and saved: report any output that could not finish before closing.
      await streamHost.teardown().catch((error: unknown) => reportStreamTeardownError(error, isShuttingDown));
      if (quitGate.isForced) return;
      windowCloseApproved = true;
      if (!window.isDestroyed()) window.close();
    }).catch((error: unknown) => {
      console.error('[window] close preparation failed', error);
    }).finally(() => { windowCloseTask = null; });
  });
  // Windows session shutdown can bypass before-quit unless the window defers it.
  window.on('query-session-end', (event) => {
    event.preventDefault();
    if (!persistenceShutdownComplete) quitGate.forceQuit();
  });
  const requestReload = attachUnloadGate(window.webContents, streamHost, {
    isApproved: () => windowCloseApproved || quitGate.approved,
    isClosing: () => windowCloseTask !== null || quitGate.isPreparing,
    onError: showStreamSaveError,
    beforeReload: blackoutNdiOutputs,
    onReload: () => recoveryState.markRecovered(),
  });
  workbenchReloadHandlers.set(window, requestReload);

  const devServerUrl = getDevServerUrl();
  const load = devServerUrl
    ? window.loadURL(new URL(devServerUrl).toString())
    : window.loadFile(path.join(__dirname, '../renderer/index.html'));
  // Electron also rejects the load promise on did-fail-load or a cancelled
  // navigation. Avoid escalating either to a fatal unhandled rejection.
  void load.catch(() => showWindow('load-rejected'));
  window.on('closed', () => {
    windowCloseApproved = false;
    if (mainWindow === window) {
      mainWindow = null;
      if (!isShuttingDown) {
        void resetGpuOutput().then(() => { if (process.platform !== 'darwin') app.quit(); });
      }
    }
  });
}

app.whenReady().then(() => {
  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_ID);
  }

  // Deny every Chromium permission except local-fonts for the app's own pages.
  installPermissionPolicy(
    session.defaultSession,
    isTrustedWebContentsUrl,
    (permission) => console.warn('[permissions] denied renderer permission', { permission }),
    // Stream's camera, microphone, screen and speaker policy for the workbench window; denied until it starts.
    streamHost.permissions,
  );
  session.defaultSession.setDisplayMediaRequestHandler(streamHost.displayMediaHandler);
  // Before the window loads: a page cannot reach a scheme that is handled after it loaded.
  streamHost.registerMediaProtocol();
  unregisterStreamStart = registerStreamStartHandler(streamHost, () => (isShuttingDown ? null : mainWindow));
  outputDisplays.start();
  outputShortcuts.start();
  stopPuttingLiveFirst = putLiveFirst(() => {
    const { streamOutputs, recordings, ndiSending } = streamHost.liveActivity();
    return streamOutputs > 0 || recordings > 0 || ndiSending === true || Object.values(ndiService?.getOutputState() ?? {}).some(Boolean);
  });

  // Managed media only (issue #159): the URL carries an opaque capability id
  // that `resolveTrustedCastMediaRequest` resolves through the main-owned
  // registry. Denials log the reason code alone — never the URL, which for the
  // pre-#159 encoded-path form would be an absolute filesystem path.
  protocol.handle('cast-media', (request) => {
    const resolved = resolveTrustedCastMediaRequest(request);
    if (!resolved.ok) {
      console.warn('[cast-media] denied media request', { reason: resolved.reason });
      return createForbiddenResponse();
    }

    return fetchMediaResponse(resolved.filePath, request, fetchSessionMedia).catch((error: unknown) => {
      console.error('[cast-media] Failed to fetch local media', error);
      return createNotFoundResponse();
    });
  });

  const iconPngPath = path.join(
    app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../resources'),
    process.platform === 'darwin' ? 'icon-mac.png' : 'icon.png',
  );

  if (process.platform === 'darwin') {
    app.dock?.setIcon(nativeImage.createFromPath(iconPngPath));
  }

  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    ...(process.platform === 'linux' ? { iconPath: iconPngPath } : {}),
  });

  Menu.setApplicationMenu(createApplicationMenu());
  const initialNdiConfigs = ndiConfigStore.load();
  try {
    ndiService = new NdiServiceProxy({
      outputConfigs: initialNdiConfigs,
      onOutputConfigsChanged: () => ndiGpuOutput?.invalidate(),
      hostModulePath: path.join(__dirname, 'ndi-host.js'),
    });
  } catch (error) {
    console.error('[Main process NDI init failed — continuing without NDI]', error);
    ndiService = new NoopNdiService(initialNdiConfigs,
      'NDI output service could not start. Restart LumaCast to use NDI outputs again.',
      { hostRestartRequired: true });
  }
  if (ndiService instanceof NdiServiceProxy) ndiGpuOutput = new NdiGpuOutput(ndiService, __dirname);
  const databasePath = path.join(userDataPath, 'lumacast.sqlite');
  persistenceService = startPersistenceShell({
    createService: () => {
      const service = new PersistenceServiceProxy({
        transport: forkPersistenceHost(path.join(__dirname, 'persistence-host.js')),
        repositoryOptions: {
          dbPath: databasePath,
          userDataPath,
          documentsPath: documentsDataDir,
        },
        onFatal: (error) => quitAfterLibraryFailure(error, databasePath),
        onShutdownDelayed: () => {
          for (const window of BrowserWindow.getAllWindows()) {
            // Stream's projector, multiview and browser-source windows stay up until their outputs end.
            if (!window.isDestroyed() && !streamHost.isHelperWindow(window)) window.hide();
          }
        },
      });
      service.onProgress(({ requestId: _requestId, ...progress }) => {
        reportPersistenceProgress(progress);
      });
      return service;
    },
    registerHandlers: (service) => registerIpcHandlers(
      readAhead(service),
      ndiService!,
      () => mainWindow,
      {
        onPersistenceProgress: reportPersistenceProgress,
        getLatestPersistenceProgress: () => latestPersistenceProgress,
        recoveryState,
        publishNdiGpuScene: (snapshot) => ndiGpuOutput?.publish(snapshot),
        saveNdiOutputConfigs: (configs) => ndiConfigStore.save(configs),
        getRecordingDirectory: () => streamHost.recordingDirectory(),
        session: {
          openDatabase: (dbPath, onFatal) => new PersistenceServiceProxy({
            transport: forkPersistenceHost(path.join(__dirname, 'persistence-host.js')),
            repositoryOptions: { dbPath, userDataPath, documentsPath: documentsDataDir, seed: false },
            onFatal,
          }),
          isBroadcasting: () => {
            const { streamOutputs, recordings } = streamHost.liveActivity();
            return streamOutputs > 0 || recordings > 0;
          },
          onFollowHost: () => {
            void streamHost.teardown().catch((error: unknown) => reportStreamTeardownError(error, true));
          },
        },
        createNdiFrameTransport: (name) => (
          ndiService instanceof NdiServiceProxy
            ? ndiService.createFrameTransport(name)
            : null
        ),
        createNdiAudioTransport: (name) => (
          ndiService instanceof NdiServiceProxy
            ? ndiService.createAudioTransport(name)
            : null
        ),
      },
    ),
    createWindow: createMainWindow,
  });
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      void (ndiGpuResetPromise ?? Promise.resolve()).then(() => {
        if (isShuttingDown || (mainWindow && !mainWindow.isDestroyed())) return;
        if (ndiService instanceof NdiServiceProxy && !ndiGpuOutput) ndiGpuOutput = new NdiGpuOutput(ndiService, __dirname);
        createMainWindow();
      });
    }
  });
}).catch((error) => {
  quitAfterFatalMainProcessError('app.whenReady failure', error);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  // Confirmation and the stream save come first: cancelling must leave NDI and every output running.
  if (!quitGate.handleBeforeQuit(event)) return;
  const wasShuttingDown = isShuttingDown;
  isShuttingDown = true;
  teardownNdi('before-quit');
  if (persistenceShutdownComplete) return;
  event.preventDefault();
  if (persistenceShutdownPromise) return;

  // Order matters for edit safety: stop producers of new writes (agent runs,
  // MCP clients), let every request already accepted by the persistence proxy
  // settle, and only then ask the host to close. `destroy` rejects new calls,
  // so skipping the drain would drop an in-flight edit.
  persistenceShutdownPromise = (async () => {
    // Stream outputs end first (recordings finalize), then Cast's own drain.
    await streamHost.teardown().catch((error: unknown) => {
      reportStreamTeardownError(error, wasShuttingDown);
    });
    streamHost.killAll();
    await disposeIpcHandlers().catch((error: unknown) => {
      console.error('[Main process IPC shutdown failure]', error);
    });
    await persistenceService?.whenIdle(PERSISTENCE_DRAIN_TIMEOUT_MS);
    await Promise.all([persistenceService?.destroy(2_000), ndiTeardownPromise]);
  })()
    .catch((error) => {
      console.error('[Main process persistence shutdown failure]', error);
    })
    .finally(() => {
      persistenceShutdownComplete = true;
      app.quit();
    });
});

app.on('will-quit', () => {
  streamHost.killAll();
  unregisterStreamStart?.();
  outputDisplays.stop();
  outputShortcuts.stop();
  stopPuttingLiveFirst?.();
  streamHost.unregister();
  teardownNdi('will-quit');
});
