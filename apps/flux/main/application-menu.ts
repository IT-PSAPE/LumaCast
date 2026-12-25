// The native menu. The template is a pure function, so labels and commands can
// be tested without a real menu. Having our own also keeps Electron's default
// out of the shipped app: its Reload would blank the window.
import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { APP_IDENTITY } from './app-identity';
import type { AppCommand } from '../shared/app-command';

export interface ApplicationMenuDeps {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  emit: (command: AppCommand) => void;
}
type Item = MenuItemConstructorOptions;
const LINE: Item = { type: 'separator' };

export function buildApplicationMenuTemplate({ platform, isPackaged, emit }: ApplicationMenuDeps): Item[] {
  const mac = platform === 'darwin';
  const item = (label: string, command: AppCommand, accelerator?: string): Item => ({ label, accelerator, click: () => emit(command) });
  // The window handles these keys itself, because in a text field they mean
  // something else. The menu only shows them.
  const shown = (label: string, command: AppCommand, accelerator: string): Item => ({ ...item(label, command, accelerator), registerAccelerator: false });
  const about: Item = { label: `About ${APP_IDENTITY.name}`, click: () => app.showAboutPanel() };
  const assistant = item('Assistant', 'assistant', 'CmdOrCtrl+J'), settings = item('Settings…', 'settings', 'CmdOrCtrl+,');

  return [
    ...(mac
      ? [{
          label: APP_IDENTITY.name,
          submenu: [about, LINE, settings, assistant, LINE, { role: 'services' }, LINE, { role: 'hide', label: `Hide ${APP_IDENTITY.name}` }, { role: 'hideOthers' }, { role: 'unhide' }, LINE, { role: 'quit', label: `Quit ${APP_IDENTITY.name}` }],
        } satisfies Item]
      : []),
    {
      label: 'File',
      submenu: [
        item('Import Photos…', 'import-photos', 'CmdOrCtrl+I'),
        item('Import Folder…', 'import-folder', 'Shift+CmdOrCtrl+I'),
        LINE,
        item('Export…', 'export', 'CmdOrCtrl+E'),
        LINE,
        item('Recently Removed…', 'recently-removed'),
        ...(mac ? [LINE, { role: 'close' } satisfies Item] : [LINE, settings, assistant, LINE, { role: 'quit' } satisfies Item]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        shown('Undo', 'undo', 'CmdOrCtrl+Z'),
        shown('Redo', 'redo', 'Shift+CmdOrCtrl+Z'),
        LINE,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        shown('Select All', 'select-all', 'CmdOrCtrl+A'),
      ],
    },
    {
      label: 'Photo',
      submenu: [
        item('Auto…', 'auto', 'Shift+CmdOrCtrl+A'),
        LINE,
        item('Copy Edits', 'copy-edits', 'Shift+CmdOrCtrl+C'),
        item('Paste Edits', 'paste-edits', 'Shift+CmdOrCtrl+V'),
        item('Reset Edits', 'reset-edits', 'Shift+CmdOrCtrl+R'),
        LINE,
        shown('Pick', 'pick', 'P'),
        shown('Reject', 'reject', 'X'),
        shown('Remove Flag', 'unflag', 'U'),
        {
          label: 'Rating',
          submenu: [
            ...([1, 2, 3, 4, 5] as const).map((stars) => shown('★'.repeat(stars), `rate-${stars}`, String(stars))),
            shown('No Stars', 'rate-0', '0'),
          ],
        },
        LINE,
        item('Adjust', 'tool-adjust'),
        shown('Crop', 'tool-crop', 'C'),
        shown('Retouch', 'tool-retouch', 'Q'),
        shown('Masks', 'tool-masks', 'M'),
        LINE,
        shown('Remove from Library', 'remove', 'Delete'),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Library', 'view-library'),
        shown('Edit', 'view-edit', 'E'),
        LINE,
        shown('Grid or One Photo', 'toggle-grid', 'G'),
        shown('Next Photo', 'next', 'Right'),
        shown('Previous Photo', 'previous', 'Left'),
        LINE,
        item('Fit', 'zoom-fit', 'CmdOrCtrl+0'),
        item('Actual Size', 'zoom-full', 'CmdOrCtrl+1'),
        shown('Compare with Original', 'compare', '\\'),
        shown('Show Clipping', 'toggle-clipping', 'J'),
        LINE,
        item('Shoots', 'toggle-shoots'),
        item('Photos', 'toggle-photos'),
        item('Property panel', 'toggle-inspector'),
        LINE,
        ...(isPackaged ? [] : ([{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, LINE] satisfies Item[])),
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: mac ? [{ role: 'minimize' }, { role: 'zoom' }, LINE, { role: 'front' }] : [{ role: 'minimize' }, { role: 'close' }],
    },
    // Without an app menu, About lives in Help.
    ...(mac ? [] : [{ role: 'help', label: 'Help', submenu: [about] } satisfies Item]),
  ];
}

export function installApplicationMenu(deps: ApplicationMenuDeps): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate(deps)));
}
