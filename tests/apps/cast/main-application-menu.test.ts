import { beforeEach, describe, expect, it, vi } from 'vitest';

type Item = {
  id?: string; label?: string; role?: string; enabled?: boolean; checked?: boolean;
  registerAccelerator?: boolean; submenu?: Item[]; click?: () => void;
};
const fake = vi.hoisted(() => ({
  app: { isPackaged: true },
  build: vi.fn((items: Item[]) => ({ items })),
  set: vi.fn(),
  get: vi.fn(),
  open: vi.fn(),
}));
vi.mock('electron', () => ({
  app: fake.app,
  Menu: { buildFromTemplate: fake.build, setApplicationMenu: fake.set, getApplicationMenu: fake.get },
  shell: { openExternal: fake.open },
}));

import {
  createApplicationMenu, DEFAULT_APP_MENU_STATE, getInlineWindowMenuItems, popupInlineWindowMenu,
  resetApplicationMenuState, updateApplicationMenu,
} from '../../../apps/cast/main/application-menu';
import { workbenchReloadHandlers } from '../../../apps/cast/main/stream/workbench-reload';
import { APP_MENU_EVENTS } from '@lumacast/protocol';

const menuItems = (window: object | null = null, state = DEFAULT_APP_MENU_STATE) =>
  (createApplicationMenu(window as never, state) as unknown as { items: Item[] }).items;
function find(items: Item[], label: string): Item {
  for (const item of items) {
    if (item.label === label) return item;
    if (item.submenu) {
      try { return find(item.submenu, label); } catch { /* search remaining branches */ }
    }
  }
  throw new Error('Menu item not found: ' + label);
}
beforeEach(() => {
  vi.resetAllMocks();
  fake.app.isPackaged = true;
  fake.build.mockImplementation((items) => ({ items }));
  resetApplicationMenuState();
});

