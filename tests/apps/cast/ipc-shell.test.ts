import { electronHarness } from './fixtures/ipc-harness';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { createShellHandlers } from '../../../apps/cast/main/ipc/shell';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';

const menu = vi.hoisted(() => ({ items: vi.fn(), popup: vi.fn(), update: vi.fn() }));
const logs = vi.hoisted(() => ({ dir: vi.fn(), current: vi.fn(), list: vi.fn(), read: vi.fn() }));
const metrics = vi.hoisted(() => ({ sample: vi.fn() }));
vi.mock('../../../apps/cast/main/application-menu', () => ({
  getInlineWindowMenuItems: menu.items, popupInlineWindowMenu: menu.popup, updateApplicationMenu: menu.update,
}));
vi.mock('../../../apps/cast/main/logger', () => ({
  getLogsDir: logs.dir, getLogFilePath: logs.current, listLogSessions: logs.list, readLogSession: logs.read,
}));
vi.mock('@lumacast/engine', () => ({ sampleSystemMetrics: metrics.sample }));

const originalCpuUsage = Object.getOwnPropertyDescriptor(process, 'getCPUUsage');
beforeAll(() => {
  Object.defineProperty(process, 'getCPUUsage', { configurable: true, value: () => ({ percentCPUUsage: 1.25 }) });
});
afterAll(() => {
  if (originalCpuUsage) Object.defineProperty(process, 'getCPUUsage', originalCpuUsage);
  else Reflect.deleteProperty(process, 'getCPUUsage');
});
afterEach(() => { vi.resetAllMocks(); });

function setup() {
  const window = {};
  const getDialogWindow = vi.fn(() => window as object | null);
  const ctx = { getDialogWindow, options: {} } as unknown as IpcContext;
  return { handlers: createShellHandlers(ctx), getDialogWindow, window, event: {} as never };
}

describe('shell IPC', () => {
  it.each(['win32', 'linux'])('uses the resolved app theme for the %s caption buttons', (platform) => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      const { handlers, getDialogWindow, event } = setup();
      const overlay = vi.fn();
      getDialogWindow.mockReturnValue({ isDestroyed: () => false, setTitleBarOverlay: overlay });
      handlers.setWindowTheme(event, 'dark');
      expect(overlay).toHaveBeenLastCalledWith({ color: '#171717', symbolColor: '#CBCBCB', height: 36 });
      handlers.setWindowTheme(event, 'light');
      expect(overlay).toHaveBeenLastCalledWith({ color: '#FFFFFF', symbolColor: '#2D2D2D', height: 36 });
      expect(() => handlers.setWindowTheme(event, 'system' as never)).toThrow();
      getDialogWindow.mockReturnValue(null);
      handlers.setWindowTheme(event, 'dark');
      expect(overlay).toHaveBeenCalledTimes(2);
    } finally { Object.defineProperty(process, 'platform', descriptor); }
  });

  it('validates clipboard and native menu requests and respects a missing window', async () => {
    const { handlers, getDialogWindow, window, event } = setup();
    electronHarness.electron.clipboard.readText.mockReturnValue('copied' as never);
    expect(handlers.readClipboardText(event)).toBe('copied');
    await handlers.writeClipboardText(event, 'paste');
    expect(electronHarness.electron.clipboard.writeText).toHaveBeenCalledWith('paste');
    await expect(handlers.writeClipboardText(event, 12 as never)).rejects.toThrow();
    menu.items.mockReturnValue([{ id: 'file', label: 'File' }]);
    expect(handlers.getInlineWindowMenuItems(event)).toEqual([{ id: 'file', label: 'File' }]);
    await handlers.popupInlineWindowMenu(event, 'file', { x: 10, y: 20 });
    expect(menu.popup).toHaveBeenCalledWith('file', window, { x: 10, y: 20 });
    await expect(handlers.popupInlineWindowMenu(event, 'file', { x: Infinity, y: 0 })).rejects.toThrow();
    getDialogWindow.mockReturnValue(null);
    await handlers.popupInlineWindowMenu(event, 'file', { x: 0, y: 0 });
    expect(menu.popup).toHaveBeenCalledOnce();
    expect(() => handlers.updateAppMenuState(event, { workbenchMode: 'show' } as never)).toThrow();
    expect(menu.update).not.toHaveBeenCalled();
    const state = {
      workbenchMode: 'show', slideBrowserMode: 'list',
      hasCurrentPlaylist: true, hasCurrentItem: false, hasCurrentSlide: false, hasMultipleSlides: false, hasEditableSelection: false,
      canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, hasEditableFocus: false, canDuplicate: false, canDelete: false,
      canClearSelection: false, canTakeSlide: false, canGoToPreviousSlide: false, canGoToNextSlide: false, canExportWorkspace: true,
      canExportCurrentItem: false, canSave: false, canCreateStreamScene: false, canCreateStreamPlaylist: false,
      canSelectAll: false, hasBlockingOverlay: false, undoLabel: null, redoLabel: null,
      audienceOutputEnabled: false, hasStageOutput: true, stageOutputEnabled: false,
    };
    handlers.updateAppMenuState(event, { ...state, ignored: true } as never);
    expect(menu.update).toHaveBeenCalledWith(null, state);
  });

  it('caps log page sizes, opens an available folder and reports system figures', async () => {
    const { handlers, event } = setup();
    logs.list.mockReturnValue(['session']);
    logs.current.mockReturnValue('/logs/current.log');
    logs.read.mockReturnValue({ lines: ['line'] });
    expect(handlers.obsListLogSessions(event)).toEqual(['session']);
    expect(handlers.obsGetCurrentLogPath(event)).toBe('/logs/current.log');
    expect(handlers.obsReadLogSession(event, '/logs/current.log', 2.9, 9999)).toEqual({ lines: ['line'] });
    expect(logs.read).toHaveBeenLastCalledWith('/logs/current.log', 2, 5000);
    handlers.obsReadLogSession(event, '/logs/current.log', 0, -5);
    expect(logs.read).toHaveBeenLastCalledWith('/logs/current.log', 0, 1);
    expect(() => handlers.obsReadLogSession(event, '/logs/current.log', 0, NaN)).toThrow();
    await handlers.obsOpenLogFolder(event);
    expect(electronHarness.electron.shell.openPath).not.toHaveBeenCalled();
    logs.dir.mockReturnValue('/logs');
    await handlers.obsOpenLogFolder(event);
    expect(electronHarness.electron.shell.openPath).toHaveBeenCalledWith('/logs');
    metrics.sample.mockReturnValue({ cpu: 3 });
    expect(handlers.obsGetSystemMetrics(event)).toEqual({ cpu: 3 });
    electronHarness.electron.app.getAppMetrics.mockReturnValue([
      { type: 'Tab', cpu: { percentCPUUsage: 2.1 }, memory: { workingSetSize: 10 } },
      { type: 'GPU', cpu: { percentCPUUsage: 1 }, memory: { workingSetSize: 5 } },
      { type: 'Other', cpu: { percentCPUUsage: 30 }, memory: { workingSetSize: 1 } },
    ]);
    await expect(handlers.getSystemFigures(event)).resolves.toEqual({ cpuPercent: 34.4, memoryBytes: 16384, diskFreeBytes: null });
  });
});
