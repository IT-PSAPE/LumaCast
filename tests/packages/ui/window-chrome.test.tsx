// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowChrome } from '@lumacast/ui';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each(['LumaCast/0.3.0', 'LumaCloud/0.2.0'])('%s window chrome', (app) => {
  it.each([
    ['Win32', 'Windows NT 10.0; Win64; x64', 'win32'],
    ['Linux x86_64', 'X11; Linux x86_64', 'linux'],
    ['MacIntel', 'Macintosh; Intel Mac OS X 10_15_7', 'darwin'],
    ['', 'Windows NT 10.0', 'win32'],
    ['', 'X11; Linux x86_64', 'linux'],
    ['', 'Macintosh; Intel Mac OS X 10_15_7', 'darwin'],
  ])('detects the OS from %s (%s) independently of the app name', (platform, os, expected) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${os}) ${app} Electron/44.10.2`);
    render(<WindowChrome><WindowChrome.Start>Show</WindowChrome.Start></WindowChrome>);
    expect(screen.getByRole('banner').dataset.platform).toBe(expected);
  });
});
