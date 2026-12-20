import { isDeepStrictEqual } from 'node:util';
import { workbenchReloadHandlers } from './stream/workbench-reload';
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, shell } from 'electron';
import { APP_MENU_EVENTS, type InlineWindowMenuBounds } from '@lumacast/protocol';
import {
  FILE_SHORTCUTS, WORKBENCH_MODE_MENU, WORKBENCH_SHORTCUT_MODES, fileCommandEnabled, menuShortcutAccelerator,
  type AppMenuCommandId, type AppMenuState, type FileCommandId,
} from '@lumacast/commands';

export interface InlineWindowMenuItem {
  id: string;
  label: string;
}

export interface SerializableMenuItem {
  id?: string;
  commandId?: AppMenuCommandId;
  label?: string;
  accelerator?: string;
  registerAccelerator?: boolean;
  enabled?: boolean;
  visible?: boolean;
  checked?: boolean;
  role?: MenuItemConstructorOptions['role'];
  type?: MenuItemConstructorOptions['type'];
  submenu?: SerializableMenuItem[];
}

export interface ApplicationMenuDescriptor {
  webContentsId: number | null;
  items: SerializableMenuItem[];
}

export const DEFAULT_APP_MENU_STATE: AppMenuState = {
  workbenchMode: 'show',
  slideBrowserMode: 'grid',
  hasCurrentPlaylist: false,
  hasCurrentItem: false,
  hasCurrentSlide: false,
  hasMultipleSlides: false,
  hasEditableSelection: false,
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  hasEditableFocus: false,
  canDuplicate: false,
  canDelete: false,
  canClearSelection: false,
  canTakeSlide: false,
  canGoToPreviousSlide: false,
  canGoToNextSlide: false,
  canExportWorkspace: false,
  canExportCurrentItem: false,
  canSave: false,
  canCreateStreamScene: false,
  canCreateStreamPlaylist: false,
  canSelectAll: false,
  hasBlockingOverlay: false,
  undoLabel: null,
  redoLabel: null,
  audienceOutputEnabled: false,
  hasStageOutput: true,
  stageOutputEnabled: false,
};

let currentAppMenuState: AppMenuState = DEFAULT_APP_MENU_STATE;
let installedDescriptor: ApplicationMenuDescriptor | null = null;
let requestedRebuildCount = 0;
let actualRebuildCount = 0;

function isDevelopment(): boolean {
  return !app.isPackaged;
}

function sendMenuCommand(browserWindow: BrowserWindow | null, commandId: AppMenuCommandId, accelerator: boolean) {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  browserWindow.webContents.send(APP_MENU_EVENTS.command, { commandId, source: accelerator ? 'accelerator' : 'menu' });
}

function commandDescriptor(
  commandId: AppMenuCommandId,
  options: Omit<SerializableMenuItem, 'commandId'>,
): SerializableMenuItem {
  return { commandId, ...options };
}

function buildFileMenu(state: AppMenuState): SerializableMenuItem[] {
  function fileItem(id: FileCommandId): SerializableMenuItem {
    const { label, accelerator } = FILE_SHORTCUTS[id];
    const enabled = fileCommandEnabled(id, state) && !state.hasBlockingOverlay;
    return commandDescriptor(id, {
      label: id === 'file.newPlaylist' && state.workbenchMode === 'stream' ? 'New Stream Playlist' : label,
      accelerator: enabled && !state.hasEditableFocus ? accelerator : undefined,
      registerAccelerator: false,
      enabled,
    });
  }

  const fileItems: SerializableMenuItem[] = state.workbenchMode === 'stream'
    ? [fileItem('file.newScene'), fileItem('file.newPlaylist')]
    : [
      fileItem('file.reviewFile'),
      { type: 'separator' },
      fileItem('file.newPresentation'),
      fileItem('file.newLyric'),
      { type: 'separator' },
      fileItem('file.newPlaylist'),
      fileItem('file.newSeparator'),
      fileItem('file.newSlide'),
      { type: 'separator' },
      fileItem('file.exportCurrentItem'),
      fileItem('file.exportWorkspace'),
      fileItem('file.save'),
    ];
  return [
    ...fileItems,
    { type: 'separator' },
    commandDescriptor('app.openShortcuts', {
      label: 'Keyboard Shortcuts…',
      accelerator: !state.hasEditableFocus && !state.hasBlockingOverlay ? menuShortcutAccelerator('openShortcuts') : undefined,
      registerAccelerator: false,
      enabled: !state.hasBlockingOverlay,
    }),
    { type: 'separator' },
    process.platform === 'darwin'
      ? { role: 'close' }
      : { role: 'quit' },
  ];
}

