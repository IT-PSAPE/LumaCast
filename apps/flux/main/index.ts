import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  session,
} from 'electron';
import path from 'node:path';
import { mkdir, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { imageExtensions, isRawFile } from '@lumacast/photo-model';
import { configureRawDecoder, inspectImage, RenderPool } from '@lumacast/photo-imaging';
import { Commands, PhotoService } from '@lumacast/photo-library';
import { CatalogRecoveryDeclined, openCatalogWithRecovery } from './catalog-recovery';
import { APP_IDENTITY } from './app-identity';
import { createMainWindow, RENDERER_INDEX_PATH } from './window';
import { resolveUserData } from './user-data';
import { resolveImagingResources } from './imaging/paths';
import { CATALOG_CHANGE_CHANNEL, MENU_COMMAND_CHANNEL } from './ipc-channels';
import { installApplicationMenu } from './application-menu';
import { startMcp } from './mcp/server';
import { createChangeBroadcaster } from './change-broadcast';
import { AgentSettingsController } from './agent-settings';
import { registerFluxIpc } from './ipc';
import { LUMAFLUX_SCHEME, LUMAFLUX_SCHEME_PRIVILEGES, createLumafluxProtocol, THUMBNAIL_SIZE } from './lumaflux-protocol';
import { PreviewStore } from './preview-store';
import { denyAllPermissions } from './permissions';
import { throttle } from './throttle';
import { isTrustedRendererUrl, popupApplicationMenu, resolveDevServerOrigin } from '@lumacast/desktop';

// The `lumaflux:` scheme serves thumbnails and viewer previews to <img>
// elements. Privileges cannot be granted after `app.whenReady()`.
protocol.registerSchemesAsPrivileged([{ scheme: LUMAFLUX_SCHEME, privileges: { ...LUMAFLUX_SCHEME_PRIVILEGES } }]);

// User data must be pinned before anything reads it, and before the single
// instance lock, so a second launch is judged against the same directory.
const userData = resolveUserData({
  packaged: app.isPackaged,
  appData: app.getPath('appData'),
  override: process.env.LUMAFLUX_DATA_DIR,
});
app.setName(userData.name);
app.setPath('userData', userData.dir);

// Both worker entry points are resolved from this bundle's own __dirname, so a
// packaged build loads them from inside its own asar/out tree and never from a
// repository path.
const resources = resolveImagingResources(__dirname);
// The RAW decoder spawns a disposable worker per decode; the main process
// never decodes itself, so the location is configured here as well as in the
// render worker (each process has its own module instance).
configureRawDecoder(resources.rawDecoderEntry);

/** Re-check originals on focus no more often than this. */
const FOCUS_RECHECK_INTERVAL_MS = 5_000;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let window: BrowserWindow | undefined;
  let pool: RenderPool | undefined;
  let commands: Commands | undefined;
  let agent: AgentSettingsController | undefined;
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

  const clientConfig = (configPath: string): string =>
    JSON.stringify(
      {
        mcpServers: {
          lumaflux: {
            command: 'node',
            args: [
              app.isPackaged ? path.join(process.resourcesPath, 'mcp/stdio.mjs') : resources.mcpStdioEntry,
              configPath,
            ],
          },
        },
      },
      null,
      2,
    );

  const sendToWindow = (channel: string, ...args: unknown[]) => {
    if (window && !window.isDestroyed()) window.webContents.send(channel, ...args);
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

      const renderPool = new RenderPool(undefined, resources.renderWorkerEntry);
      pool = renderPool;
      const inspectPhoto = (file: string) =>
        isRawFile(file) ? renderPool.inspect(file) : inspectImage(file);
      // The native dialog is the blocking acknowledgement; this keeps what was
      // lost visible in the window afterwards (taken once by the renderer).
      let restoredNotice: { damagedPath: string } | null = null;
      const service = await openCatalogWithRecovery(path.join(dataDir, 'catalog.json'), {
        open: (catalogPath) => PhotoService.open(catalogPath, inspectPhoto),
        startFresh: (catalogPath) => PhotoService.startFresh(catalogPath, inspectPhoto),
        confirmStartFresh: async (detail, catalogPath) => {
          const { response } = await dialog.showMessageBox({
            type: 'error',
            title: 'Photo catalog damaged',
            message: 'Your photo catalog is damaged and no backup could restore it.',
            detail: `${detail}\n\nStarting fresh keeps your original photos untouched and sets the damaged catalog aside next to ${path.basename(catalogPath)}. Your edits and ratings in the catalog are not carried over.`,
            buttons: ['Start fresh', 'Quit'],
            defaultId: 1,
            cancelId: 1,
          });
          return response === 0;
        },
        notifyRestored: (restoredPath, reason) => {
          if (reason === 'damaged') restoredNotice = { damagedPath: restoredPath };
          void dialog.showMessageBox({
            type: 'info',
            title: 'Catalog restored',
            message:
              reason === 'missing'
                ? 'Your photo catalog file was missing, so Flux restored the last backup.'
                : 'Your photo catalog was damaged, so Flux restored the last backup.',
            detail:
              reason === 'missing'
                ? `The most recent changes may be missing. The backup used is ${restoredPath}.`
                : `The most recent changes may be missing. The damaged file was kept at ${restoredPath}.`,
          });
        },
      });
      const activeCommands = new Commands(service, (p, r, o) => renderPool.render(p, r, o));
      commands = activeCommands;

      const settings = new AgentSettingsController({
        dataDir,
        token,
        commands: activeCommands,
        clientConfig,
        start: startMcp,
      });
      agent = settings;
      await settings.restore();

      // A failed render is the cue to re-check whether the original still exists.
      const recheck = (id: string) => void service.refreshMissing([id]).catch(() => {});
      const previews = new PreviewStore();
      const lumaflux = createLumafluxProtocol({
        photo: (id) => service.photo(id),
        photoIds: () => service.photoIds(),
        stat: (file) => stat(file),
        renderThumbnail: (id, recipe, size) => activeCommands.preview(id, recipe, size ?? THUMBNAIL_SIZE),
        onRenderFailure: recheck,
        previews,
      });
      protocol.handle(LUMAFLUX_SCHEME, (request) => lumaflux.handle(request));

      // Every notification to the renderer goes through this one broadcaster.
      const changes = createChangeBroadcaster({
        send: () => sendToWindow(CATALOG_CHANGE_CHANNEL),
        prune: () => lumaflux.prune(),
      });
      broadcaster = changes;
      service.on('change', changes.onChange);

      removeIpc = registerFluxIpc({
        ipc: ipcMain,
        getContents: () => window?.webContents ?? null,
        isTrustedUrl,
        commands: activeCommands,
        previews,
        onPreviewFailure: recheck,
        recovery: {
          take: () => {
            const notice = restoredNotice;
            restoredNotice = null;
            return notice;
          },
        },
        showApplicationMenu: async (x, y) => {
          if (window) await popupApplicationMenu(window, x, y);
        },
        agent: { state: () => settings.state(), update: (enabled, roots) => settings.update(enabled, roots) },
        dialogs: {
          chooseImport: async (folder) =>
            (
              await dialog.showOpenDialog(window!, {
                properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
                filters: folder ? undefined : [{ name: 'Photos', extensions: imageExtensions }],
              })
            ).filePaths,
          chooseDirectory: async () =>
            (await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] }))
              .filePaths[0] ?? null,
          chooseRelink: async () =>
            (
              await dialog.showOpenDialog(window!, {
                properties: ['openFile'],
                filters: [{ name: 'Photos', extensions: imageExtensions }],
              })
            ).filePaths[0] ?? null,
        },
      });

      installApplicationMenu({
        platform: process.platform,
        isPackaged: app.isPackaged,
        emit: (command) => sendToWindow(MENU_COMMAND_CHANNEL, command),
      });

      const recheckAll = throttle(() => void service.refreshMissing().catch(() => {}), FOCUS_RECHECK_INTERVAL_MS);
      const openWindow = () => {
        window = createMainWindow();
        window.on('focus', recheckAll);
        window.on('closed', () => {
          window = undefined;
        });
      };
      openWindow();

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) openWindow();
      });
    })
    .catch((error: unknown) => {
      if (error instanceof CatalogRecoveryDeclined) {
        app.quit();
        return;
      }
      dialog.showErrorBox('Lumaflux could not start', (error as Error).stack ?? String(error));
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Quit is deferred once so in-flight work can drain: queued exports are
  // cancelled, the agent endpoint and image workers are closed, and the
  // connection file (which holds the live token) is removed from disk.
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    broadcaster?.dispose();
    removeIpc?.();
    void (async () => {
      try {
        commands?.exports.cancelAll();
        await agent?.close();
        await pool?.close();
        await commands?.exports.idle();
        await commands?.service.close();
      } finally {
        app.quit();
      }
    })();
  });
}
