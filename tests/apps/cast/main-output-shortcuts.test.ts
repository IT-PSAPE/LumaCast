import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTPUT_SHORTCUT_CHANNELS } from '../../../apps/cast/main/bridge-channels';

const fake = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
  const callbacks = new Map<string, () => void>();
  const denied = new Set<string>();
  return {
    handlers, callbacks, denied,
    handle: vi.fn((channel: string, handler: (event: unknown, value: unknown) => unknown) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (denied.has(accelerator) || callbacks.has(accelerator)) return false;
      callbacks.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string) => callbacks.delete(accelerator)),
    trust: vi.fn(),
  };
});
vi.mock('electron', () => ({
  ipcMain: { handle: fake.handle, removeHandler: fake.removeHandler },
  globalShortcut: { register: fake.register, unregister: fake.unregister },
}));
vi.mock('../../../apps/cast/main/security', () => ({ assertTrustedIpcSender: fake.trust }));

import { OutputShortcutBridge } from '../../../apps/cast/main/output-shortcuts';

class WindowFake extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false, setIgnoreMenuShortcuts: vi.fn() });
  destroyed = false;
  focused = true;
  isDestroyed() { return this.destroyed; }
  isFocused() { return this.focused; }
}

function setup() {
  const window = new WindowFake();
  const streamHost = { setShortcutCapture: vi.fn() };
  const bridge = new OutputShortcutBridge(() => window as never, streamHost);
  bridge.start();
  bridge.attachWindow(window as never);
  const invoke = (channel: string, value: unknown, sender: unknown = window.webContents) =>
    fake.handlers.get(channel)!({ sender }, value);
  const set = (value: unknown, sender?: unknown) => invoke(OUTPUT_SHORTCUT_CHANNELS.set, value, sender);
  const capture = (value: unknown) => invoke(OUTPUT_SHORTCUT_CHANNELS.capture, value);
  return { window, streamHost, bridge, set, capture };
}

beforeEach(() => {
  fake.handlers.clear();
  fake.callbacks.clear();
  fake.denied.clear();
  vi.clearAllMocks();
});

