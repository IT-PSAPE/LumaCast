import { app, BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';
import path from 'node:path';
import { toStreamPlatform } from '@lumacast/stream-model';
import type { StreamHost } from '@lumacast/stream-host';
import {
  applyTitleBarOverlay,
  createSecureWebPreferences,
  isTrustedRendererUrl,
  resolveDevServerOrigin,
  windowChromeOptions,
} from '@lumacast/desktop';

export function createMainWindow(streamHost: StreamHost): BrowserWindow {
  const preload = path.join(__dirname, '../preload/preload.js');
  const rendererFile = path.join(__dirname, '../renderer/index.html');
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const navigationOptions = { packagedRendererFile: rendererFile, devServerOrigin: resolveDevServerOrigin(devUrl) };
  const window = new BrowserWindow({
    title: 'LumaStream',
    width: 1560,
    height: 960,
    minWidth: 1100,
    minHeight: 680,
    show: false,
    backgroundColor: '#171717',
    icon: path.join(app.getAppPath(), 'resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    // Custom title bar (renderer/chrome/title-bar.tsx) replaces the native one
    // while keeping native window controls: macOS traffic lights, Windows/Linux
    // caption-button overlay. Projector popups below keep native chrome.
    ...windowChromeOptions(toStreamPlatform(process.platform)),
    webPreferences: {
      ...createSecureWebPreferences(preload),
      // Program composition and capture polling must keep running when covered
      // or minimized; this renderer also supplies recording and live outputs.
      backgroundThrottling: false,
    },
  } satisfies BrowserWindowConstructorOptions);
  // The interface is dark only, so the caption buttons stay dark whatever the
  // OS uses (no-op on macOS). Projector popups are plain native frames with no
  // overlay, so they are deliberately not included.
  applyTitleBarOverlay(window, 'dark');
  const trusted = (url: string) => isTrustedRendererUrl(url, navigationOptions);
  window.once('ready-to-show', () => window.show());
  window.webContents.on('will-navigate', (event, url) => { if (!trusted(url)) event.preventDefault(); });
  // The only in-app window the renderer may open is the projector/multiview popup, created from an
  // inherited-origin blank document; the host decides, and hardens each popup it creates.
  streamHost.attachWindow(window);
  window.webContents.setWindowOpenHandler((details) => streamHost.windowOpenPolicy(details));
  if (devUrl) void window.loadURL(devUrl); else void window.loadFile(rendererFile);
  return window;
}
