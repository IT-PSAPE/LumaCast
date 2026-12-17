import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const mocks = vi.hoisted(() => ({
  displays: [] as Array<{ id: number; label: string; size: { width: number; height: number }; scaleFactor: number; bounds: { x: number; y: number; width: number; height: number } }>,
  screenListeners: new Map<string, (event: unknown, display: unknown) => void>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler), removeHandler: (name: string) => mocks.handlers.delete(name) },
  screen: {
    getAllDisplays: () => mocks.displays,
    getDisplayMatching: () => mocks.displays[0],
    on: (name: string, listener: (event: unknown, display: unknown) => void) => mocks.screenListeners.set(name, listener),
    off: (name: string) => mocks.screenListeners.delete(name),
  },
}));
vi.mock('../../../../apps/cast/main/ipc/rpc', () => ({ safeHandle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) }));
const { createOutputDisplays } = await import('../../../../apps/cast/main/output-displays');
const { OUTPUT_DISPLAY_CHANNELS } = await import('../../../../apps/cast/main/bridge-channels');

const laptop = { id: 1, label: 'Built-in', size: { width: 1512, height: 982 }, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1512, height: 982 } };
const projector = { id: 5, label: '', size: { width: 1920, height: 1080 }, scaleFactor: 1, bounds: { x: 1512, y: 0, width: 1920, height: 1080 } };
const NAME = 'lumacast-output:5:audience';

function workbench() {
  const contents = { on: vi.fn(), send: vi.fn() };
  return { window: { on: vi.fn(), isDestroyed: () => false, getBounds: () => laptop.bounds, webContents: contents } as unknown as BrowserWindow, contents };
}
function popup() {
  return { once: vi.fn(), isDestroyed: () => false, destroy: vi.fn(), setAlwaysOnTop: vi.fn(), setBounds: vi.fn(), showInactive: vi.fn(), show: vi.fn() };
}
function setup() {
  const { window, contents } = workbench();
  const outputs = createOutputDisplays(() => window);
  outputs.start();
  outputs.attachWindow(window);
  const created = contents.on.mock.calls.find(([name]) => name === 'did-create-window')![1] as (popup: unknown, details: { frameName: string }) => void;
  return { outputs, contents, created };
}

beforeEach(() => { mocks.displays = [laptop, projector]; mocks.screenListeners.clear(); mocks.handlers.clear(); });

describe('output displays', () => {
  it('lists displays in real pixels, marks the one LumaCast is on, and names one without a label', () => {
    setup();
    expect(mocks.handlers.get(OUTPUT_DISPLAY_CHANNELS.list)!()).toEqual([
      { id: '1', name: 'Built-in', width: 3024, height: 1964, hostsWorkbench: true },
      { id: '5', name: 'Display 2', width: 1920, height: 1080, hostsWorkbench: false },
    ]);
  });

  it('allows only a blank window on a connected display, and leaves other windows to their own rule', () => {
    const { outputs } = setup();
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: 'stream-popout' })).toBeNull();
    expect(outputs.windowOpenPolicy({ url: 'https://example.com', frameName: NAME })).toEqual({ action: 'deny' });
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: 'lumacast-output:99:audience' })).toEqual({ action: 'deny' });
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: NAME })).toMatchObject({
      action: 'allow', overrideBrowserWindowOptions: { ...projector.bounds, frame: false, show: false },
    });
  });

  it('fills the display without taking the keyboard, and ignores windows that are not outputs', () => {
    const { created } = setup();
    const output = popup();
    created(output, { frameName: NAME });
    expect(output.setBounds).toHaveBeenCalledWith(projector.bounds);
    expect(output.showInactive).toHaveBeenCalledOnce();
    expect(output.show).not.toHaveBeenCalled();
    const other = popup();
    created(other, { frameName: 'stream-popout' });
    expect(other.showInactive).not.toHaveBeenCalled();
  });

  it('follows a display that changes size and closes the window when it is unplugged', () => {
    const { created, contents } = setup();
    const output = popup();
    created(output, { frameName: NAME });
    const resized = { ...projector, bounds: { ...projector.bounds, width: 1280, height: 720 } };
    mocks.screenListeners.get('display-metrics-changed')!({}, resized);
    expect(output.setBounds).toHaveBeenLastCalledWith(resized.bounds);

    mocks.displays = [laptop];
    mocks.screenListeners.get('display-removed')!({}, resized);
    expect(output.destroy).toHaveBeenCalledOnce();
    expect(contents.send).toHaveBeenLastCalledWith(OUTPUT_DISPLAY_CHANNELS.changed, [expect.objectContaining({ id: '1' })]);
  });

  it('stops listening when LumaCast closes', () => {
    const { outputs } = setup();
    outputs.stop();
    expect(mocks.screenListeners.size).toBe(0);
    expect(mocks.handlers.size).toBe(0);
  });
});
