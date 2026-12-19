import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  displays: [] as { id: number; label: string; size: { width: number; height: number }; scaleFactor: number;
    bounds: { x: number; y: number; width: number; height: number } }[],
  on: vi.fn(), off: vi.fn(), removeHandler: vi.fn(), safeHandle: vi.fn(), matching: vi.fn(),
}));
vi.mock('electron', () => ({
  screen: { getAllDisplays: () => fake.displays, getDisplayMatching: fake.matching, on: fake.on, off: fake.off },
  ipcMain: { removeHandler: fake.removeHandler },
}));
vi.mock('../../../apps/cast/main/ipc/rpc', () => ({ safeHandle: fake.safeHandle }));
vi.mock('@lumacast/desktop', async () => import('../../../packages/desktop/src/navigation-policy'));

import { createOutputDisplays } from '../../../apps/cast/main/output-displays';
import { OUTPUT_DISPLAY_CHANNELS } from '../../../apps/cast/main/bridge-channels';

type Bounds = { x: number; y: number; width: number; height: number };
class WindowFake extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  destroyed = false;
  visible = true;
  constructor(public bounds: Bounds) { super(); }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  getBounds() { return this.bounds; }
  setBounds = vi.fn((bounds: Bounds) => { this.bounds = bounds; });
  setAlwaysOnTop = vi.fn();
  showInactive = vi.fn();
  destroy = vi.fn(() => { this.destroyed = true; this.emit('closed'); });
}

beforeEach(() => {
  vi.resetAllMocks();
  fake.displays = [
    { id: 1, label: 'Laptop', size: { width: 100, height: 80 }, scaleFactor: 2, bounds: { x: 0, y: 0, width: 100, height: 80 } },
    { id: 2, label: '', size: { width: 120, height: 90 }, scaleFactor: 1.5, bounds: { x: 100, y: 0, width: 120, height: 90 } },
  ];
  fake.matching.mockReturnValue(fake.displays[0]);
});

