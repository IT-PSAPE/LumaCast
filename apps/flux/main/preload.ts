import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { AppCommand } from '../shared/app-command';
import type { DesktopAPI } from '../shared/desktop-api';
import { CATALOG_CHANGE_CHANNEL, IPC_CHANNELS, MENU_COMMAND_CHANNEL } from './ipc-channels';

// The one and only surface the renderer can reach. It is a fixed set of
// channels over `ipcRenderer.invoke`; the renderer never sees a module
// namespace, a file path, or an `ipcRenderer` handle, and main independently
// validates that every invocation comes from this window's main frame.
//
// `window.lumaflux` keeps the name the Lumaflux UI already uses; only the
// implementation behind it is new.
const api: DesktopAPI = {
  platform: process.platform,
  command: (...request) => ipcRenderer.invoke(IPC_CHANNELS.command, request[0], request[1]),
  chooseImport: (folder) => ipcRenderer.invoke(IPC_CHANNELS.chooseImport, folder),
  chooseDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory),
  chooseRelink: () => ipcRenderer.invoke(IPC_CHANNELS.chooseRelink),
  preview: (id, recipe, maxDimension, purpose) =>
    ipcRenderer.invoke(IPC_CHANNELS.preview, id, recipe, maxDimension, purpose),
  // A scheme URL rather than a blob or data URL: the bytes are produced in the
  // main process, so the renderer never needs file-system access to show a
  // thumbnail, and the `revision` query defeats any stale cache entry.
  assetUrl: (id, revision) => `lumaflux://asset/${encodeURIComponent(id)}?revision=${revision}`,
  // The one case where the renderer hands the main process a real filesystem
  // path. `webUtils` is the supported way to resolve a dropped File; without it
  // `File.path` is gone in modern Electron and drag-and-drop import breaks.
  pathsForFiles: (files) =>
    files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  onChange: (callback) => {
    const handler = () => callback();
    ipcRenderer.on(CATALOG_CHANGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(CATALOG_CHANGE_CHANNEL, handler);
  },
  onMenuCommand: (callback) => {
    const handler = (_event: IpcRendererEvent, command: AppCommand) => callback(command);
    ipcRenderer.on(MENU_COMMAND_CHANNEL, handler);
    return () => ipcRenderer.removeListener(MENU_COMMAND_CHANNEL, handler);
  },
  showApplicationMenu: (x, y) => ipcRenderer.invoke(IPC_CHANNELS.showApplicationMenu, x, y),
  settings: () => ipcRenderer.invoke(IPC_CHANNELS.agentSettings),
  updateSettings: (enabled, roots) => ipcRenderer.invoke(IPC_CHANNELS.updateAgentSettings, enabled, roots),
  takeRecoveryNotice: () => ipcRenderer.invoke(IPC_CHANNELS.recoveryNotice),
};

contextBridge.exposeInMainWorld('lumaflux', api);
