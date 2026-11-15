import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  protocol,
  shell,
  type OpenDialogOptions,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_FILE_EXTENSION } from '../shared/project';
import type { CueFileFormat, ImportKind } from '../shared/desktop-api';
import { APP_IDENTITY } from './app-identity';
import { installApplicationMenu, rebuildRecentMenu, RELEASES_URL, setEditableFocus } from './application-menu';
import { isApprovedExternalUrl } from './navigation-policy';
import { ExportSinkRegistry } from './export-sink';
import {
  DocumentDirtyTracker,
  createIpcHandlers,
  ProjectPathGrants,
  registerIpc,
  sendMenuCommand,
  sendOpenProjectRequest,
  type IpcDeps,
  type IpcDialogs,
} from './ipc';
import { MediaAdmissions, MEDIA_EXTENSIONS_BY_KIND, MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES, createMediaProtocolHandler } from './media-scheme';
import { PROJECT_DIALOG_FILTERS, RecentProjectsStore, readProjectFile, readTextFileWithLimit, writeProjectFile, writeTextFile } from './project-io';
import { RecoveryStore } from './recovery-store';
import { PortableCopyJobRegistry } from './portable-project-copy';
import { ChordWindowWork } from './window-work';
import { PORTABLE_COPY_PROGRESS_CHANNEL } from './ipc-channels';
import { resolveUserData } from './user-data';
import { createMainWindow } from './window';
import { WindowController } from './window-controller';

// Registered before app.whenReady(): privileges cannot be granted afterwards.
// `standard` keeps `lumachord://` same-origin with the renderer document
// (covered by the default-src 'self' CSP); `bypassCSP: false` is explicit —
// media served this way is still subject to the renderer's CSP.
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: MEDIA_SCHEME_PRIVILEGES }]);

// User data must be pinned before anything reads it, and before the single
// instance lock, so a second launch is judged against the same directory.
const userData = resolveUserData({
  packaged: app.isPackaged,
  appData: app.getPath('appData'),
  override: process.env.LUMACHORD_DATA_DIR,
});
app.setName(userData.name);
app.setPath('userData', userData.dir);

const MEDIA_KIND_LABEL: Record<ImportKind, string> = {
  audio: 'Audio',
  image: 'Image',
  video: 'Video',
  cues: 'Lyrics',
};

const CUE_FORMAT_LABEL: Record<CueFileFormat, string> = {
  csv: 'CSV',
  lrc: 'LRC',
  srt: 'SRT',
};

/** A `.lumachord` path passed on the command line (Windows/Linux open-with),
 *  as opposed to macOS's `open-file` event. Returns the first match. */
