import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const held = vi.hoisted(() => new Set<string>());
vi.mock('electron', () => ({
  app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: { on: vi.fn(), removeListener: vi.fn() }, protocol: {}, shell: {}, safeStorage: {},
  globalShortcut: { register: (key: string) => { held.add(key); return true; }, unregister: (key: string) => { held.delete(key); } },
}));
vi.mock('../../../packages/stream-host/src/media-engine-path', () => ({ configureMediaEngine: vi.fn() }));

import { createStreamHost } from '../../../packages/stream-host/src/create-stream-host';

// What LumaCast does when this machine starts following another machine's session, and when it stops.
it.each([false, true])('releases the system-wide shortcuts on teardown and takes them again (studio started: %s)', async (started) => {
  held.clear();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-session-shortcuts-'));
  try {
    const window = { webContents: { on: vi.fn(), isDestroyed: () => false }, isDestroyed: () => false };
    const stop = () => ({ closeAll: vi.fn(), stopAll: vi.fn() });
    const host = createStreamHost({
      dataDirectory: directory, resources: { mediaEngine: {} } as never, getWindow: () => window as never, isTrustedUrl: () => true, env: {},
      overrides: {
        createServices: (({ shortcutServices }: { shortcutServices: object }) => ({
          ...shortcutServices, browserSources: stop(), applicationAudio: stop(), zoomStreaming: stop(), youtubeLive: stop(), streamOutput: stop(), recordings: stop(), recordingPreferences: { load: async () => undefined },
        })) as never,
        registerIpc: () => () => undefined,
        registerNdi: () => ({ unregister: vi.fn(), close: async () => undefined }) as never,
      },
    });
    await host.prepareStreamShortcuts();
    if (started) host.start();
    expect(host.started).toBe(started);
    const before = [...held].sort();
    expect(before).toHaveLength(4);
    const loading = host.prepareStreamShortcuts();
    await host.teardown();
    // One that was still loading must not bring them back.
    expect((await loading).registrationError).toBeTruthy();
    expect([...held]).toEqual([]);
    expect((await host.prepareStreamShortcuts()).registrationError).toBeUndefined();
    expect([...held].sort()).toEqual(before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
