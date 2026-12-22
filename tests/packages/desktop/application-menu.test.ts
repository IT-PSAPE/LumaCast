import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { popupApplicationMenu } from '@lumacast/desktop';

const { getApplicationMenu } = vi.hoisted(() => ({ getApplicationMenu: vi.fn() }));
vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {}, nativeTheme: {}, shell: {}, Menu: { getApplicationMenu } }));

const window = { webContents: { getZoomFactor: () => 1.5 } } as BrowserWindow;

it('places the menu at the zoomed point and resolves when it closes', async () => {
  const popup = vi.fn((options: { callback: () => void }) => options.callback());
  getApplicationMenu.mockReturnValue({ popup });
  await popupApplicationMenu(window, 8, 37);
  expect(popup).toHaveBeenCalledWith(expect.objectContaining({ window, x: 12, y: 56 }));
});

it('does nothing without an application menu', async () => {
  getApplicationMenu.mockReturnValue(null);
  await expect(popupApplicationMenu(window, 0, 0)).resolves.toBeUndefined();
});
