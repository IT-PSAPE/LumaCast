import { describe, expect, it, vi } from 'vitest';
import { WindowController, type ManagedWindow } from '../../../../apps/chord/main/window-controller';

type Listener = (...args: any[]) => void;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

class FakeWindow implements ManagedWindow {
  listeners = new Map<string, Listener[]>();
  contents = new Map<string, Listener[]>();
  destroyed = false;
  show = vi.fn();
  focus = vi.fn();
  webContents = { on: (event: string, listener: Listener) => { this.contents.set(event, [...(this.contents.get(event) ?? []), listener]); } } as ManagedWindow['webContents'];
  on = ((event: string, listener: Listener) => { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }) as ManagedWindow['on'];
  isDestroyed() { return this.destroyed; }
  /** Like Electron: a `close` listener may veto; otherwise the window closes. */
  close = vi.fn(() => {
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    for (const listener of this.listeners.get('close') ?? []) listener(event);
    if (!event.prevented) { this.destroyed = true; for (const listener of this.listeners.get('closed') ?? []) listener(); }
  });
  emitContents(event: string, ...args: unknown[]) { for (const listener of this.contents.get(event) ?? []) listener(...args); }
}

function setup() {
  const windows: FakeWindow[] = [];
  const sinks: { retire: ReturnType<typeof vi.fn> }[] = [];
  const deps = {
    createWindow: vi.fn(() => { const w = new FakeWindow(); windows.push(w); return w; }),
    createSinks: vi.fn(() => { const s = { open: vi.fn(), write: vi.fn(), close: vi.fn(), abort: vi.fn(), retire: vi.fn(async () => {}) }; sinks.push(s); return s; }),
    sendCloseRequest: vi.fn(),
    sendOpenRequest: vi.fn(),
    quitApp: vi.fn(),
    onError: vi.fn(),
  };
  const controller = new WindowController(deps);
  return { controller, deps, windows, sinks };
}

describe('WindowController', () => {
  it('creates one window for concurrent open calls and exposes its sinks', async () => {
    const { controller, deps, windows } = setup();
    await Promise.all([controller.open(), controller.open()]);
    expect(deps.createWindow).toHaveBeenCalledOnce();
    expect(controller.window).toBe(windows[0]);
    expect(controller.sinks).toBeDefined();
  });

  it('throws for sinks when no window exists', () => {
    expect(() => setup().controller.sinks).toThrow('No active renderer');
  });

  it('queues an open intent until the renderer is ready, then delivers and focuses', async () => {
    const { controller, deps, windows } = setup();
    controller.markInitialized();
    await controller.open();
    controller.openDocumentPath('/p/a.lumachord');
    expect(deps.sendOpenRequest).not.toHaveBeenCalled();
    await controller.documentNavigationReady();
    expect(deps.sendOpenRequest).toHaveBeenCalledWith(windows[0], '/p/a.lumachord');
    expect(windows[0]!.show).toHaveBeenCalled();
  });

  describe('close with unsaved changes', () => {
    it('asks the renderer instead of closing, and a veto keeps the window open', async () => {
      const { controller, deps, windows } = setup();
      await controller.open();
      await controller.documentNavigationReady();
      windows[0]!.close();
      expect(deps.sendCloseRequest).toHaveBeenCalledWith(windows[0]);
      expect(windows[0]!.destroyed).toBe(false);
      await controller.requestWindowClose(false);
      expect(windows[0]!.destroyed).toBe(false);
      expect(controller.window).toBe(windows[0]);
    });

    it('closes after the renderer approves and drains the sinks', async () => {
      const { controller, windows, sinks } = setup();
      await controller.open();
      await controller.documentNavigationReady();
      windows[0]!.close();
      const closed = controller.requestWindowClose(true);
      await flush();
      expect(sinks[0]!.retire).toHaveBeenCalled();
      expect(windows[0]!.destroyed).toBe(true);
      expect(await closed).toBe(true);
      expect(controller.window).toBeNull();
    });
  });

  describe('quit', () => {
    it('routes quit through the window close handshake and quits after approval', async () => {
      const { controller, deps, windows } = setup();
      await controller.open();
      await controller.documentNavigationReady();
      controller.beginQuit();
      expect(deps.sendCloseRequest).toHaveBeenCalled();
      expect(deps.quitApp).not.toHaveBeenCalled();
      void controller.requestWindowClose(true);
      await flush();
      expect(windows[0]!.destroyed).toBe(true);
      expect(deps.quitApp).toHaveBeenCalledOnce();
      expect(controller.quitAllowed).toBe(true);
    });

    it('a vetoed quit leaves the app running and a later close does not quit', async () => {
      const { controller, deps, windows } = setup();
      await controller.open();
      await controller.documentNavigationReady();
      controller.beginQuit();
      await controller.requestWindowClose(false);
      expect(deps.quitApp).not.toHaveBeenCalled();
      windows[0]!.close();
      void controller.requestWindowClose(true);
      await flush();
      expect(windows[0]!.destroyed).toBe(true);
      expect(deps.quitApp).not.toHaveBeenCalled();
    });

    it('quits once drained when no window exists', async () => {
      const { controller, deps } = setup();
      controller.beginQuit();
      await flush();
      expect(deps.quitApp).toHaveBeenCalledOnce();
    });

    it('does not create a window while quitting', async () => {
      const { controller, deps } = setup();
      controller.beginQuit();
      await controller.open();
      expect(deps.createWindow).not.toHaveBeenCalled();
    });
  });

  describe('reopen', () => {
    it('recreates the window after close with a fresh sink registry, after the predecessor drained', async () => {
      const { controller, deps, windows, sinks } = setup();
      controller.markInitialized();
      await controller.open();
      await controller.documentNavigationReady();
      windows[0]!.close();
      void controller.requestWindowClose(true);
      await flush();
      expect(controller.window).toBeNull();
      controller.openDocumentPath('/p/b.lumachord');
      await flush();
      expect(deps.createWindow).toHaveBeenCalledTimes(2);
      expect(controller.window).toBe(windows[1]);
      expect(sinks[0]!.retire).toHaveBeenCalled();
      expect(controller.sinks).toBe(sinks[sinks.length - 1]);
      await controller.documentNavigationReady();
      expect(deps.sendOpenRequest).toHaveBeenCalledWith(windows[1], '/p/b.lumachord');
    });

    it('does not recreate for an open intent before initialisation', async () => {
      const { controller, deps } = setup();
      controller.openDocumentPath('/p/a.lumachord');
      await flush();
      expect(deps.createWindow).not.toHaveBeenCalled();
    });
  });

  it('a reload retires the old renderer and withholds open intents until it is ready again', async () => {
    const { controller, deps, windows, sinks } = setup();
    await controller.open();
    await controller.documentNavigationReady();
    windows[0]!.emitContents('did-start-navigation', {}, 'x', false, true);
    await flush();
    expect(sinks[0]!.retire).toHaveBeenCalled();
    controller.openDocumentPath('/p/c.lumachord');
    expect(deps.sendOpenRequest).not.toHaveBeenCalled();
    await controller.documentNavigationReady();
    expect(deps.sendOpenRequest).toHaveBeenCalledWith(windows[0], '/p/c.lumachord');
  });

  it('reports renderer cleanup failures', async () => {
    const { controller, deps, windows, sinks } = setup();
    await controller.open();
    sinks[0]!.retire.mockRejectedValueOnce(new Error('boom'));
    windows[0]!.emitContents('render-process-gone');
    await flush();
    expect(deps.onError).toHaveBeenCalledWith('renderer cleanup failed', expect.any(Error));
  });
});