// While a text field has focus the Edit menu is the browser's own. Chromium
// on macOS performs a field's cut/copy/paste/undo only through the menu
// item's native selector; an app command bound to the same chord swallows
// the keystroke instead, leaving the native edit action unhandled.
// Duplicate and Select None remain disabled while typing.
function buildTextEditingMenu(): SerializableMenuItem[] {
  return [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    commandDescriptor('edit.duplicate', {
      label: 'Duplicate',
      enabled: false,
    }),
    { role: 'delete' },
    commandDescriptor('edit.clearSelection', {
      label: 'Select None',
      enabled: false,
    }),
    { type: 'separator' },
    { role: 'selectAll' },
    { type: 'separator' },
    commandDescriptor('view.openCommandPalette', {
      label: 'Command Palette…',
      enabled: true,
    }),
  ];
}

function buildEditMenu(state: AppMenuState): SerializableMenuItem[] {
  if (state.hasEditableFocus) return buildTextEditingMenu();
  const accelerator = (value: string, enabled: boolean) => enabled && !state.hasBlockingOverlay ? value : undefined;
  return [
    commandDescriptor('edit.undo', {
      label: state.undoLabel ?? 'Undo',
      accelerator: accelerator(menuShortcutAccelerator('undo')!, state.canUndo),
      registerAccelerator: false,
      enabled: state.canUndo,
    }),
    commandDescriptor('edit.redo', {
      label: state.redoLabel ?? 'Redo',
      accelerator: accelerator(menuShortcutAccelerator('redo')!, state.canRedo),
      registerAccelerator: false,
      enabled: state.canRedo,
    }),
    { type: 'separator' },
    commandDescriptor('edit.cut', {
      label: 'Cut',
      accelerator: accelerator(menuShortcutAccelerator('cutSelection')!, state.canCut),
      registerAccelerator: false,
      enabled: state.canCut,
    }),
    commandDescriptor('edit.copy', {
      label: 'Copy',
      accelerator: accelerator(menuShortcutAccelerator('copySelection')!, state.canCopy),
      registerAccelerator: false,
      enabled: state.canCopy,
    }),
    commandDescriptor('edit.paste', {
      label: 'Paste',
      accelerator: accelerator(menuShortcutAccelerator('pasteSelection')!, state.canPaste),
      registerAccelerator: false,
      enabled: state.canPaste,
    }),
    commandDescriptor('edit.duplicate', {
      label: 'Duplicate',
      accelerator: accelerator(menuShortcutAccelerator('duplicateSelection')!, state.canDuplicate),
      registerAccelerator: false,
      enabled: state.canDuplicate,
    }),
    commandDescriptor('edit.delete', {
      label: 'Delete',
      enabled: state.canDelete,
    }),
    commandDescriptor('edit.clearSelection', {
      label: 'Select None',
      enabled: state.canClearSelection,
    }),
    { type: 'separator' },
    commandDescriptor('edit.selectAll', {
      label: 'Select All', accelerator: accelerator('CmdOrCtrl+A', state.canSelectAll),
      registerAccelerator: false, enabled: state.canSelectAll,
    }),
    { type: 'separator' },
    commandDescriptor('view.openCommandPalette', {
      label: 'Command Palette…',
      accelerator: !state.hasBlockingOverlay ? menuShortcutAccelerator('openCommandPalette') : undefined,
      registerAccelerator: false,
      enabled: !state.hasBlockingOverlay,
    }),
  ];
}

const VIEW_MODES: readonly (readonly [AppMenuCommandId, string, AppMenuState['workbenchMode']])[] = [
  ...WORKBENCH_SHORTCUT_MODES.map((mode) => [WORKBENCH_MODE_MENU[mode].commandId, WORKBENCH_MODE_MENU[mode].label, mode] as const),
  ['app.openSettings', 'Settings', 'settings'],
];

