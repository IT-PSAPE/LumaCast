import signInIcon from '../../resources/icon.svg?raw';
import path from 'node:path';
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { createStreamHost, resolveStreamHostResources, type StreamHost } from '@lumacast/stream-host';
import { toStreamPlatform, type StreamShortcutProfile } from '@lumacast/stream-model';
import { STREAM_CHANNELS } from '../bridge-channels';
import { createInstalledRecastEditor } from './recast';
import { assertTrustedIpcSender, isTrustedWebContentsUrl } from '../security';

declare const __CAST_YOUTUBE_TOKEN_ENDPOINT__: string;

export interface CastStreamHostOptions {
  /** Cast's `userData`. The stream runtime keeps its data in `<userData>/stream`, apart from everything else. */
  userDataPath: string;
  getWindow: () => BrowserWindow | null;
  windowIcon: string;
}

/**
 * The workbench prepares profile shortcuts at launch. Capture, output services
 * and the rest of Studio start separately and stay alive across page changes.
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
    signInIcon,
    youtubeTokenEndpoint: typeof __CAST_YOUTUBE_TOKEN_ENDPOINT__ === 'string' ? __CAST_YOUTUBE_TOKEN_ENDPOINT__ : undefined,
    // Literal `process.env.X` reads, so the build can replace the public client IDs.
    env: {
      LUMACAST_GOOGLE_CLIENT_ID: process.env.LUMACAST_GOOGLE_CLIENT_ID,
      LUMACAST_GOOGLE_CLIENT_SECRET: process.env.LUMACAST_GOOGLE_CLIENT_SECRET,
      LUMACAST_ZOOM_PUBLIC_CLIENT_ID: process.env.LUMACAST_ZOOM_PUBLIC_CLIENT_ID,
      LUMACAST_ZOOM_CLIENT_ID: process.env.LUMACAST_ZOOM_CLIENT_ID,
      LUMACAST_ZOOM_CLIENT_SECRET: process.env.LUMACAST_ZOOM_CLIENT_SECRET,
    },
    appName: 'LumaCast',
    windowIcon,
    recordingEditor: createInstalledRecastEditor(app.getPath('home'), app.getPath('appData')),
  });
}

/** Handles the renderer's one-time `cast:stream:start`, from the workbench window only. Returns the unregister function. */
export function registerStreamStartHandler(
  host: Pick<StreamHost, 'start' | 'prepareStreamShortcuts'>,
  getWindow: () => BrowserWindow | null,
): () => void {
  const assertWorkbench = (event: IpcMainInvokeEvent) => {
    assertTrustedIpcSender(event);
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error('The stream runtime starts only from the workbench window.');
    }
  };
  ipcMain.handle(STREAM_CHANNELS.start, (event: IpcMainInvokeEvent) => {
    assertWorkbench(event);
    host.start();
  });
  ipcMain.handle(STREAM_CHANNELS.prepareShortcuts, (event: IpcMainInvokeEvent, next?: StreamShortcutProfile) => {
    assertWorkbench(event);
    return host.prepareStreamShortcuts(next);
  });
  return () => {
    ipcMain.removeHandler(STREAM_CHANNELS.start);
    ipcMain.removeHandler(STREAM_CHANNELS.prepareShortcuts);
  };
}
