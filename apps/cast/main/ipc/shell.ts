/** Clipboard, native menu and log-viewer operations. */
import { getInlineWindowMenuItems, popupInlineWindowMenu, updateApplicationMenu } from '../application-menu';
import { getLogFilePath, getLogsDir, listLogSessions, readLogSession } from '../logger';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { decodeAppMenuState } from './validation';
import { type AppMenuState } from '@lumacast/commands';
import { sampleSystemMetrics } from '@lumacast/engine';
import { type InlineWindowMenuBounds, type InlineWindowMenuItem, decodeInlineWindowMenuBounds, expectRpcPrimitiveArgs } from '@lumacast/protocol';
import { applyTitleBarOverlay, createSystemFiguresReader } from '@lumacast/desktop';
import { app, clipboard, shell } from 'electron';

export function createShellHandlers(ctx: IpcContext) {
  const { getDialogWindow } = ctx;
  // Free disk space is reported for the recording folder once the stream runtime has one.
  const readSystemFigures = createSystemFiguresReader({ app, diskPath: () => ctx.options.getRecordingDirectory?.() ?? null });
  return defineHandlers({
    readClipboardText: () => clipboard.readText(),
    writeClipboardText: async (_event, text: string) => {
      expectRpcPrimitiveArgs([text], [{ name: 'text', kind: 'string' }], rpcContext('writeClipboardText'));
      await clipboard.writeText(text);
    },
    getInlineWindowMenuItems: (): InlineWindowMenuItem[] => getInlineWindowMenuItems(),
    setWindowTheme: (event, theme: 'light' | 'dark') => {
      expectRpcPrimitiveArgs([theme], [{ name: 'theme', kind: 'enum', values: ['light', 'dark'] }], rpcContext('setWindowTheme'));
      const window = getDialogWindow(event);
      if (window) applyTitleBarOverlay(window, theme);
    },
    popupInlineWindowMenu: async (event, menuId: string, bounds: InlineWindowMenuBounds) => {
      const ctx = rpcContext('popupInlineWindowMenu');
      expectRpcPrimitiveArgs([menuId], [{ name: 'menuId', kind: 'string' }], ctx);
      const validatedBounds = decodeInlineWindowMenuBounds(bounds, rpcContext('popupInlineWindowMenu', 'bounds'));
      const browserWindow = getDialogWindow(event);
      if (!browserWindow) return;
      await popupInlineWindowMenu(menuId, browserWindow, validatedBounds);
    },
    // The ~20 menu flags only drive native menu state, but they are still
    // strictly decoded so a compromised renderer cannot push arbitrary shapes.
    updateAppMenuState: (event, state: AppMenuState) => {
      const browserWindow = getDialogWindow(event);
      updateApplicationMenu(browserWindow, decodeAppMenuState(state, rpcContext('updateAppMenuState')));
    },
    obsListLogSessions: () => listLogSessions(),
    obsReadLogSession: (_event, filePath: string, offset: number, limit: number) => {
      expectRpcPrimitiveArgs(
        [filePath, offset, limit],
        [
          { name: 'filePath', kind: 'string' },
          { name: 'offset', kind: 'number' },
          { name: 'limit', kind: 'number' },
        ],
        rpcContext('obsReadLogSession'),
      );
      const cappedLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
      return readLogSession(filePath, Math.floor(offset), cappedLimit);
    },
    obsGetCurrentLogPath: () => getLogFilePath(),
    obsOpenLogFolder: async () => {
      const dir = getLogsDir();
      if (!dir) return;
      await shell.openPath(dir);
    },
    obsGetSystemMetrics: () => sampleSystemMetrics(),
    getSystemFigures: () => readSystemFigures(),
  });
}
