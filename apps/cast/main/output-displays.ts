import { ipcMain, screen, type BrowserWindow, type Display, type Rectangle, type WindowOpenHandlerResponse } from 'electron';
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

function containsBounds(outer: Rectangle, inner: Rectangle): boolean {
  return outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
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
      let handledOutputEscape = false;
      window.on('moved', announce);
      window.on('blur', () => { handledOutputEscape = false; });
      window.webContents.on('before-input-event', (event, input) => {
        if (input.key !== 'Escape') return;
        if (input.type === 'keyUp') {
          if (handledOutputEscape) { handledOutputEscape = false; event.preventDefault(); }
          return;
        }
        if (input.type !== 'keyDown' || input.isComposing || input.alt || input.control || input.meta || input.shift || window.isDestroyed()) return;
        if (input.isAutoRepeat && handledOutputEscape) { event.preventDefault(); return; }
        handledOutputEscape = false;
        const workbenchBounds = window.getBounds();
        const displayId = String(screen.getDisplayMatching(workbenchBounds).id);
        // Escape belongs to the workbench unless one visible output fully covers it.
        const covering = [...windows].reverse().find(([popup, id]) =>
          id === displayId && !popup.isDestroyed() && popup.isVisible() && containsBounds(popup.getBounds(), workbenchBounds)
        )?.[0];
        if (!covering) return;
        event.preventDefault();
        if (!input.isAutoRepeat) { handledOutputEscape = true; covering.destroy(); }
      });
      window.webContents.on('did-create-window', (popup, { frameName }) => {
        const displayId = parseOutputWindowName(frameName);
        if (displayId === null) return;
        const display = screen.getAllDisplays().find((candidate) => String(candidate.id) === displayId);
        if (!display) { popup.destroy(); return; }
        windows.set(popup, displayId);
        // A clicked output becomes the topmost one on its display.
        popup.on('focus', () => {
          if (!windows.has(popup)) return;
          windows.delete(popup);
          windows.set(popup, displayId);
        });
        popup.once('closed', () => windows.delete(popup));
        // Above the menu bar and Dock or taskbar of that display.
        popup.setAlwaysOnTop(true, 'screen-saver');
        popup.setBounds(display.bounds);
        popup.showInactive();
      });
    },
  };
}