describe('Cast output shortcuts', () => {
  it('authorizes the workbench, validates bindings and suppresses held-key repeats', () => {
    const { window, set } = setup();
    expect(() => set({ a: 'Control+Shift+F11' }, {})).toThrow('workbench window');
    expect(fake.trust).toHaveBeenCalled();
    expect(() => set(Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(i), ''])))).toThrow('Too many');
    expect(() => set({ a: 'Control+Shift+F11', b: 'Shift+Control+F11' })).toThrow('unique');
    expect(() => set({ ['x'.repeat(129)]: '' })).toThrow('Invalid output shortcut');
    expect(fake.callbacks.size).toBe(0);
    set({ stage: 'shift+control+f11', audience: '' });
    expect([...fake.callbacks.keys()]).toEqual(['Control+Shift+F11']);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      fake.callbacks.get('Control+Shift+F11')!();
      fake.callbacks.get('Control+Shift+F11')!();
      expect(window.webContents.send).toHaveBeenCalledOnce();
      expect(window.webContents.send).toHaveBeenCalledWith(OUTPUT_SHORTCUT_CHANNELS.activated, 'stage');
      now.mockReturnValue(1300);
      fake.callbacks.get('Control+Shift+F11')!();
      now.mockReturnValue(1600);
      fake.callbacks.get('Control+Shift+F11')!();
      expect(window.webContents.send).toHaveBeenCalledTimes(1);
      now.mockReturnValue(2300);
      fake.callbacks.get('Control+Shift+F11')!();
      expect(window.webContents.send).toHaveBeenCalledTimes(2);
    } finally { now.mockRestore(); }
    set(Object.fromEntries([['__proto__', 'Control+Shift+F8']]));
    fake.callbacks.get('Control+Shift+F8')!();
    expect(window.webContents.send).toHaveBeenLastCalledWith(OUTPUT_SHORTCUT_CHANNELS.activated, '__proto__');
  });

  it('ignores queued callbacks from an old registration of the same accelerator', () => {
    const { window, set } = setup();
    set({ stage: 'Control+Shift+F11', audience: 'Control+Shift+F8' });
    const stale = fake.callbacks.get('Control+Shift+F11')!;
    set({ stage: 'Control+Shift+F11' });
    const current = fake.callbacks.get('Control+Shift+F11')!;
    expect(current).not.toBe(stale);
    stale();
    expect(window.webContents.send).not.toHaveBeenCalled();
    current();
    expect(window.webContents.send).toHaveBeenCalledWith(OUTPUT_SHORTCUT_CHANNELS.activated, 'stage');
  });

  it('rejects Linux virtual-console shortcuts before registration', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...original, value: 'linux' });
    try {
      const { set } = setup();
      expect(() => set({ stage: 'Control+Alt+F9' })).toThrow('Linux virtual consoles');
      expect(() => set({ stage: 'Alt+Control+Shift+F8' })).toThrow('Linux virtual consoles');
      expect(fake.register).not.toHaveBeenCalled();
      set({ stage: 'Control+Shift+F11' });
      expect(fake.callbacks.has('Control+Shift+F11')).toBe(true);
    } finally { Object.defineProperty(process, 'platform', original); }
  });

  it('restores the previous set when registration fails and leaves errors visible', () => {
    const { set } = setup();
    set({ stage: 'Control+Shift+F11' });
    fake.denied.add('Control+Shift+F8');
    expect(() => set({ audience: 'Control+Shift+F8' })).toThrow(/register Ctrl\+Shift\+F8.*may already be in use/);
    expect([...fake.callbacks.keys()]).toEqual(['Control+Shift+F11']);
    set({ stage: 'Control+Shift+F11' });
    expect([...fake.callbacks.keys()]).toEqual(['Control+Shift+F11']);
  });

  it('releases output and Stream shortcuts during capture and restores them afterward', () => {
    const { window, streamHost, set, capture } = setup();
    set({ stage: 'Control+Shift+F11' });
    capture(true);
    expect(fake.callbacks.size).toBe(0);
    expect(streamHost.setShortcutCapture).toHaveBeenCalledWith(true);
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenCalledWith(true);
    set({ stage: 'Control+Shift+F8' });
    expect(fake.callbacks.size).toBe(0);
    window.emit('blur');
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
    window.emit('focus');
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true);
    capture(false);
    expect([...fake.callbacks.keys()]).toEqual(['Control+Shift+F8']);
    expect(streamHost.setShortcutCapture).toHaveBeenLastCalledWith(false);
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
  });

  it('ends capture after a registration conflict and restores unaffected bindings for retry', () => {
    const { window, set, capture } = setup();
    set({ stage: 'Control+Shift+F11', audience: 'Control+Shift+F8' });
    capture(true);
    set({ stage: 'Control+Shift+F11', audience: 'Control+Shift+F10', third: 'Control+Shift+F9' });
    fake.denied.add('Control+Shift+F10');
    expect(() => capture(false)).toThrow(/register Ctrl\+Shift\+F10.*may already be in use/);
    expect([...fake.callbacks.keys()].sort()).toEqual(['Control+Shift+F11', 'Control+Shift+F8', 'Control+Shift+F9'].sort());
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
    expect(() => set({ stage: 'Control+Shift+F11', audience: 'Control+Shift+F10', third: 'Control+Shift+F9' })).toThrow(/register Ctrl\+Shift\+F10.*may already be in use/);
    fake.denied.clear();
    set({ stage: 'Control+Shift+F11', audience: 'Control+Shift+F10', third: 'Control+Shift+F9' });
    expect([...fake.callbacks.keys()].sort()).toEqual(['Control+Shift+F11', 'Control+Shift+F10', 'Control+Shift+F9'].sort());
  });

  it('surfaces Stream restoration failures, resumes Cast and menu shortcuts, and retries later', () => {
    const { window, streamHost, set, capture } = setup();
    set({ stage: 'Control+Shift+F11' });
    capture(true);
    let blocked = true;
    streamHost.setShortcutCapture.mockImplementation((active: boolean) => {
      if (!active && blocked) throw new Error('Stream shortcut is in use.');
    });
    expect(() => capture(false)).toThrow('Stream shortcut is in use.');
    expect([...fake.callbacks.keys()]).toEqual(['Control+Shift+F11']);
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
    // Applying corrected bindings may release outputs before replacing the
    // unavailable Stream chord. Do not retry the old chord in that step.
    set({ stage: 'Control+Shift+F8' });
    expect(() => capture(false)).toThrow('Stream shortcut is in use.');
    blocked = false;
    capture(false);
    expect(streamHost.setShortcutCapture).toHaveBeenLastCalledWith(false);
  });

  it('releases on reload, close, and stop', () => {
    const { window, streamHost, bridge, set, capture } = setup();
    set({ stage: 'Control+Shift+F11' });
    capture(true);
    capture(false);
    window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(fake.callbacks.size).toBe(1);
    window.webContents.emit('did-navigate');
    expect(fake.callbacks.size).toBe(0);
    set({ stage: 'Control+Shift+F11' });
    capture(true);
    window.webContents.emit('render-process-gone');
    expect(streamHost.setShortcutCapture).toHaveBeenLastCalledWith(false);
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
    set({ stage: 'Control+Shift+F11' });
    window.emit('closed');
    expect(fake.callbacks.size).toBe(0);
    set({ stage: 'Control+Shift+F11' });
    bridge.stop();
    expect(fake.callbacks.size).toBe(0);
    expect(fake.handlers.size).toBe(0);
  });
});
