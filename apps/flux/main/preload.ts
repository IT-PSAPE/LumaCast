import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { AppCommand } from '../shared/app-command';
import type { DesktopAPI } from '../shared/desktop-api';
import { CATALOG_CHANGE_CHANNEL, ENGINE_PORT_CHANNEL, IPC_CHANNELS, MENU_COMMAND_CHANNEL } from './ipc-channels';
import { installDesktopAPI } from './render-client';

// All the window can reach: a fixed set of channels, each checked again in
// main, and a port to the engine that knows photos by id only.
const api: Omit<DesktopAPI, 'render' | 'preload'> = {
  platform: process.platform,
  command: (...request) => ipcRenderer.invoke(IPC_CHANNELS.command, request[0], request[1]),
  thumbnailUrl: (id, revision, measured) => `lumaflux://thumbnail/${encodeURIComponent(id)}?revision=${revision}${measured ? '&measured' : ''}`,
  chooseImport: (folder) => ipcRenderer.invoke(IPC_CHANNELS.chooseImport, folder),
  chooseDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory),
  revealExport: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.revealExport, jobId),
  // Dropped files are the one case where the window learns a path, to import it.
  pathsForFiles: (files) => files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  onChange: (callback) => {
    const handler = () => callback();
    ipcRenderer.on(CATALOG_CHANGE_CHANNEL, handler);
    return () => void ipcRenderer.removeListener(CATALOG_CHANGE_CHANNEL, handler);
  },
  onMenuCommand: (callback) => {
    const handler = (_event: IpcRendererEvent, command: AppCommand) => callback(command);
    ipcRenderer.on(MENU_COMMAND_CHANNEL, handler);
    return () => void ipcRenderer.removeListener(MENU_COMMAND_CHANNEL, handler);
  },
  showApplicationMenu: (x, y) => ipcRenderer.invoke(IPC_CHANNELS.showApplicationMenu, x, y),
  settings: () => ipcRenderer.invoke(IPC_CHANNELS.agentSettings),
  updateSettings: (enabled, roots) => ipcRenderer.invoke(IPC_CHANNELS.updateAgentSettings, enabled, roots),
  takeRecoveryNotice: () => ipcRenderer.invoke(IPC_CHANNELS.recoveryNotice),
};

contextBridge.executeInMainWorld({ func: installDesktopAPI, args: [api, ENGINE_PORT_CHANNEL] });
// A port crosses into the page's world only this way.
ipcRenderer.on(ENGINE_PORT_CHANNEL, (event) => window.postMessage(ENGINE_PORT_CHANNEL, '*', event.ports));
