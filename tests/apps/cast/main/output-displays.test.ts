import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

type Bounds = { x: number; y: number; width: number; height: number };
function overlapArea(left: Bounds, right: Bounds): number {
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x));
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y));
  return width * height;
}

const mocks = vi.hoisted(() => ({
  displays: [] as Array<{ id: number; label: string; size: { width: number; height: number }; scaleFactor: number; bounds: { x: number; y: number; width: number; height: number } }>,
  screenListeners: new Map<string, (event: unknown, display: unknown) => void>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(name, handler), removeHandler: (name: string) => mocks.handlers.delete(name) },
  screen: {
    getAllDisplays: () => mocks.displays,
    getDisplayMatching: (bounds: Bounds) => mocks.displays.reduce((best, display) =>
      overlapArea(display.bounds, bounds) > overlapArea(best.bounds, bounds) ? display : best
    ),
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
  let bounds = laptop.bounds;
  const contents = { on: vi.fn(), send: vi.fn() };
  return {
    window: { on: vi.fn(), isDestroyed: () => false, getBounds: () => bounds, webContents: contents } as unknown as BrowserWindow,
    contents,
    moveTo: (next: typeof bounds) => { bounds = next; },
  };
}
function popup(bounds: Bounds = projector.bounds, visible = true) {
  let destroyed = false;
  return {
    on: vi.fn(), once: vi.fn(), isDestroyed: () => destroyed, isVisible: () => visible, getBounds: () => bounds,
    destroy: vi.fn(() => { destroyed = true; }), setAlwaysOnTop: vi.fn(), setBounds: vi.fn(), showInactive: vi.fn(), show: vi.fn(),
  };
}
function setup() {
  const { window, contents, moveTo } = workbench();
  const outputs = createOutputDisplays(() => window);
  outputs.start();
  outputs.attachWindow(window);
  const created = contents.on.mock.calls.find(([name]) => name === 'did-create-window')![1] as (popup: unknown, details: { frameName: string }) => void;
  const beforeInput = contents.on.mock.calls.find(([name]) => name === 'before-input-event')![1] as (event: { preventDefault: () => void }, input: { type: string; key: string; isAutoRepeat?: boolean }) => void;
  return { outputs, contents, created, beforeInput, moveTo };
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

  it('destroys an output if its display disappears between opening and creation', () => {
    const { created } = setup();
    mocks.displays = [laptop];
    const output = popup();
    created(output, { frameName: NAME });
    expect(output.destroy).toHaveBeenCalledOnce();
    expect(output.showInactive).not.toHaveBeenCalled();
  });

  it('routes Escape only to the topmost output covering the workbench', () => {
    const { created, beforeInput, moveTo } = setup();
    const first = popup();
    const second = popup();
    created(first, { frameName: NAME });
    created(second, { frameName: 'lumacast-output:5:stage' });
    const event = { preventDefault: vi.fn() };
    const escape = { type: 'keyDown', key: 'Escape' };

    beforeInput(event, escape);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(first.destroy).not.toHaveBeenCalled();
    expect(second.destroy).not.toHaveBeenCalled();

    moveTo(projector.bounds);
    beforeInput(event, { ...escape, type: 'keyUp' });
    beforeInput(event, { ...escape, key: 'Enter' });
    expect(event.preventDefault).not.toHaveBeenCalled();
    beforeInput(event, { ...escape, isAutoRepeat: true });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(second.destroy).not.toHaveBeenCalled();

    beforeInput(event, escape);
    expect(second.destroy).toHaveBeenCalledOnce();
    expect(first.destroy).not.toHaveBeenCalled();
    beforeInput(event, escape);
    expect(first.destroy).toHaveBeenCalledOnce();
    event.preventDefault.mockClear();
    beforeInput(event, { ...escape, isAutoRepeat: true });
    beforeInput(event, { ...escape, type: 'keyUp' });
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    event.preventDefault.mockClear();
    beforeInput(event, escape);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('uses the last focused output when several cover the workbench', () => {
    const { created, beforeInput, moveTo } = setup();
    const first = popup();
    const second = popup();
    created(first, { frameName: NAME });
    created(second, { frameName: 'lumacast-output:5:stage' });
    const focus = first.on.mock.calls.find(([name]) => name === 'focus')![1] as () => void;
    focus();
    moveTo(projector.bounds);
    beforeInput({ preventDefault: vi.fn() }, { type: 'keyDown', key: 'Escape' });
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it('leaves Escape to the workbench when it is only partly covered or the output is hidden', () => {
    const { created, beforeInput, moveTo } = setup();
    const output = popup();
    created(output, { frameName: NAME });
    const event = { preventDefault: vi.fn() };
    const escape = { type: 'keyDown', key: 'Escape' };

    // Most of the workbench is on the projector, but its left edge remains visible.
    moveTo({ x: 1400, y: 50, width: 1800, height: 800 });
    beforeInput(event, escape);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(output.destroy).not.toHaveBeenCalled();

    const hidden = popup(projector.bounds, false);
    created(hidden, { frameName: 'lumacast-output:5:stage' });
    moveTo({ x: 1600, y: 50, width: 800, height: 600 });
    beforeInput(event, escape);
    expect(hidden.destroy).not.toHaveBeenCalled();
    expect(output.destroy).toHaveBeenCalledOnce();
  });

  it('does not intercept Escape when the only covering output is hidden or too small', () => {
    const { created, beforeInput, moveTo } = setup();
    const hidden = popup(projector.bounds, false);
    const small = popup({ x: 1600, y: 50, width: 799, height: 600 });
    created(hidden, { frameName: NAME });
    created(small, { frameName: 'lumacast-output:5:stage' });
    moveTo({ x: 1600, y: 50, width: 800, height: 600 });
    const event = { preventDefault: vi.fn() };
    beforeInput(event, { type: 'keyDown', key: 'Escape' });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(hidden.destroy).not.toHaveBeenCalled();
    expect(small.destroy).not.toHaveBeenCalled();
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
