// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

const electron = vi.hoisted(() => ({
  app: { quit: vi.fn() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  clipboard: {}, BrowserWindow: {}, dialog: {}, shell: {}, Menu: {}, webContents: {},
}));
vi.mock('electron', () => electron);
vi.mock('../../../../apps/stream/node_modules/electron/index.js', () => electron);
import { registerStreamIpc } from '../../../../apps/stream/main/ipc';
import { IPC_CHANNELS } from '../../../../apps/stream/main/ipc-channels';

afterEach(() => vi.clearAllMocks());

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function registerWithTrustedFrame() {
  const frame = { url: 'app://trusted' };
  const contents = { mainFrame: frame };
  // Dependencies are never reached: authorization must fail before any handler touches them.
  const unreachable = () => new Proxy({}, { get: () => () => { throw new Error('dependency reached before authorization'); } });
  const dependencies = new Proxy({} as Record<string, unknown>, {
    get: (_, key) => key === 'getContents' ? () => contents : key === 'isTrustedUrl' ? (url: string) => url === 'app://trusted' : unreachable(),
  });
  const register = registerStreamIpc as unknown as (dependencies: unknown) => () => void;
  register(dependencies);
  const handlers = electron.ipcMain.handle.mock.calls as Array<[string, Handler]>;
  return { frame, contents, handlers };
}

describe('Stream IPC sender authorization', () => {
  it('registers a handler for a substantial set of known channels', () => {
    const { handlers } = registerWithTrustedFrame();
    const known = new Set<string>(Object.values(IPC_CHANNELS));
    expect(handlers.length).toBeGreaterThan(40);
    for (const [channel] of handlers) expect(known.has(channel)).toBe(true);
    expect(new Set(handlers.map(([channel]) => channel)).size).toBe(handlers.length);
  });

  it('rejects every registered channel for an untrusted sender without touching dependencies', async () => {
    const { frame, contents, handlers } = registerWithTrustedFrame();
    const untrustedEvents = [
      { sender: {}, senderFrame: frame },
      { sender: contents, senderFrame: { url: 'app://trusted' } },
      { sender: contents, senderFrame: null },
      { sender: contents, senderFrame: { url: 'https://evil.example', ...{} } },
    ];
    for (const [channel, handler] of handlers) {
      for (const event of untrustedEvents) {
        await expect(
          Promise.resolve().then(() => handler(event as unknown as IpcMainInvokeEvent)),
          `${channel} must reject an untrusted sender`,
        ).rejects.toThrow('Untrusted renderer invocation.');
      }
    }
  });

  it('rejects every channel when the main frame navigated away from the trusted URL', async () => {
    const { frame, contents, handlers } = registerWithTrustedFrame();
    frame.url = 'https://evil.example';
    for (const [channel, handler] of handlers) {
      await expect(
        Promise.resolve().then(() => handler({ sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent)),
        `${channel} must reject after navigation`,
      ).rejects.toThrow('Untrusted renderer invocation.');
    }
  });
});
