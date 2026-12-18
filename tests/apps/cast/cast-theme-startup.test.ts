// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Cast theme startup', () => {
  it.each([
    { stored: 'system', systemDark: false, mode: 'system', resolved: 'light' },
    { stored: 'light', systemDark: true, mode: 'light', resolved: 'light' },
    { stored: 'invalid', systemDark: false, mode: 'dark', resolved: 'dark' },
    { stored: null, systemDark: false, mode: 'dark', resolved: 'dark' },
  ])('restores $stored with the current system preference', async ({ stored, systemDark, mode, resolved }) => {
    if (stored !== null) window.localStorage.setItem('cast-theme-mode', stored);
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: systemDark })));
    vi.resetModules();
    const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
    expect(useAppStore.getState()).toMatchObject({
      themeMode: mode, systemPref: systemDark ? 'dark' : 'light', resolvedTheme: resolved,
    });
    useAppStore.getState().setThemeMode('system');
    useAppStore.getState().setSystemPref(systemDark ? 'light' : 'dark');
    expect(useAppStore.getState().resolvedTheme).toBe(systemDark ? 'light' : 'dark');
    expect(window.localStorage.getItem('cast-theme-mode')).toBe('system');
  });
});