function buildViewMenu(state: AppMenuState): SerializableMenuItem[] {
  return [
    ...VIEW_MODES.map(([commandId, label, mode], index) => commandDescriptor(commandId, {
      label,
      accelerator: !state.hasEditableFocus && !state.hasBlockingOverlay
        ? index < 7 ? menuShortcutAccelerator('switchWorkbenchMode', String(index + 1)) : menuShortcutAccelerator('openSettings') : undefined,
      registerAccelerator: false,
      enabled: !state.hasBlockingOverlay,
      type: 'radio',
      checked: state.workbenchMode === mode,
    })),
    { type: 'separator' },
    {
      label: 'Slide Browser Layout',
      enabled: !state.hasBlockingOverlay && (state.workbenchMode === 'show' || state.workbenchMode === 'item-editor'),
      submenu: [
        commandDescriptor('view.slideBrowser.grid', {
          label: 'Grid',
          type: 'radio',
          checked: state.slideBrowserMode === 'grid',
        }),
        commandDescriptor('view.slideBrowser.list', {
          label: 'List',
          type: 'radio',
          checked: state.slideBrowserMode === 'list',
        }),
      ],
    },
    { type: 'separator' },
    { id: 'reload-workbench', label: 'Reload', accelerator: !state.hasEditableFocus && !state.hasBlockingOverlay ? 'CmdOrCtrl+R' : undefined, enabled: !state.hasBlockingOverlay },
    { id: 'force-reload-workbench', label: 'Force Reload', accelerator: !state.hasEditableFocus && !state.hasBlockingOverlay ? 'CmdOrCtrl+Shift+R' : undefined, enabled: !state.hasBlockingOverlay },
    { role: 'toggleDevTools' },
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
}

function buildPlaybackMenu(state: AppMenuState): SerializableMenuItem[] {
  const show = state.workbenchMode === 'show' && !state.hasBlockingOverlay;
  return [
    commandDescriptor('playback.takeSlide', {
      label: 'Take Slide',
      enabled: show && state.canTakeSlide,
    }),
    commandDescriptor('playback.previousSlide', {
      label: 'Previous Slide',
      enabled: show && state.canGoToPreviousSlide,
    }),
    commandDescriptor('playback.nextSlide', {
      label: 'Next Slide',
      enabled: show && state.canGoToNextSlide,
    }),
    { type: 'separator' },
    commandDescriptor('playback.clearAllLayers', {
      label: 'Clear All Layers',
      enabled: show,
    }),
    { type: 'separator' },
    commandDescriptor('playback.toggleAudienceOutput', {
      label: 'Audience Output',
      type: 'checkbox',
      enabled: show,
      checked: state.audienceOutputEnabled,
    }),
    ...(state.hasStageOutput ? [commandDescriptor('playback.toggleStageOutput', {
      label: 'Stage Output',
      type: 'checkbox',
      enabled: show,
      checked: state.stageOutputEnabled,
    })] : []),
  ];
}

function buildWindowMenu(): SerializableMenuItem[] {
  return process.platform === 'darwin'
    ? [
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      { role: 'front' },
      { role: 'window' },
    ]
    : [
      { role: 'minimize' },
      { role: 'close' },
    ];
}

function buildHelpMenu(): SerializableMenuItem[] {
  return [
    { id: 'learn-more', label: 'LumaCast Website' },
  ];
}

function buildMenuItems(state: AppMenuState): SerializableMenuItem[] {
  const items: SerializableMenuItem[] = [];

  if (process.platform === 'darwin') {
    items.push({ role: 'appMenu' });
  }

  items.push(
    {
      id: 'file',
      label: 'File',
      submenu: buildFileMenu(state),
    },
    {
      id: 'edit',
      label: 'Edit',
      submenu: buildEditMenu(state),
    },
    {
      id: 'view',
      label: 'View',
      submenu: buildViewMenu(state),
    },
    {
      id: 'playback',
      label: 'Playback',
      submenu: buildPlaybackMenu(state),
    },
    {
      id: 'window',
      label: 'Window',
      submenu: buildWindowMenu(),
    },
    {
      id: 'help',
      role: 'help',
      label: 'Help',
      submenu: buildHelpMenu(),
    },
  );

  return items;
}

function getWebContentsId(browserWindow: BrowserWindow | null): number | null {
  if (!browserWindow || browserWindow.isDestroyed()) return null;
  return browserWindow.webContents.id;
}

function buildApplicationMenuDescriptor(
  browserWindow: BrowserWindow | null,
  state: AppMenuState,
): ApplicationMenuDescriptor {
  return {
    webContentsId: getWebContentsId(browserWindow),
    items: buildMenuItems(state),
  };
}

function toMenuTemplateItem(item: SerializableMenuItem, browserWindow: BrowserWindow | null): MenuItemConstructorOptions {
  const { commandId, submenu, ...base } = item;

  if (commandId) {
    return { ...base, click: (_item, _window, event) => { sendMenuCommand(browserWindow, commandId, event?.triggeredByAccelerator === true); } };
  }

  if (item.id === 'learn-more') {
    return { ...base, click: () => { void shell.openExternal('https://github.com/IT-PSAPE/LumaCast'); } };
  }

  if (item.id === 'reload-workbench' || item.id === 'force-reload-workbench') {
    const ignoreCache = item.id === 'force-reload-workbench';
    return {
      ...base,
      enabled: base.enabled !== false && !!browserWindow && workbenchReloadHandlers.has(browserWindow),
      click: () => {
        if (!browserWindow || browserWindow.isDestroyed()) return;
        void workbenchReloadHandlers.get(browserWindow)?.(ignoreCache);
      },
    };
  }

  if (submenu) {
    return { ...base, submenu: submenu.map((child) => toMenuTemplateItem(child, browserWindow)) };
  }

  return base;
}

function toMenuTemplate(items: SerializableMenuItem[], browserWindow: BrowserWindow | null): MenuItemConstructorOptions[] {
  return items.map((item) => toMenuTemplateItem(item, browserWindow));
}

function buildMenuFromDescriptor(browserWindow: BrowserWindow | null, descriptor: ApplicationMenuDescriptor) {
  return Menu.buildFromTemplate(toMenuTemplate(descriptor.items, browserWindow));
}

function logMenuRebuild(descriptor: ApplicationMenuDescriptor): void {
  console.debug('[application-menu] rebuilt native menu', {
    webContentsId: descriptor.webContentsId,
    topLevelItems: descriptor.items.map((item) => item.label ?? item.role ?? item.type ?? '(unnamed)'),
    requestedRebuilds: requestedRebuildCount,
    actualRebuilds: actualRebuildCount,
  });
}

export function createApplicationMenu(
  browserWindow: BrowserWindow | null = null,
  state: AppMenuState = currentAppMenuState,
) {
  return buildMenuFromDescriptor(browserWindow, buildApplicationMenuDescriptor(browserWindow, state));
}

export function updateApplicationMenu(browserWindow: BrowserWindow | null, state: AppMenuState): void {
  currentAppMenuState = state;
  const nextDescriptor = buildApplicationMenuDescriptor(browserWindow, state);

  if (isDevelopment()) {
    requestedRebuildCount += 1;
  }

  if (installedDescriptor && isDeepStrictEqual(installedDescriptor, nextDescriptor)) {
    return;
  }

  Menu.setApplicationMenu(buildMenuFromDescriptor(browserWindow, nextDescriptor));
  installedDescriptor = nextDescriptor;

  if (isDevelopment()) {
    actualRebuildCount += 1;
    logMenuRebuild(nextDescriptor);
  }
}

export function resetApplicationMenuState(): void {
  installedDescriptor = null;
  requestedRebuildCount = 0;
  actualRebuildCount = 0;
}

export function getInlineWindowMenuItems(): InlineWindowMenuItem[] {
  const menu = Menu.getApplicationMenu();
  if (!menu) return [];

  return menu.items
    .filter((item) => item.id && item.label && item.submenu)
    .map((item) => ({ id: item.id, label: item.label }));
}

export function popupInlineWindowMenu(
  menuId: string,
  browserWindow: BrowserWindow,
  bounds: InlineWindowMenuBounds,
): Promise<void> {
  const menu = Menu.getApplicationMenu();
  const popup = menuId === 'application-menu' ? menu : menu?.items.find((item) => item.id === menuId)?.submenu;
  if (!popup) return Promise.resolve();

  // Renderer bounds are CSS pixels. Electron positions menus in window coordinates.
  const zoom = browserWindow.webContents.getZoomFactor();
  return new Promise((resolve) => {
    popup.popup({
      window: browserWindow,
      x: Math.round(bounds.x * zoom),
      y: Math.round(bounds.y * zoom),
      callback: () => { resolve(); },
    });
  });
}
