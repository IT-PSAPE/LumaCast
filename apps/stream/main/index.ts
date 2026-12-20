import signInIcon from '../resources/icon.svg?raw';
import { app, dialog, nativeImage, protocol, session, type BrowserWindow } from 'electron';
import path from 'node:path';
import { STREAM_HOST_SCHEMES, ShutdownCoordinator, applyApplicationMenu, attachUnloadGate, createStreamHost, resolveStreamHostResources } from '@lumacast/stream-host';
import { IPC_CHANNELS, toStreamPlatform } from '@lumacast/stream-model';
import { isTrustedRendererUrl, resolveDevServerOrigin } from '@lumacast/desktop';
import { createMainWindow } from './window';
import { resolveDataDirectory } from './data-directory';

protocol.registerSchemesAsPrivileged([...STREAM_HOST_SCHEMES]);
app.setName('LumaStream');
const dataDirectory = resolveDataDirectory({ appData: app.getPath('appData'), env: process.env, argv: process.argv });
app.setPath('userData', path.join(dataDirectory, 'user-data'));

let mainWindow: BrowserWindow | null = null;
const rendererFile = path.join(__dirname, '../renderer/index.html');
const devServerOrigin = resolveDevServerOrigin(process.env.ELECTRON_RENDERER_URL);
const isTrustedUrl = (url: string) => isTrustedRendererUrl(url, { packagedRendererFile: rendererFile, devServerOrigin });
const iconFile = path.join(app.getAppPath(), 'resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const streamHost = createStreamHost({
  dataDirectory,
  // The host package owns the native helpers, media engine and notices; unpackaged runs read them from its directory.
  resources: resolveStreamHostResources({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    hostRoot: path.resolve(app.getAppPath(), '../../packages/stream-host'),
    platform: toStreamPlatform(process.platform),
    bundleDirectory: __dirname,
    ndiHostFile: 'ndi-host.js',
    presentationWorkerFile: 'presentation-worker.js',
    rendererEntry: rendererFile,
  }),
  getWindow: () => mainWindow,
  isTrustedUrl,
  signInIcon,
  // Literal `process.env.X` reads, so the build can replace the public client IDs.
  env: {
    LUMASTREAM_GOOGLE_CLIENT_ID: process.env.LUMASTREAM_GOOGLE_CLIENT_ID,
    LUMASTREAM_GOOGLE_CLIENT_SECRET: process.env.LUMASTREAM_GOOGLE_CLIENT_SECRET,
    LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: process.env.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID,
    LUMASTREAM_ZOOM_CLIENT_ID: process.env.LUMASTREAM_ZOOM_CLIENT_ID,
    LUMASTREAM_ZOOM_CLIENT_SECRET: process.env.LUMASTREAM_ZOOM_CLIENT_SECRET,
  },
  windowIcon: iconFile,
});
streamHost.start();

let closeTask: Promise<void> | null = null;
let closeApproved = false;
const showSaveError = (error: unknown) => {
  dialog.showErrorBox('Stream could not save your work', error instanceof Error ? error.message : 'Stream work could not be saved. Try closing Stream again.');
};
const shutdown = new ShutdownCoordinator({
  liveActivity: () => streamHost.liveActivity(),
  confirmLive: (activity) => streamHost.confirmQuit(activity),
  flush: () => streamHost.flush(),
  teardown: () => streamHost.teardown(),
  killAll: () => streamHost.killAll(),
  prepareForTermination: () => streamHost.prepareForTermination(),
  quit: () => app.quit(),
  onError: (error, phase, forced) => {
    if (forced) {
      console.error(`[stream] forced shutdown ${phase} failed`, error);
    } else if (phase === 'teardown') {
      console.error('[stream] output teardown failed', error);
      dialog.showErrorBox('Stream could not finish stopping outputs', error instanceof Error ? error.message : 'Check the recording directory before restarting Stream.');
    } else {
      showSaveError(error);
    }
  },
});
app.on('before-quit', (event) => shutdown.handleBeforeQuit(event));
// Termination signals and process exit never leave encoder or helper children behind.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => shutdown.forceQuit());
process.on('exit', () => shutdown.handleProcessExit());

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      app.dock?.setIcon(nativeImage.createFromPath(path.join(app.getAppPath(), 'resources/icon-mac.png')));
    }
    streamHost.start();
    streamHost.registerMediaProtocol();
  }).then(() => {
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      callback(streamHost.permissions.request(webContents, permission, details));
    });
    session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) => (
      webContents !== null && streamHost.permissions.check(webContents, permission, details)
    ));
    session.defaultSession.setDisplayMediaRequestHandler(streamHost.displayMediaHandler);
    mainWindow = createMainWindow(streamHost);
    mainWindow.on('close', (event) => {
      if (closeApproved || shutdown.isComplete) return;
      event.preventDefault();
      if (closeTask || shutdown.isShuttingDown) return;
      closeTask = shutdown.prepareWindowClose().then((proceed) => {
        if (!proceed) return;
        closeApproved = true;
        mainWindow?.close();
      }).catch(showSaveError).finally(() => { closeTask = null; });
    });
    // Windows session shutdown skips app's before-quit; cancel the session
    // close and enter the same graceful persistence/output teardown path.
    mainWindow.on('query-session-end', (event) => { event.preventDefault(); shutdown.forceQuit(); });
    attachUnloadGate(mainWindow.webContents, streamHost, {
      isApproved: () => closeApproved || shutdown.isComplete,
      isClosing: () => closeTask !== null || shutdown.isShuttingDown,
      onError: showSaveError,
    });
    mainWindow.on('closed', () => { mainWindow = null; });
    // Replaces Electron's generic default application menu immediately; the
    // renderer sends its real File/Edit/.../Help template (see
    // `stream:set-application-menu`) a moment after mount.
    applyApplicationMenu([], (id) => {
      const contents = mainWindow?.webContents;
      if (contents && !contents.isDestroyed()) contents.send(IPC_CHANNELS.menuAction, id);
    });
  }).catch((error) => {
    console.error('[stream] startup failed', error);
    app.quit();
  });
  app.on('second-instance', () => { mainWindow?.show(); mainWindow?.focus(); });
  app.on('window-all-closed', () => app.quit());
} else {
  app.quit();
}

app.on('will-quit', (event) => {
  shutdown.handleWillQuit(event);
  if (!shutdown.isComplete) return;
  streamHost.unregister();
});
