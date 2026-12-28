import { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, nativeImage, protocol, safeStorage, session, shell, utilityProcess } from 'electron';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { imageExtensions, isRawFile } from '@lumacast/photo-model';
import { Commands } from '@lumacast/photo-library';
import { isTrustedRendererUrl, popupApplicationMenu, resolveDevServerOrigin } from '@lumacast/desktop';
import { APP_IDENTITY } from './app-identity';
import { createAssistant, type Assistant } from './assistant';
import { installApplicationMenu } from './application-menu';
import { CatalogRecoveryDeclined, openCatalogWithRecovery } from './catalog-recovery';
import { createChangeBroadcaster } from './change-broadcast';
import { EngineClient, type EngineHost } from './engine/client';
import { registerFluxIpc } from './ipc';
import { CATALOG_CHANGE_CHANNEL, ENGINE_PORT_CHANNEL, MENU_COMMAND_CHANNEL } from './ipc-channels';
import { createLumafluxProtocol, LUMAFLUX_SCHEME, LUMAFLUX_SCHEME_PRIVILEGES } from './lumaflux-protocol';
import { denyAllPermissions } from './permissions';
import { throttle } from './throttle';
import { Thumbnails } from './thumbnails';
import { resolveUserData } from './user-data';
import { createMainWindow, RENDERER_INDEX_PATH } from './window';

// The `lumaflux:` scheme serves thumbnails to <img> elements.
protocol.registerSchemesAsPrivileged([{ scheme: LUMAFLUX_SCHEME, privileges: { ...LUMAFLUX_SCHEME_PRIVILEGES } }]);

// User data must be pinned before anything reads it, and before the single
// instance lock, so a second launch is judged against the same directory.
app.setName(APP_IDENTITY.name);
app.setPath('userData', resolveUserData({ packaged: app.isPackaged, appData: app.getPath('appData'), override: process.env.LUMAFLUX_DATA_DIR }));

