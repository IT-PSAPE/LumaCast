import { app, dialog, ipcMain, nativeTheme, protocol, session, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { createAppWindow, createSecureWebPreferences, describeUrlSchemeForLogging, isTrustedRendererUrl, resolveDevServerOrigin, windowChromeOptions } from '@lumacast/desktop';
import { channels, EXPORT_CANCELLED_MESSAGE, type Intake } from '../shared/api';
import { exportJob } from './export';
import { addSources, fileLimit, getPreview, mediaResponse, mediaScheme, sourcePickerOptions, type Source } from './input';
import { availableTools, discoverEngines } from './media';

app.setName('Recast');
nativeTheme.themeSource = 'light';
protocol.registerSchemesAsPrivileged([{ scheme: mediaScheme, privileges: { standard: true, secure: true, stream: true } }]);
const rendererFile = path.join(__dirname, '../renderer/index.html');
const devServerUrl = process.env.ELECTRON_RENDERER_URL;
const devServerOrigin = resolveDevServerOrigin(devServerUrl);
const trusted = (url: string) => isTrustedRendererUrl(url, { packagedRendererFile: rendererFile, devServerOrigin });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  let window: BrowserWindow | undefined;
  let activeExport: AbortController | undefined;
  const sources = new Map<string, Source>();
  const outputs = new Map<string, string>();

  app.on('second-instance', () => { window?.show(); window?.focus(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => { if (activeExport) event.preventDefault(); });

  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    await protocol.handle(mediaScheme, (request) => mediaResponse(request, sources));
    const engines = await discoverEngines();
    let outputFolder = app.getPath('downloads');
    let intake = Promise.resolve<Intake>({ files: [], errors: [] });

    function addFiles(paths: string[]) {
      intake = intake.catch(() => ({ files: [], errors: [] })).then(() => addSources(sources, paths, engines));
      return intake;
    }

    function assertWindow(event: IpcMainInvokeEvent): BrowserWindow {
      const frame = event.senderFrame;
      if (!window || window.isDestroyed() || event.sender !== window.webContents || !frame || frame.parent || !trusted(frame.url)) {
        throw new Error('The Recast workspace is unavailable.');
      }
      return window;
    }

    ipcMain.handle(channels.configuration, (event) => {
      assertWindow(event);
      return { tools: availableTools(engines), outputFolder };
    });
    ipcMain.handle(channels.pick, async (event, category?: unknown) => {
      const owner = assertWindow(event);
      const picked = await dialog.showOpenDialog(owner, sourcePickerOptions(category));
      return picked.canceled ? { files: [], errors: [] } : addFiles(picked.filePaths);
    });
    ipcMain.handle(channels.drop, (event, value: unknown) => {
      assertWindow(event);
      if (!Array.isArray(value) || !value.every((file) => typeof file === 'string' && path.isAbsolute(file))) {
        return { files: [], errors: ['Drop files from your file manager.'] };
      }
      return addFiles(value.slice(0, fileLimit + 1));
    });
    ipcMain.handle(channels.remove, (event, ids: unknown) => {
      assertWindow(event);
      if (Array.isArray(ids)) for (const id of ids.slice(0, fileLimit)) if (typeof id === 'string') sources.delete(id);
    });
    ipcMain.handle(channels.folder, async (event) => {
      const owner = assertWindow(event);
      const folder = await dialog.showOpenDialog(owner, {
        title: 'Choose output folder', defaultPath: outputFolder, properties: ['openDirectory', 'createDirectory'],
      });
      if (folder.canceled || !folder.filePaths[0]) return null;
      outputFolder = folder.filePaths[0];
      return outputFolder;
    });
    ipcMain.handle(channels.preview, (event, id: string, page?: number) => {
      assertWindow(event);
      const source = sources.get(id);
      return source ? getPreview(source, engines, page) : {};
    });
    ipcMain.handle(channels.export, async (event, request: unknown) => {
      assertWindow(event);
      if (activeExport) throw new Error('An export is already running.');
      const controller = new AbortController();
      activeExport = controller;
      try {
        const result = await exportJob(request, sources, outputFolder, engines, controller.signal);
        return result.map(({ id, name, path: filePath, bytes }) => {
          outputs.set(id, filePath);
          return { id, name, bytes };
        });
      } catch (error) {
        if (controller.signal.aborted && error === controller.signal.reason) return null;
        throw error;
      } finally {
        activeExport = undefined;
      }
    });
    ipcMain.handle(channels.cancelExport, (event) => {
      assertWindow(event);
      activeExport?.abort(new Error(EXPORT_CANCELLED_MESSAGE));
    });
    ipcMain.handle(channels.reveal, (event, id: string) => {
      assertWindow(event);
      const file = outputs.get(id);
      if (file) shell.showItemInFolder(file);
    });
    ipcMain.handle(channels.openFolder, async (event) => {
      assertWindow(event);
      const error = await shell.openPath(outputFolder);
      if (error) throw new Error('The output folder could not be opened.');
    });

    window = createAppWindow({
      title: 'Recast',
      width: 1080, height: 760, minWidth: 660, minHeight: 590,
      backgroundColor: '#f8f8fa',
      chrome: windowChromeOptions(process.platform),
      webPreferences: createSecureWebPreferences(path.join(__dirname, '../preload/preload.js')),
      rendererIndexPath: rendererFile,
      devServerUrl,
      isTrustedUrl: trusted,
      describeUrlScheme: describeUrlSchemeForLogging,
    });
    window.on('close', (event) => { if (activeExport) event.preventDefault(); });
  }).catch((error: unknown) => {
    console.error('[recast] startup failed', error);
    dialog.showErrorBox('Recast could not start', error instanceof Error ? error.message : String(error));
    app.quit();
  });
}
