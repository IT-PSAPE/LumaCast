// The one and only surface the renderer can reach. It is a fixed set of
// channels over `ipcRenderer.invoke`; the renderer never sees a module
// namespace or an `ipcRenderer` handle, and main independently validates that
// every invocation comes from this window's main frame (see main/ipc.ts).
//
// `window.lumacloud` is the global CloudDesktopAPI declares (apps/cloud/shared
// /desktop-api.ts); only the implementation behind it lives here.
import { contextBridge, ipcRenderer } from 'electron';
import type { CloudDesktopAPI } from '../shared/desktop-api';
import { plainInvokeError } from './invoke-error';
import { IPC_CHANNELS, MENU_COMMAND_CHANNEL, OPERATION_CHANGE_CHANNEL, OVERVIEW_CHANGE_CHANNEL, type IpcChannel } from './ipc-channels';

// Any result: each method's type comes from CloudDesktopAPI below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function invoke(channel: IpcChannel, ...args: unknown[]): Promise<any> {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw plainInvokeError(error);
  }
}

const api: CloudDesktopAPI = {
  overview: () => invoke(IPC_CHANNELS.overview),
  refresh: () => invoke(IPC_CHANNELS.refresh),
  releases: (app) => invoke(IPC_CHANNELS.releases, app),

  grant: (app) => invoke(IPC_CHANNELS.grant, app),
  revoke: (app) => invoke(IPC_CHANNELS.revoke, app),
  updateSettings: (patch) => invoke(IPC_CHANNELS.updateSettings, patch),

  install: (app, version) => invoke(IPC_CHANNELS.install, app, version),
  uninstall: (app, options) => invoke(IPC_CHANNELS.uninstall, app, options),
  cancel: (operationId) => invoke(IPC_CHANNELS.cancel, operationId),
  operations: () => invoke(IPC_CHANNELS.operations),

  open: (app) => invoke(IPC_CHANNELS.open, app),
  reveal: (app) => invoke(IPC_CHANNELS.reveal, app),
  openReleaseNotes: (app, version) => invoke(IPC_CHANNELS.openReleaseNotes, app, version),

  openLogs: () => invoke(IPC_CHANNELS.openLogs),

  checkForSelfUpdate: () => invoke(IPC_CHANNELS.checkForSelfUpdate),
  downloadSelfUpdate: () => invoke(IPC_CHANNELS.downloadSelfUpdate),
  installSelfUpdate: () => invoke(IPC_CHANNELS.installSelfUpdate),

  systemFigures: () => invoke(IPC_CHANNELS.systemFigures),
  showApplicationMenu: (x, y) => invoke(IPC_CHANNELS.showApplicationMenu, x, y),

  onOverview: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, overview: Parameters<typeof callback>[0]) =>
      callback(overview);
    ipcRenderer.on(OVERVIEW_CHANGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(OVERVIEW_CHANGE_CHANNEL, handler);
  },
  onOperation: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, operation: Parameters<typeof callback>[0]) =>
      callback(operation);
    ipcRenderer.on(OPERATION_CHANGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(OPERATION_CHANGE_CHANNEL, handler);
  },
  onMenuCommand: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof callback>[0]) =>
      callback(command);
    ipcRenderer.on(MENU_COMMAND_CHANNEL, handler);
    return () => ipcRenderer.removeListener(MENU_COMMAND_CHANNEL, handler);
  },
};

contextBridge.exposeInMainWorld('lumacloud', api);