/** Longest side of a camera's own picture on the stage. */
const PREVIEW_EDGE = 2048;
/** Re-check originals on focus no more often than this. */
const FOCUS_RECHECK_INTERVAL_MS = 5_000;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let window: BrowserWindow | undefined;
  let engine: EngineClient | undefined;
  let commands: Commands | undefined;
  let assistant: Assistant | undefined;
  let broadcaster: ReturnType<typeof createChangeBroadcaster> | undefined;
  let removeIpc: (() => void) | undefined;
  let quitting = false;

  const dataDir = app.getPath('userData');
  // 32 random bytes, generated per launch, never written anywhere but the
  // 0600 connection file inside user data. The loopback MCP endpoint requires
  // it as a bearer token.
  const token = randomBytes(32).toString('hex');
  const devServerOrigin = resolveDevServerOrigin(process.env.ELECTRON_RENDERER_URL);
  const isTrustedUrl = (url: string) =>
    isTrustedRendererUrl(url, { packagedRendererFile: RENDERER_INDEX_PATH, devServerOrigin });

  const sendToWindow = (channel: string, ...args: unknown[]) => {
    if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
  };

  // Pixels go from the engine's process to the window over their own channel.
  const connectWindowToEngine = () => {
    if (!engine || !window || window.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    engine.connectWindow(port1);
    window.webContents.postMessage(ENGINE_PORT_CHANNEL, null, [port2]);
  };

  app.on('second-instance', () => {
    window?.show();
    window?.focus();
  });

  app
    .whenReady()
    .then(async () => {
      denyAllPermissions(session.defaultSession);
      if (process.platform === 'darwin') {
        app.dock?.setIcon(nativeImage.createFromPath(path.join(app.getAppPath(), 'resources/icon-mac.png')));
      }
      if (process.platform === 'win32') app.setAppUserModelId(APP_IDENTITY.id);
      app.setAboutPanelOptions({ applicationName: APP_IDENTITY.name, applicationVersion: app.getVersion() });

      await mkdir(dataDir, { recursive: true });

      // The native dialog is the blocking acknowledgement; this keeps what was
      // lost visible in the window afterwards (taken once by the renderer).
      let damagedLibrary: string | null = null;
      let sayRestored = false;
      const service = await openCatalogWithRecovery(path.join(dataDir, 'catalog.json'), {
        confirmStartFresh: async (detail, catalogPath) => {
          const { response } = await dialog.showMessageBox({
            type: 'error',
            title: 'Library damaged',
            message: 'Your library is damaged and no backup could restore it.',
            detail: `${detail}\n\nStarting fresh keeps your original photos untouched and sets the damaged library aside next to ${path.basename(catalogPath)}. Your edits and ratings are not carried over.`,
            buttons: ['Start fresh', 'Quit'],
            defaultId: 1,
            cancelId: 1,
          });
          return response === 0;
        },
        notifyRestored: (restoredPath, reason) => {
          if (reason === 'damaged') {
            damagedLibrary = restoredPath;
            sayRestored = true;
          }
          void dialog.showMessageBox({
            type: 'info',
            title: 'Library restored',
            message:
              reason === 'missing'
                ? 'Your library file was missing, so LumaFlux restored the last backup.'
                : 'Your library was damaged, so LumaFlux restored the last backup.',
            detail:
              reason === 'missing'
                ? `The most recent changes may be missing. The backup used is ${restoredPath}.`
                : `The most recent changes may be missing. The damaged file was kept at ${restoredPath}.`,
          });
        },
      });
      const engineClient = new EngineClient(
        () => utilityProcess.fork(path.join(__dirname, 'engine/host.js'), [], { serviceName: 'LumaFlux engine' }) as unknown as EngineHost,
        connectWindowToEngine,
      );
      engine = engineClient;
      const thumbnails: Thumbnails = new Thumbnails(path.join(dataDir, 'thumbnails'), engineClient.engine, () => activeCommands.exports.idle());
      const activeCommands: Commands = new Commands(service, engineClient.engine, {
        copies: { settingsFile: path.join(dataDir, 'copy-folder.json'), folder: path.join(app.getPath('pictures'), 'LumaFlux') },
        // A RAW file is slow to read, so its picture is made in the same go.
        beforeMeasure: async (photo) => isRawFile(photo.path) && thumbnails.get(photo, 'background'),
      });
      commands = activeCommands;

      const syncPaths = () => {
        const photos = service.allPhotos();
        engineClient.setPaths(photos);
        thumbnails.follow(photos);
      };
      syncPaths();
      const changes = createChangeBroadcaster(() => sendToWindow(CATALOG_CHANGE_CHANNEL));
      broadcaster = changes;
      service.on('change', () => syncPaths());
      service.on('change', changes.onChange);

      const activeAssistant = createAssistant({
        dataDir,
        token,
        bridge: app.isPackaged ? path.join(process.resourcesPath, 'mcp/stdio.mjs') : path.join(__dirname, '../mcp/stdio.mjs'),
        safeStorage,
        commands: activeCommands,
        thumbnails,
        engine: engineClient.engine,
        window: () => window,
      });
      assistant = activeAssistant;
      await activeAssistant.mcp.start();

      const lumaflux = createLumafluxProtocol({
        photo: (id) => service.photo(id),
        thumbnail: (photo) => thumbnails.show(photo),
        last: (photo) => thumbnails.last(photo),
        preview: async (photo) => (isRawFile(photo.path) ? engineClient.engine.embeddedPreview(photo.path, PREVIEW_EDGE) : null),
        onFailure: (id) => void activeCommands.originals.check([id]).catch(() => {}),
      });
      protocol.handle(LUMAFLUX_SCHEME, lumaflux);

      removeIpc = registerFluxIpc({
        ipc: ipcMain,
        getContents: () => window?.webContents ?? null,
        isTrustedUrl,
        commands: activeCommands,
        takeRecoveryNotice: () => {
          const say = sayRestored;
          sayRestored = false;
          return say;
        },
        revealDamagedLibrary: () => {
          if (damagedLibrary) shell.showItemInFolder(damagedLibrary);
        },
        showApplicationMenu: async (x, y) => {
          if (window) await popupApplicationMenu(window, x, y);
        },
        assistant: activeAssistant,
        revealExport: (jobId) => {
          const [first] = activeCommands.exports.get(jobId).outputs;
          if (first) shell.showItemInFolder(first);
        },
        dialogs: {
          chooseImport: async (folder) =>
            (
              await dialog.showOpenDialog(window!, {
                properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
                filters: folder ? undefined : [{ name: 'Photos', extensions: imageExtensions }],
              })
            ).filePaths,
          chooseDirectory: async () =>
            (await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] ?? null,
        },
      });

      installApplicationMenu({
        platform: process.platform,
        isPackaged: app.isPackaged,
        emit: (command) => sendToWindow(MENU_COMMAND_CHANNEL, command),
      });

      const recheckAll = throttle(() => void activeCommands.originals.check().catch(() => {}), FOCUS_RECHECK_INTERVAL_MS);
      const openWindow = () => {
        window = createMainWindow();
        window.on('focus', recheckAll);
        window.webContents.on('dom-ready', connectWindowToEngine);
        window.on('closed', () => {
          window = undefined;
        });
      };
      openWindow();
      recheckAll();
      activeCommands.originals.watchFolders();
      activeCommands.measurer.start();
      activeCommands.importer.resume();
      void thumbnails.tidy();

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) openWindow();
      });
    })
    .catch((error: unknown) => {
      if (error instanceof CatalogRecoveryDeclined) {
        app.quit();
        return;
      }
      dialog.showErrorBox('LumaFlux could not start', (error as Error).stack ?? String(error));
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Quit waits once for work under way: exports stop after a question, the
  // library is written, and the connection file with the live token is removed.
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (commands?.exports.busy() && !confirmStopExport()) return;
    quitting = true;
    void (async () => {
      try {
        await assistant?.close();
        await commands?.close();
        broadcaster?.dispose();
        removeIpc?.();
        engine?.close();
      } finally {
        app.quit();
      }
    })();
  });
  const confirmStopExport = () =>
    dialog.showMessageBoxSync({
      type: 'question',
      message: 'Photos are still being exported.',
      detail: 'Quitting stops the export. Photos already exported are kept.',
      buttons: ['Keep Exporting', 'Quit'],
      defaultId: 0,
      cancelId: 0,
    }) === 1;
}
