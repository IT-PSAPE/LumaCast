import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const fixture = vi.hoisted(() => ({
  register: vi.fn(() => true), unregister: vi.fn(), configure: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, protocol: {}, shell: {}, safeStorage: {},
  globalShortcut: { register: fixture.register, unregister: fixture.unregister },
}));
vi.mock('../../../packages/stream-host/src/media-engine-path', () => ({ configureMediaEngine: fixture.configure }));

import { createStreamHost } from '../../../packages/stream-host/src/create-stream-host';

it('registers shortcuts without Studio, suspends capture, and restores after navigation', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-cold-shortcuts-'));
  try {
    const listeners = new Map<string, () => void>();
    const contents = { on: (event: string, callback: () => void) => { listeners.set(event, callback); }, isDestroyed: () => false };
    const window = { webContents: contents, isDestroyed: () => false };
    const createServices = vi.fn();
    const host = createStreamHost({
      dataDirectory: directory, resources: { mediaEngine: {} } as never,
      getWindow: () => window as never, isTrustedUrl: () => true, env: {},
      overrides: { createServices },
    });
    host.attachWindow(window as never);
    const profile = await host.prepareStreamShortcuts();
    expect(profile.registrationError).toBeUndefined();
    expect(host.started).toBe(false);
    expect(createServices).not.toHaveBeenCalled();
    expect(fixture.register).toHaveBeenCalledTimes(4);

    host.setShortcutCapture(true);
    expect(fixture.unregister).toHaveBeenCalledTimes(4);
    const duringCapture = await host.prepareStreamShortcuts();
    expect(duringCapture.registrationError).toBeUndefined();
    expect(fixture.register).toHaveBeenCalledTimes(4);
    host.setShortcutCapture(false);
    expect(fixture.register).toHaveBeenCalledTimes(8);

    listeners.get('did-navigate')?.();
    expect(fixture.unregister).toHaveBeenCalledTimes(8);
    await host.prepareStreamShortcuts();
    expect(fixture.register).toHaveBeenCalledTimes(12);
    listeners.get('destroyed')?.();
    expect(fixture.unregister).toHaveBeenCalledTimes(12);
    host.unregister();
    expect(fixture.unregister).toHaveBeenCalledTimes(12);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