function extractProjectPathFromArgv(argv: string[]): string | null {
  const suffix = `.${PROJECT_FILE_EXTENSION}`.toLowerCase();
  return argv.find((arg) => arg.toLowerCase().endsWith(suffix)) ?? null;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const admissions = new MediaAdmissions();
  const windows = new WindowController({
    createWindow: () => createMainWindow(),
    createSinks: () => new ChordWindowWork(
      new ExportSinkRegistry(),
      new PortableCopyJobRegistry((progress) => {
        const mainWindow = getWindow();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(PORTABLE_COPY_PROGRESS_CHANNEL, progress);
      }),
    ),
    sendCloseRequest: (window) => sendMenuCommand(window as BrowserWindow, 'close'),
    sendOpenRequest: (window, filePath) => sendOpenProjectRequest(window as BrowserWindow, filePath),
    quitApp: () => app.quit(),
    onError: (message, error) => console.error(`[main] ${message}`, error),
  });
  // The controller returns the window it was handed; dialogs and menus need
  // the concrete BrowserWindow.
  const getWindow = () => windows.window as BrowserWindow | null;

  const currentSinks = () => windows.sinks;
  const currentPortableCopyJobs = () => (windows.sinks as ChordWindowWork).portableCopies;
  const dirtyTracker = new DocumentDirtyTracker();
  const openGrants = new ProjectPathGrants();
  const recentStore = new RecentProjectsStore(path.join(userData.dir, 'recent-projects.json'));
  const recoveryStore = new RecoveryStore(path.join(userData.dir, 'recovery'));

  const dialogs: IpcDialogs = {
    async showOpenProjectDialog() {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: PROJECT_DIALOG_FILTERS,
      });
      return result.filePaths[0] ?? null;
    },
    async showSaveProjectDialog(suggestedName) {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: `${suggestedName}.${PROJECT_FILE_EXTENSION}`,
        filters: PROJECT_DIALOG_FILTERS,
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    async showPortableCopyParentDialog(suggestedPath) {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose a folder for the portable project copy',
        buttonLabel: 'Choose Folder',
        defaultPath: suggestedPath ? path.dirname(suggestedPath) : app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    async showOpenMediaDialog(kind) {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      // A background is an image or a video; one picker offers both and the
      // handler admits whichever kind the chosen file actually is.
      const filters: OpenDialogOptions['filters'] = kind === 'image' || kind === 'video'
        ? [
            { name: 'Images and videos', extensions: [...MEDIA_EXTENSIONS_BY_KIND.image, ...MEDIA_EXTENSIONS_BY_KIND.video] },
            { name: MEDIA_KIND_LABEL.image, extensions: [...MEDIA_EXTENSIONS_BY_KIND.image] },
            { name: MEDIA_KIND_LABEL.video, extensions: [...MEDIA_EXTENSIONS_BY_KIND.video] },
          ]
        : [{ name: MEDIA_KIND_LABEL[kind], extensions: [...MEDIA_EXTENSIONS_BY_KIND[kind]] }];
      const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters });
      return result.filePaths[0] ?? null;
    },
    async showSaveCueDialog(suggestedName, format) {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: `${suggestedName}.${format}`,
        filters: [{ name: CUE_FORMAT_LABEL[format], extensions: [format] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    async showSaveExportDialog(suggestedName, extension) {
      const mainWindow = getWindow();
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: `${suggestedName}.${extension}`,
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
  };

  const ipcDeps: IpcDeps = {
    dialogs,
    windowControl: {
      documentNavigationReady: () => windows.documentNavigationReady(),
      requestWindowClose: (approved) => windows.requestWindowClose(approved),
      setTitle: (title) => getWindow()?.setTitle(title),
      setDocumentEdited: (edited) => {
        if (process.platform === 'darwin') getWindow()?.setDocumentEdited(edited);
      },
      setEditableFocus: (editable) => setEditableFocus(editable),
      showApplicationMenu: (x, y) => {
        const mainWindow = getWindow();
        if (!mainWindow) return;
        Menu.getApplicationMenu()?.popup({ window: mainWindow, x: Math.round(x), y: Math.round(y) });
      },
    },
    shellEffects: {
      showItemInFolder: (targetPath) => shell.showItemInFolder(targetPath),
    },
    projectStore: {
      read: (targetPath) => readProjectFile(targetPath),
      write: (targetPath, project) => writeProjectFile(targetPath, project),
    },
    recovery: recoveryStore,
    openGrants,
    recentProjects: {
      list: () => recentStore.list(),
      push: async (entry) => {
        const recent = await recentStore.push(entry);
        rebuildRecentMenu(recent);
        return recent;
      },
    },
    admissions,
    portableCopyJobs: {
      run: (jobId, work) => currentPortableCopyJobs().run(jobId, work),
      cancel: (jobId) => currentPortableCopyJobs().cancel(jobId),
    },
    exportSinks: {
      open: (target) => currentSinks().open(target),
      write: (id, position, bytes) => currentSinks().write(id, position, bytes),
      close: (id) => currentSinks().close(id),
      abort: (id) => currentSinks().abort(id),
    },
    clock: {
      now: () => new Date().toISOString(),
      createId: () => randomUUID(),
    },
    dirty: dirtyTracker,
    textFiles: {
      readTextFileWithLimit: (targetPath, maxBytes) => readTextFileWithLimit(targetPath, maxBytes),
      writeTextFile: (targetPath, text) => writeTextFile(targetPath, text),
    },
  };

  const ipcHandlers = createIpcHandlers(ipcDeps);

  // OS-originated and menu-recent paths are the ones the renderer may ask
  // `openProject` to read back; everything else must come from a dialog.
  const openDocumentPath = (filePath: string) => {
    openGrants.grant(filePath);
    return windows.openDocumentPath(filePath);
  };

  // Must be registered before app.whenReady(): macOS can deliver open-file
  // for a double-clicked project before the app has finished launching.
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    openDocumentPath(filePath);
  });

  app.on('second-instance', (_event, argv) => {
    getWindow()?.show();
    getWindow()?.focus();
    const filePath = extractProjectPathFromArgv(argv);
    if (filePath) openDocumentPath(filePath);
  });

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId(APP_IDENTITY.id);
    }
    app.setAboutPanelOptions({
      applicationName: APP_IDENTITY.name,
      applicationVersion: app.getVersion(),
    });

    await mkdir(userData.dir, { recursive: true });

    protocol.handle(MEDIA_SCHEME, createMediaProtocolHandler(admissions));

    registerIpc({ handlers: ipcHandlers, getWindow });

    installApplicationMenu({
      platform: process.platform,
      isPackaged: app.isPackaged,
      recentProjects: await recentStore.list(),
      emit: (command) => sendMenuCommand(getWindow(), command),
      onOpenRecent: (recentPath) => openDocumentPath(recentPath),
      onOpenReleaseNotes: () => {
        // Defense in depth: RELEASES_URL is a fixed https://github.com/...
        // constant, but shell.openExternal only ever runs behind this
        // app-wide allow-list check, same as window-open in main/window.ts.
        if (!isApprovedExternalUrl(RELEASES_URL)) return;
        void shell.openExternal(RELEASES_URL);
      },
    });

    windows.markInitialized();
    await windows.open();

    // macOS keeps the process alive with no windows; clicking the dock icon
    // reopens the shell rather than doing nothing.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void windows.open().catch((error: unknown) => console.error('[main] window creation failed', error));
      }
    });

    // Windows/Linux "open with" on first launch: no open-file event fires,
    // so the path arrives as a plain argv entry.
    const argvPath = extractProjectPathFromArgv(process.argv);
    if (argvPath) openDocumentPath(argvPath);
  }).catch((error: unknown) => {
    console.error('[main] app.whenReady failed', error);
    app.exit(1);
  });

  app.on('before-quit', (event) => {
    if (windows.quitAllowed) return;
    event.preventDefault();
    windows.beginQuit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
