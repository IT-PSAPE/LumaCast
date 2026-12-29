import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { AGENT_CHANNELS, AGENT_EVENTS, type AgentApi } from '@lumacast/agent-model';
import type { AppCommand } from '../shared/app-command';
import type { DesktopAPI } from '../shared/desktop-api';
import type { AssistantBridge } from '../shared/assistant-bridge';
import { ASSISTANT_CHANNELS, CATALOG_CHANGE_CHANNEL, ENGINE_PORT_CHANNEL, IPC_CHANNELS, MENU_COMMAND_CHANNEL } from './ipc-channels';
import { installDesktopAPI } from './render-client';

const on = <Args extends unknown[]>(channel: string) => (callback: (...args: Args) => void) => {
  const handler = (_event: IpcRendererEvent, ...args: unknown[]) => callback(...(args as Args));
  ipcRenderer.on(channel, handler);
  return () => void ipcRenderer.removeListener(channel, handler);
};

const assistant: AssistantBridge = {
  ...(Object.fromEntries(Object.entries(AGENT_CHANNELS).map(([method, channel]) => [method, (input?: unknown) => ipcRenderer.invoke(channel, input)])) as unknown as AgentApi),
  platform: process.platform,
  onAgentThreadEvent: on(AGENT_EVENTS.threadEvent),
  onAgentMcpStatus: on(AGENT_EVENTS.mcpStatus),
  getPathForFile: (file) => {
    const path = webUtils.getPathForFile(file);
    if (path) ipcRenderer.send(ASSISTANT_CHANNELS.dropped, path);
    return path;
  },
  onAsk: on(ASSISTANT_CHANNELS.ask),
  onAskCancelled: on(ASSISTANT_CHANNELS.askCancelled),
  answer: (requestId, answer) => ipcRenderer.invoke(ASSISTANT_CHANNELS.answer, requestId, answer),
  setOnScreen: (onScreen) => ipcRenderer.invoke(ASSISTANT_CHANNELS.onScreen, onScreen),
};

// All the window can reach: a fixed set of channels, each checked again in
// main, and a port to the engine that knows photos by id only.
const api: Omit<DesktopAPI, 'render'> = {
  platform: process.platform,
  command: (...request) => ipcRenderer.invoke(IPC_CHANNELS.command, request[0], request[1]),
  lastThumbnailUrl: (id, revision) => `lumaflux://last/${encodeURIComponent(id)}?revision=${revision}`,
  thumbnailUrl: (id, revision, measured) => `lumaflux://thumbnail/${encodeURIComponent(id)}?revision=${revision}${measured ? '&measured' : ''}`,
  previewUrl: (id) => `lumaflux://preview/${encodeURIComponent(id)}`,
  chooseImport: (folder) => ipcRenderer.invoke(IPC_CHANNELS.chooseImport, folder),
  chooseDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory),
  revealExport: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.revealExport, jobId),
  // Dropped files are the one case where the window learns a path, to import it.
  pathsForFiles: (files) => files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  onChange: on(CATALOG_CHANGE_CHANNEL),
  onMenuCommand: on<[AppCommand]>(MENU_COMMAND_CHANNEL),
  showApplicationMenu: (x, y) => ipcRenderer.invoke(IPC_CHANNELS.showApplicationMenu, x, y),
  assistant,
  takeRecoveryNotice: () => ipcRenderer.invoke(IPC_CHANNELS.recoveryNotice),
  revealDamagedLibrary: () => ipcRenderer.invoke(IPC_CHANNELS.revealDamagedLibrary),
};

contextBridge.executeInMainWorld({ func: installDesktopAPI, args: [api, ENGINE_PORT_CHANNEL] });
// A port crosses into the page's world only this way.
ipcRenderer.on(ENGINE_PORT_CHANNEL, (event) => window.postMessage(ENGINE_PORT_CHANNEL, '*', event.ports));
