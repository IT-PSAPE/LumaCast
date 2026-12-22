import { Menu, type BrowserWindow } from 'electron';

/**
 * Pops up the application menu at a point in the renderer, resolving once it
 * closes. For Windows and Linux, where the custom title bar hides the menu bar.
 */
export function popupApplicationMenu(window: BrowserWindow, x: number, y: number): Promise<void> {
  const menu = Menu.getApplicationMenu();
  if (!menu) return Promise.resolve();
  // Renderer points are CSS pixels. Electron positions menus in window coordinates.
  const zoom = window.webContents.getZoomFactor();
  return new Promise((resolve) => {
    menu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: () => resolve() });
  });
}
