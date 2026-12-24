import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/** Electron's own menus, without Reload and Developer Tools in a packaged app: a reload loses the open files. */
export function menuTemplate(platform: NodeJS.Platform, packaged: boolean): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin';
  const forDevelopment: MenuItemConstructorOptions[] = packaged ? []
    : [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }];
  return [
    ...(mac ? [{ role: 'appMenu' } as const] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...forDevelopment,
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    // macOS adds its search field. Elsewhere this menu would be empty.
    ...(mac ? [{ role: 'help', submenu: [] } as const satisfies MenuItemConstructorOptions] : []),
  ];
}

export function installApplicationMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(process.platform, app.isPackaged)));
}
