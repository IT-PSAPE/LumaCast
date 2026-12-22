import { vi } from 'vitest';

type Listener = (event: unknown, ...args: unknown[]) => unknown;

const electronHarness = vi.hoisted(() => {
  type Callback = (event: unknown, ...args: unknown[]) => unknown;
  const handles = new Map<string, Callback>();
  const listeners = new Map<string, Callback[]>();
  const windows = new WeakMap<object, object>();
  const electron = {
    ipcMain: {
      handle: (channel: string, handler: Callback) => {
        if (handles.has(channel)) throw new Error(`Duplicate handler: ${channel}`);
        handles.set(channel, handler);
      },
      on: (channel: string, listener: Callback) => {
        listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
      },
    },
    BrowserWindow: { fromWebContents: vi.fn((sender: object) => windows.get(sender) ?? null) },
    app: { isPackaged: false, getPath: vi.fn(() => '/virtual/cast-test'), getAppMetrics: vi.fn(() => [] as Array<{ type: string; cpu: { percentCPUUsage: number }; memory: { workingSetSize: number } }>) },
    dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
    clipboard: { readText: vi.fn(), writeText: vi.fn() },
    shell: { openPath: vi.fn() },
    nativeImage: { createFromBuffer: vi.fn() },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`)),
      decryptString: vi.fn((value: Buffer) => value.toString().slice('sealed:'.length)),
    },
    net: { fetch: vi.fn() },
  };
  return { handles, listeners, windows, electron };
});

vi.mock('electron', () => electronHarness.electron);

export { electronHarness };

export function resetIpcHarness() {
  electronHarness.handles.clear();
  electronHarness.listeners.clear();
}

export function createIpcWindow(url = 'http://127.0.0.1:5173/') {
  const frame = { url, postMessage: vi.fn() };
  const sender = {
    mainFrame: frame,
    getURL: () => url,
    isDestroyed: vi.fn(() => false),
    on: vi.fn(),
    send: vi.fn(),
  };
  const window = { webContents: sender, isDestroyed: vi.fn(() => false) };
  electronHarness.windows.set(sender, window);
  const event = { sender, senderFrame: frame };
  return { window, sender, frame, event };
}

export function invokeIpc(channel: string, event: unknown, ...args: unknown[]) {
  const handler: Listener | undefined = electronHarness.handles.get(channel);
  if (!handler) throw new Error(`Missing handler: ${channel}`);
  return handler(event, ...args);
}

export function sendIpc(channel: string, event: unknown, ...args: unknown[]) {
  const listeners = electronHarness.listeners.get(channel);
  if (!listeners?.length) throw new Error(`Missing listener: ${channel}`);
  for (const listener of listeners) listener(event, ...args);
}