describe('output displays', () => {
  it('lists physical sizes and follows display changes until stopped', () => {
    const main = new WindowFake({ x: 0, y: 0, width: 50, height: 50 });
    let current: WindowFake | null = main;
    const outputs = createOutputDisplays(() => current as never);
    outputs.start();
    expect(fake.safeHandle).toHaveBeenCalledWith(OUTPUT_DISPLAY_CHANNELS.list, expect.any(Function));
    const list = fake.safeHandle.mock.calls[0][1] as () => unknown;
    expect(list()).toEqual([
      { id: '1', name: 'Laptop', width: 200, height: 160, hostsWorkbench: true },
      { id: '2', name: 'Display 2', width: 180, height: 135, hostsWorkbench: false },
    ]);
    outputs.attachWindow(main as never);
    const popup = new WindowFake(fake.displays[1].bounds);
    main.webContents.emit('did-create-window', popup, { frameName: 'lumacast-output:2:stage' });
    expect(popup.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    expect(popup.showInactive).toHaveBeenCalled();
    const handler = (name: string) => fake.on.mock.calls.find(([event]) => event === name)![1] as (event: unknown, display: unknown) => void;
    const changed = { ...fake.displays[1], bounds: { x: 120, y: 0, width: 120, height: 90 } };
    handler('display-metrics-changed')({}, changed);
    expect(popup.setBounds).toHaveBeenLastCalledWith(changed.bounds);
    expect(main.webContents.send).toHaveBeenCalledWith(OUTPUT_DISPLAY_CHANNELS.changed, expect.any(Array));
    handler('display-removed')({}, changed);
    expect(popup.destroy).toHaveBeenCalledOnce();
    current = null;
    expect(list()).toEqual(expect.arrayContaining([expect.objectContaining({ hostsWorkbench: false })]));
    main.webContents.send.mockClear();
    handler('display-added')({}, changed);
    expect(main.webContents.send).not.toHaveBeenCalled();
    outputs.stop();
    expect(fake.removeHandler).toHaveBeenCalledWith(OUTPUT_DISPLAY_CHANNELS.list);
    expect(fake.off).toHaveBeenCalledTimes(3);
  });

  it('only opens blank windows on existing displays and rejects stale requests', () => {
    const main = new WindowFake(fake.displays[0].bounds);
    const outputs = createOutputDisplays(() => main as never);
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: 'unrelated' })).toBeNull();
    expect(outputs.windowOpenPolicy({ url: 'https://example.test/', frameName: 'lumacast-output:2:stage' }))
      .toEqual({ action: 'deny' });
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: 'lumacast-output:3:stage' }))
      .toEqual({ action: 'deny' });
    expect(outputs.windowOpenPolicy({ url: 'about:blank', frameName: 'lumacast-output:2:stage' }))
      .toMatchObject({ action: 'allow', overrideBrowserWindowOptions: {
        ...fake.displays[1].bounds, show: false, frame: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      } });
    outputs.attachWindow(main as never);
    const stale = new WindowFake(fake.displays[0].bounds);
    main.webContents.emit('did-create-window', stale, { frameName: 'lumacast-output:3:stage' });
    expect(stale.destroy).toHaveBeenCalledOnce();
    const unrelated = new WindowFake(fake.displays[0].bounds);
    main.webContents.emit('did-create-window', unrelated, { frameName: 'other' });
    expect(unrelated.showInactive).not.toHaveBeenCalled();
  });

  it('routes Escape only to the top visible output fully covering the workbench', () => {
    const main = new WindowFake({ x: 10, y: 10, width: 50, height: 50 });
    const outputs = createOutputDisplays(() => main as never);
    outputs.attachWindow(main as never);
    const first = new WindowFake(fake.displays[0].bounds);
    const second = new WindowFake(fake.displays[0].bounds);
    main.webContents.emit('did-create-window', first, { frameName: 'lumacast-output:1:first' });
    main.webContents.emit('did-create-window', second, { frameName: 'lumacast-output:1:second' });
    first.emit('focus');
    const preventDefault = vi.fn();
    const key = (input: Record<string, unknown>) => main.webContents.emit('before-input-event', { preventDefault }, input);
    key({ key: 'Escape', type: 'keyDown', control: true });
    key({ key: 'Escape', type: 'keyDown', isComposing: true });
    key({ key: 'Escape', type: 'keyDown', shift: true });
    key({ key: 'Enter', type: 'keyDown' });
    expect(preventDefault).not.toHaveBeenCalled();
    key({ key: 'Escape', type: 'keyDown' });
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(second.destroy).not.toHaveBeenCalled();
    first.emit('focus'); // A focus event queued before closure must not restore the output.
    key({ key: 'Escape', type: 'keyDown', isAutoRepeat: true });
    key({ key: 'Escape', type: 'keyUp' });
    expect(preventDefault).toHaveBeenCalledTimes(3);
    key({ key: 'Escape', type: 'keyDown', isAutoRepeat: true });
    expect(second.destroy).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(4);
    second.visible = false;
    key({ key: 'Escape', type: 'keyDown' });
    expect(second.destroy).not.toHaveBeenCalled();
    second.visible = true;
    second.bounds = { x: 0, y: 0, width: 20, height: 20 };
    key({ key: 'Escape', type: 'keyDown' });
    expect(second.destroy).not.toHaveBeenCalled();
    main.emit('blur');
    second.bounds = fake.displays[0].bounds;
    key({ key: 'Escape', type: 'keyDown' });
    expect(second.destroy).toHaveBeenCalledOnce();
  });

  it('announces moves and ignores events after the workbench is destroyed', () => {
    const main = new WindowFake(fake.displays[0].bounds);
    const outputs = createOutputDisplays(() => main as never);
    outputs.attachWindow(main as never);
    main.emit('moved');
    expect(main.webContents.send).toHaveBeenCalledWith(OUTPUT_DISPLAY_CHANNELS.changed, expect.any(Array));
    main.destroyed = true;
    main.webContents.send.mockClear();
    main.emit('moved');
    const preventDefault = vi.fn();
    main.webContents.emit('before-input-event', { preventDefault }, { key: 'Escape', type: 'keyDown' });
    expect(main.webContents.send).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
