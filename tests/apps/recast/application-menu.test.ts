import type { MenuItemConstructorOptions } from 'electron';
import { expect, it, vi } from 'vitest';
import { menuTemplate } from '../../../apps/recast/main/application-menu';

vi.mock('electron', () => ({ app: {}, Menu: {} }));

const roles = (items: MenuItemConstructorOptions[]): unknown[] =>
  items.flatMap((item) => [item.role, ...(Array.isArray(item.submenu) ? roles(item.submenu) : [])]).filter(Boolean);
const forDevelopment = ['reload', 'forceReload', 'toggleDevTools'];

it.each(['darwin', 'win32', 'linux'] as const)('offers Reload and Developer Tools on %s only in development', (platform) => {
  const packaged = roles(menuTemplate(platform, true));
  expect(packaged).toEqual(expect.arrayContaining(['fileMenu', 'editMenu', 'togglefullscreen', 'windowMenu']));
  expect(packaged.includes('appMenu')).toBe(platform === 'darwin');
  for (const role of [...forDevelopment, 'viewMenu']) expect(packaged).not.toContain(role);
  expect(roles(menuTemplate(platform, false))).toEqual(expect.arrayContaining(forDevelopment));
});
