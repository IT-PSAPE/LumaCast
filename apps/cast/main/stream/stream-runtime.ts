import path from 'node:path';
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { createStreamHost, resolveStreamHostResources, type StreamHost } from '@lumacast/stream-host';
import { toStreamPlatform } from '@lumacast/stream-model';
import { STREAM_CHANNELS } from '../bridge-channels';
import { assertTrustedIpcSender, isTrustedWebContentsUrl } from '../security';

export interface CastStreamHostOptions {
  /** Cast's `userData`. The stream runtime keeps its data in `<userData>/stream`, apart from everything else. */
  userDataPath: string;
  getWindow: () => BrowserWindow | null;
  windowIcon: string;
}

/**
 * LumaCast's stream runtime. It is created at launch but costs nothing: no store, handler, helper process or OS
 * shortcut exists until the renderer first calls `cast:stream:start`, and from then on it runs until quit so a live
 * stream or recording survives a switch back to Show.
 */
export function createCastStreamHost({ userDataPath, getWindow, windowIcon }: CastStreamHostOptions): StreamHost {
  const rendererEntry = path.join(__dirname, '../renderer/index.html');
  return createStreamHost({
    dataDirectory: path.join(userDataPath, 'stream'),
    resources: resolveStreamHostResources({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      hostRoot: path.resolve(app.getAppPath(), '../../packages/stream-host'),
      platform: toStreamPlatform(process.platform),
      bundleDirectory: __dirname,
      // Cast's own `ndi-host.js` is a different program, so the stream bundles carry the stream- prefix.
      ndiHostFile: 'stream-ndi-host.js',
      presentationWorkerFile: 'stream-presentation-worker.js',
      rendererEntry,
    }),
    getWindow,
    isTrustedUrl: isTrustedWebContentsUrl,
    // Literal `process.env.X` reads, so the build can replace the public client IDs.
    env: {
      LUMASTREAM_GOOGLE_CLIENT_ID: process.env.LUMASTREAM_GOOGLE_CLIENT_ID,
      LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: process.env.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID,
      LUMASTREAM_ZOOM_CLIENT_ID: process.env.LUMASTREAM_ZOOM_CLIENT_ID,
      LUMASTREAM_ZOOM_CLIENT_SECRET: process.env.LUMASTREAM_ZOOM_CLIENT_SECRET,
    },
    mode: 'embedded',
    appName: 'LumaCast',
    windowIcon,
  });
}

/** Handles the renderer's one-time `cast:stream:start`, from the workbench window only. Returns the unregister function. */
export function registerStreamStartHandler(
  host: Pick<StreamHost, 'start' | 'registerMediaProtocol'>,
  getWindow: () => BrowserWindow | null,
): () => void {
  ipcMain.handle(STREAM_CHANNELS.start, (event: IpcMainInvokeEvent) => {
    assertTrustedIpcSender(event);
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error('The stream runtime starts only from the workbench window.');
    }
    host.start();
    host.registerMediaProtocol();
  });
  return () => ipcMain.removeHandler(STREAM_CHANNELS.start);
}
