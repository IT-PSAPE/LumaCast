import { ipcMain, screen, type BrowserWindow, type Display, type WindowOpenHandlerResponse } from 'electron';
import { createSecureWebPreferences } from '@lumacast/desktop';
import { OUTPUT_DISPLAY_CHANNELS, parseOutputWindowName, type OutputDisplay } from './bridge-channels';
import { safeHandle } from './ipc/rpc';

function describeDisplays(workbench: BrowserWindow | null): OutputDisplay[] {
  const workbenchDisplay = workbench && !workbench.isDestroyed() ? screen.getDisplayMatching(workbench.getBounds()).id : null;
  return screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    name: display.label || `Display ${index + 1}`,
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
    hostsWorkbench: display.id === workbenchDisplay,
  }));
}

/**
 * Full-screen output windows. The renderer opens one with `window.open` and draws into it; main decides where it goes
 * and keeps it there, so a page can never place a window itself.
 */
export function createOutputDisplays(getWindow: () => BrowserWindow | null) {
  const windows = new Map<BrowserWindow, string>();

  const announce = () => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(OUTPUT_DISPLAY_CHANNELS.changed, describeDisplays(window));
  };
  // The system would move a window from an unplugged display onto the operator's own screen.
  const closeRemoved = (_event: unknown, display: Display) => {
    for (const [popup, displayId] of windows) if (displayId === String(display.id) && !popup.isDestroyed()) popup.destroy();
    announce();
  };
  const follow = (_event: unknown, display: Display) => {
    for (const [popup, displayId] of windows) if (displayId === String(display.id) && !popup.isDestroyed()) popup.setBounds(display.bounds);
    announce();
  };

  return {
    start(): void {
      safeHandle(OUTPUT_DISPLAY_CHANNELS.list, () => describeDisplays(getWindow()));
      screen.on('display-added', announce);
      screen.on('display-removed', closeRemoved);
      screen.on('display-metrics-changed', follow);
    },
    stop(): void {
      ipcMain.removeHandler(OUTPUT_DISPLAY_CHANNELS.list);
      screen.off('display-added', announce);
      screen.off('display-removed', closeRemoved);
      screen.off('display-metrics-changed', follow);
    },
    /** Null when the request is not for an output window. */
    windowOpenPolicy({ url, frameName }: { url: string; frameName: string }): WindowOpenHandlerResponse | null {
      const displayId = parseOutputWindowName(frameName);
      if (displayId === null) return null;
      const display = screen.getAllDisplays().find((candidate) => String(candidate.id) === displayId);
      if (url !== 'about:blank' || !display) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...display.bounds,
          show: false,
          frame: false,
          resizable: false,
          movable: false,
          minimizable: false,
          skipTaskbar: true,
          hasShadow: false,
          roundedCorners: false,
          enableLargerThanScreen: true,
          backgroundColor: '#000000',
          webPreferences: createSecureWebPreferences(),
        },
      };
    },
    /** Shows output windows without taking the keyboard from the workbench, and follows the workbench between displays. */
    attachWindow(window: BrowserWindow): void {
      window.on('moved', announce);
      window.webContents.on('did-create-window', (popup, { frameName }) => {
        const displayId = parseOutputWindowName(frameName);
        const display = screen.getAllDisplays().find((candidate) => String(candidate.id) === displayId);
        if (displayId === null || !display) return;
        windows.set(popup, displayId);
        popup.once('closed', () => windows.delete(popup));
        // Above the menu bar and Dock or taskbar of that display.
        popup.setAlwaysOnTop(true, 'screen-saver');
        popup.setBounds(display.bounds);
        popup.showInactive();
      });
    },
  };
}
