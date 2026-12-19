import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STREAM_GLOBAL_HOTKEYS, IPC_CHANNELS } from '../../../packages/stream-model/src';
import { GlobalHotkeyManager } from '../../../packages/stream-host/src/global-hotkeys';

vi.mock('electron', () => ({ globalShortcut: { register: vi.fn(), unregister: vi.fn() } }));

function setup(platform: NodeJS.Platform = 'darwin') {
  const callbacks = new Map<string, () => void>();
  const external = vi.fn();
  callbacks.set('External+F1', external);
  const register = vi.fn((accelerator: string, callback: () => void) => {
    if (accelerator === 'Control+Alt+F13') return false;
    if (callbacks.has(accelerator)) return false;
    callbacks.set(accelerator, callback);
    return true;
  });
  const unregister = vi.fn((accelerator: string) => { callbacks.delete(accelerator); });
  const send = vi.fn();
  const manager = new GlobalHotkeyManager(() => ({ isDestroyed: () => false, send }) as never, { register, unregister }, platform);
  return { callbacks, register, unregister, send, manager, external };
}

beforeEach(() => vi.useRealTimers());

describe('GlobalHotkeyManager', () => {
  it('unregisters only owned shortcuts during capture and restores latest changes', () => {
    const { callbacks, unregister, send, manager, external } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    const stale = callbacks.get('Control+Alt+F9')!;
    manager.setCaptureActive(true);
    expect(callbacks.has('External+F1')).toBe(true);
    expect(callbacks.has('Control+Alt+F9')).toBe(false);
    stale();
    expect(send).not.toHaveBeenCalled();
    const updated = { ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+Alt+F14' };
    manager.set(updated);
    expect(callbacks.has('Control+Alt+F14')).toBe(false);
    manager.setCaptureActive(false);
    expect(callbacks.has('Control+Alt+F14')).toBe(true);
    expect(callbacks.has('Control+Alt+F9')).toBe(false);
    callbacks.get('Control+Alt+F14')!();
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS.globalHotkey, 'toggleStreaming');
    callbacks.get('External+F1')!();
    expect(external).toHaveBeenCalledOnce();
    expect(unregister).not.toHaveBeenCalledWith('External+F1');
  });

  it('rejects reserved and duplicate aliases before releasing working bindings', () => {
    const { callbacks, manager, unregister } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    expect(() => manager.set({ ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+S' })).toThrow(/reserved/);
    expect(() => manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS, { scene1: 'ctrl+alt+f9' })).toThrow(/already assigned/);
    expect(callbacks.has('Control+Alt+F9')).toBe(true);
    expect(unregister).not.toHaveBeenCalled();
  });

  it('rejects Linux virtual-console chords and accepts safe Linux defaults', () => {
    const { callbacks, manager } = setup('linux');
    expect(() => manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS)).toThrow(/Linux virtual consoles/);
    const safe = {
      toggleStreaming: 'Control+Shift+F9', toggleRecording: 'Control+Shift+F10',
      toggleReplayBuffer: 'Control+Shift+F11', saveReplay: 'Control+Shift+F12',
    };
    manager.set(safe);
    expect(callbacks.has('Control+Shift+F9')).toBe(true);
    expect(() => manager.set(safe, { scene1: 'Control+Alt+F12' })).toThrow(/Linux virtual consoles/);
    expect(callbacks.has('Control+Shift+F9')).toBe(true);
  });

  it('restores the last working set after an external registration failure', () => {
    const { callbacks, manager } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    expect(() => manager.set({ ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+Alt+F13' })).toThrow(/in use/);
    expect(callbacks.has('Control+Alt+F9')).toBe(true);
  });

  it('ends capture and restores the working set when a changed shortcut fails', () => {
    const { callbacks, manager, send } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    const stale = callbacks.get('Control+Alt+F9')!;
    manager.setCaptureActive(true);
    manager.set({ ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+Alt+F13' });
    expect(() => manager.setCaptureActive(false)).toThrow(/F13/);
    expect(callbacks.has('Control+Alt+F9')).toBe(true);
    expect(callbacks.has('Control+Alt+F13')).toBe(false);
    stale();
    expect(send).not.toHaveBeenCalled();
    expect(() => manager.setCaptureActive(false)).toThrow(/F13/);
    manager.set({ ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+Alt+F14' });
    expect(callbacks.has('Control+Alt+F14')).toBe(true);
  });

  it('keeps unrelated live shortcuts working while the operator fixes a contested binding', () => {
    const { callbacks, manager, send, unregister } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    manager.setCaptureActive(true);
    callbacks.set('Control+Alt+F9', vi.fn());
    expect(() => manager.setCaptureActive(false)).toThrow(/previous shortcuts could not all be restored/);
    callbacks.get('Control+Alt+F10')!();
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS.globalHotkey, 'toggleRecording');
    unregister.mockClear();
    expect(() => manager.setCaptureActive(false)).toThrow(/F9/);
    expect(unregister).not.toHaveBeenCalledWith('Control+Alt+F9');
    expect(callbacks.has('Control+Alt+F10')).toBe(true);
    callbacks.delete('Control+Alt+F9');
    manager.setCaptureActive(false);
    callbacks.get('Control+Alt+F9')!();
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS.globalHotkey, 'toggleStreaming');
  });

  it('ignores stale callbacks after changing bindings', () => {
    const { callbacks, manager, send } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    const stale = callbacks.get('Control+Alt+F9')!;
    manager.set({ ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleStreaming: 'Control+Alt+F14' });
    stale();
    expect(send).not.toHaveBeenCalled();
    callbacks.get('Control+Alt+F14')!();
    expect(send).toHaveBeenCalledOnce();
  });

  it('requires a quiet interval between live actions, including replay saves', () => {
    vi.useFakeTimers();
    const { callbacks, manager, send } = setup();
    manager.set(DEFAULT_STREAM_GLOBAL_HOTKEYS);
    const fire = callbacks.get('Control+Alt+F12')!;
    fire();
    fire();
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    fire();
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(701);
    fire();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
