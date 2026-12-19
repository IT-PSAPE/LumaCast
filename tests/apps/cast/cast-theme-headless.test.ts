import { expect, it } from 'vitest';

it('uses a dark default and supports theme changes without a browser window', async () => {
  const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
  expect(useAppStore.getState()).toMatchObject({ themeMode: 'dark', systemPref: 'dark', resolvedTheme: 'dark' });
  useAppStore.getState().setThemeMode('system');
  useAppStore.getState().setSystemPref('light');
  expect(useAppStore.getState().resolvedTheme).toBe('light');
});
