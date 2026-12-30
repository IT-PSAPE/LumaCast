import path from 'node:path';
import { createAppWindow, createSecureWebPreferences, describeUrlSchemeForLogging, isTrustedRendererUrl, resolveDevServerOrigin, windowChromeOptions } from '@lumacast/desktop';
import { killRunningEngines, picturesUnderway } from '@lumacast/media-tools';
import { app, dialog, nativeTheme, protocol, session, type BrowserWindow } from 'electron';
import { channels, MEDIA_SCHEME } from '../shared/api';
import { installApplicationMenu } from './application-menu';
import { FolderMemory } from './folder-memory';
import { filesFromArguments, HandedFiles } from './handed-files';
import { registerHandlers, type ExportState } from './handlers';
import { createInspector } from './inspect';
import { Leftovers } from './leftovers';
import { Measures } from './measures';
import { mediaResponse } from './media-response';
import { OpenFiles } from './open-files';
import { leavePage } from './page-lifetime';
import { PdfReader } from './pages';
import { Previews } from './previews';
import { Toolbox } from './tools';

app.setName('Recast');
nativeTheme.themeSource = 'dark';
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, corsEnabled: true } }]);
const rendererFile = path.join(__dirname, '../renderer/index.html');
const devServerUrl = process.env.ELECTRON_RENDERER_URL;
const devServerOrigin = resolveDevServerOrigin(devServerUrl);
/** A page from a file has no origin of its own, which browsers write as "null". */
const windowOrigin = devServerOrigin ?? 'null';
const trusted = (url: string) => isTrustedRendererUrl(url, { packagedRendererFile: rendererFile, devServerOrigin });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  let window: BrowserWindow | undefined;
  let asking = false;
  const exporting: ExportState = {};
  const handed = new HandedFiles(() => { if (window && !window.isDestroyed()) window.webContents.send(channels.handed); });
  const bringForward = () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  };
  const takeArguments = async (argv: readonly string[]) => handed.add(await filesFromArguments(argv, process.defaultApp));
  // macOS hands files over this way, also before the app is ready.
  app.on('open-file', (event, file) => {
    event.preventDefault();
    handed.add([file]);
    bringForward();
  });
  void takeArguments(process.argv);

  /** Closing the window ends the app, so both ways out ask the same question while an export runs. */
  async function confirmQuit() {
    if (asking || !window) return;
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: 'Stop the export and quit?',
        detail: 'Files that are already saved stay where they are.',
        buttons: ['Keep Exporting', 'Stop and Quit'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1) return;
      const { running } = exporting;
      running?.stop();
      await running?.ended;
      app.quit();
    } finally { asking = false; }
  }
  const holdExit = (event: { preventDefault(): void }) => {
    if (!exporting.running) return;
    event.preventDefault();
    void confirmQuit();
  };

  app.on('second-instance', (_event, argv) => {
    void takeArguments(argv);
    bringForward();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', holdExit);
  // sharp cannot stop a picture it has begun, and the process would stay until it is done. Meanwhile Recast could not be opened again.
  app.on('quit', () => {
    if (!picturesUnderway()) return;
    killRunningEngines();
    process.kill(process.pid, 'SIGKILL');
  });

  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    installApplicationMenu();

    const tools = new Toolbox();
    const pdfs = new PdfReader();
    const previews = new Previews(tools, pdfs);
    const measures = new Measures(tools);
    const files = new OpenFiles(createInspector(tools, pdfs), (id) => { previews.forget(id); measures.forget(id); });
    const folder = new FolderMemory(path.join(app.getPath('userData'), 'recast.json'), app.getPath('downloads'));
    const leftovers = new Leftovers(path.join(app.getPath('userData'), 'unfinished.json'));
    void leftovers.clear();
    protocol.handle(MEDIA_SCHEME, (request) => mediaResponse(request, files, windowOrigin));
    // Trying the graphics card's encoders can take seconds, so nobody waits for it but the files that need FFmpeg.
    void tools.find();

    registerHandlers({ files, tools, pdfs, previews, measures, folder, leftovers, handed }, exporting, (event) => {
      const frame = event.senderFrame;
      if (!window || window.isDestroyed() || event.sender !== window.webContents || !frame || frame.parent || !trusted(frame.url)) {
        throw new Error('The Recast window is unavailable.');
      }
      return window;
    });

    window = createAppWindow({
      title: 'Recast',
      width: 1120, height: 760, minWidth: 660, minHeight: 590,
      backgroundColor: '#171717',
      fixedTheme: 'dark',
      chrome: windowChromeOptions(process.platform),
      webPreferences: createSecureWebPreferences(path.join(__dirname, '../preload/preload.js')),
      rendererIndexPath: rendererFile,
      devServerUrl,
      isTrustedUrl: trusted,
      describeUrlScheme: describeUrlSchemeForLogging,
      // After a crash the page loads again by itself, once this is done.
      recovery: { beforeRecovery: () => leavePage(exporting, files) },
    });
    window.on('close', holdExit);
    window.webContents.on('did-navigate', () => void leavePage(exporting, files));
  }).catch((error: unknown) => {
    console.error('[recast] startup failed', error);
    dialog.showErrorBox('Recast could not start', error instanceof Error ? error.message : String(error));
    app.quit();
  });
}