describe('native application menu', () => {
  it('reflects state and dispatches commands to the current workbench', () => {
    const window = { isDestroyed: () => false, webContents: { id: 7, send: vi.fn() } };
    const state = {
      ...DEFAULT_APP_MENU_STATE, hasCurrentPlaylist: true, hasCurrentItem: true, canUndo: true,
      canTakeSlide: true, audienceOutputEnabled: true, hasStageOutput: false,
      workbenchMode: 'stream' as const, slideBrowserMode: 'list' as const,
    };
    const items = menuItems(window, state);
    expect(find(items, 'New Separator').enabled).toBe(true);
    expect(find(items, 'New Slide').enabled).toBe(true);
    expect(find(items, 'Export Workspace…').enabled).toBe(false);
    expect(find(items, 'Undo')).toMatchObject({ enabled: true, registerAccelerator: false });
    expect(find(items, 'Clear All Layers').enabled).toBe(false);
    expect(find(items, 'Audience Output').checked).toBe(true);
    expect(find(items, 'Stream').checked).toBe(true);
    expect(find(items, 'List').checked).toBe(true);
    expect(() => find(items, 'Stage Output')).toThrow();
    find(items, 'New Presentation').click!();
    expect(window.webContents.send).toHaveBeenCalledWith(APP_MENU_EVENTS.command, 'file.newPresentation');
    const destroyed = { ...window, isDestroyed: () => true };
    find(menuItems(destroyed), 'New Presentation').click!();
    find(menuItems(), 'New Presentation').click!();
    expect(window.webContents.send).toHaveBeenCalledTimes(1);
  });

  it('shows File shortcuts in Show and reserves Stream and Settings for their own keys', () => {
    const items = menuItems();
    expect(find(items, 'New Playlist')).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+P', registerAccelerator: false, enabled: true });
    expect(find(items, 'New Lyric')).toHaveProperty('accelerator', 'CmdOrCtrl+Shift+L');
    expect(find(items, 'New Separator')).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+S', enabled: false });
    expect(find(items, 'Export Current Item…')).toMatchObject({ accelerator: 'CmdOrCtrl+E', enabled: false });
    expect(find(items, 'Export Workspace…')).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+E', enabled: false });
    for (const workbenchMode of ['stream', 'settings'] as const) {
      const other = menuItems(null, { ...DEFAULT_APP_MENU_STATE, workbenchMode, hasCurrentPlaylist: true });
      expect(find(other, 'New Separator')).toMatchObject({ accelerator: undefined, enabled: true });
    }
  });

  it('uses native editing roles while a text field has focus', () => {
    const items = menuItems(null, { ...DEFAULT_APP_MENU_STATE, hasEditableFocus: true });
    const edit = find(items, 'Edit').submenu!;
    expect(edit.map((item) => item.role)).toEqual(expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll']));
    expect(find(edit, 'Duplicate')).toMatchObject({ enabled: false, registerAccelerator: false });
    expect(find(edit, 'Select None')).toMatchObject({ enabled: false, registerAccelerator: false });
  });

  it('uses the platform native menu roles and undo accelerators', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      for (const platform of ['darwin', 'linux'] as const) {
        Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
        const items = menuItems();
        expect(find(items, 'Undo')).toMatchObject({ registerAccelerator: false });
        expect(find(items, 'Undo')).toHaveProperty('accelerator', platform === 'darwin' ? 'Cmd+Z' : 'Ctrl+Z');
        expect(find(items, 'Redo')).toHaveProperty('accelerator', platform === 'darwin' ? 'Cmd+Shift+Z' : 'Ctrl+Shift+Z');
        const file = find(items, 'File').submenu!;
        expect(file.at(-1)?.role).toBe(platform === 'darwin' ? 'close' : 'quit');
        expect(items.some((item) => item.role === 'appMenu')).toBe(platform === 'darwin');
      }
    } finally { Object.defineProperty(process, 'platform', descriptor); }
  });

  it('routes reloads through the workbench gate and opens the fixed help link', async () => {
    const window = { isDestroyed: () => false, webContents: { id: 1, send: vi.fn() } };
    const reload = vi.fn(async () => {});
    workbenchReloadHandlers.set(window as never, reload);
    const items = menuItems(window);
    expect(find(items, 'Reload').enabled).toBe(true);
    find(items, 'Reload').click!();
    find(items, 'Force Reload').click!();
    expect(reload.mock.calls).toEqual([[false], [true]]);
    find(items, 'LumaCast Website').click!();
    expect(fake.open).toHaveBeenCalledWith('https://github.com/IT-PSAPE/LumaCast');
    expect(find(menuItems(), 'Reload').enabled).toBe(false);
    find(menuItems(), 'Reload').click!();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('rebuilds only when the descriptor changes', () => {
    const window = { isDestroyed: () => false, webContents: { id: 1 } };
    updateApplicationMenu(window as never, DEFAULT_APP_MENU_STATE);
    updateApplicationMenu(window as never, { ...DEFAULT_APP_MENU_STATE });
    expect(fake.set).toHaveBeenCalledOnce();
    updateApplicationMenu(window as never, { ...DEFAULT_APP_MENU_STATE, canUndo: true });
    expect(fake.set).toHaveBeenCalledTimes(2);
    resetApplicationMenuState();
    updateApplicationMenu(window as never, DEFAULT_APP_MENU_STATE);
    expect(fake.set).toHaveBeenCalledTimes(3);
  });

  it('logs development rebuilds and keeps stage controls when available', () => {
    fake.app.isPackaged = false;
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const window = { isDestroyed: () => false, webContents: { id: 9 } };
      updateApplicationMenu(window as never, { ...DEFAULT_APP_MENU_STATE, stageOutputEnabled: true });
      updateApplicationMenu(window as never, { ...DEFAULT_APP_MENU_STATE, stageOutputEnabled: true });
      expect(debug).toHaveBeenCalledOnce();
      expect(debug).toHaveBeenCalledWith('[application-menu] rebuilt native menu', expect.objectContaining({
        webContentsId: 9, requestedRebuilds: 1, actualRebuilds: 1,
      }));
      expect(find(menuItems(window, { ...DEFAULT_APP_MENU_STATE, stageOutputEnabled: true }), 'Stage Output').checked).toBe(true);
    } finally { debug.mockRestore(); }
  });

  it('lists inline menus and resolves popups after native dismissal', async () => {
    fake.get.mockReturnValue(null);
    expect(getInlineWindowMenuItems()).toEqual([]);
    await popupInlineWindowMenu('file', {} as never, { x: 0, y: 0 });
    const popup = { popup: vi.fn(({ callback }: { callback: () => void }) => callback()) };
    const menu = { ...popup, items: [
      { id: 'file', label: 'File', submenu: popup },
      { id: 'other', label: 'Other' },
      { label: 'Unnamed', submenu: popup },
    ] };
    fake.get.mockReturnValue(menu);
    expect(getInlineWindowMenuItems()).toEqual([{ id: 'file', label: 'File' }]);
    const window = {};
    await popupInlineWindowMenu('file', window as never, { x: 1.4, y: 2.7 });
    expect(popup.popup).toHaveBeenCalledWith({ window, x: 1, y: 3, callback: expect.any(Function) });
    await popupInlineWindowMenu('application-menu', window as never, { x: 0, y: 0 });
    expect(popup.popup).toHaveBeenCalledTimes(2);
    await popupInlineWindowMenu('missing', window as never, { x: 0, y: 0 });
    expect(popup.popup).toHaveBeenCalledTimes(2);
  });
});
