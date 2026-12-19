import { app, BrowserWindow, dialog, protocol, session, shell } from 'electron';
import path from 'node:path';
import { LibraryStore } from './library-store';
import { createMediaProtocolHandler, MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES } from './media-scheme';
import { audioDialogExtensions, registerSoundboardIpc } from './ipc';
import { isTrustedRendererUrl, resolveDevServerOrigin } from '@lumacast/desktop';
import { denyAllPermissions } from './permissions';
import { DATA_DIR_ENV, prepareUserDataDirectory, resolveDataDirectory } from './user-data';
import { createMainWindow } from './window';

protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: MEDIA_SCHEME_PRIVILEGES }]);
const dataDir = resolveDataDirectory({
  appData: app.getPath('appData'),
  envOverride: process.env[DATA_DIR_ENV],
  switchOverride: app.commandLine.getSwitchValue('user-data-dir'),
});
app.setName('LumaSoundboard');
try {
  prepareUserDataDirectory(dataDir, (name, value) => app.setPath(name, value));
} catch (error) {
  console.error('[main] could not prepare user data directory', error);
  dialog.showErrorBox('LumaSoundboard could not start', error instanceof Error ? error.message : String(error));
  app.quit();
  throw error;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  let mainWindow: BrowserWindow | null = null;
  const store = new LibraryStore(dataDir);
  const rendererFile = path.join(__dirname, '../renderer/index.html');
  const devServerOrigin = resolveDevServerOrigin(process.env.ELECTRON_RENDERER_URL);
  const unregisterIpc = registerSoundboardIpc(store, {
    async chooseAudioFiles() {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Audio', extensions: audioDialogExtensions() }],
      });
      return result.canceled ? null : result.filePaths;
    },
    async choosePortableBoardImportDirectory() {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Import a soundboard folder',
        buttonLabel: 'Import Board',
        defaultPath: app.getPath('documents'),
        properties: ['openDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    async choosePortableBoardExportParent() {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose a folder for the portable board',
        buttonLabel: 'Choose Folder',
        defaultPath: app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    revealPortableBoardDirectory(directory) {
      try { shell.showItemInFolder(path.join(directory, 'board.json')); }
      catch (error) { console.warn('[soundboard] could not reveal the exported board folder', error); }
    },
  }, () => mainWindow?.webContents ?? null, (url) => isTrustedRendererUrl(url, { packagedRendererFile: rendererFile, devServerOrigin }));

  app.on('second-instance', () => { mainWindow?.show(); mainWindow?.focus(); });
  app.whenReady().then(async () => {
    denyAllPermissions(session.defaultSession);
    await protocol.handle(MEDIA_SCHEME, createMediaProtocolHandler(dataDir, (soundId) => store.soundFileName(soundId)));
    mainWindow = createMainWindow();
    mainWindow.on('closed', () => { mainWindow = null; });
  }).catch((error) => {
    console.error('[main] startup failed', error);
    dialog.showErrorBox('LumaSoundboard could not start', error instanceof Error ? error.message : String(error));
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', unregisterIpc);
}
