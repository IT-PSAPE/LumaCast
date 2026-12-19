import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { SoundboardAPI } from '../shared/desktop-api';
import { IPC_CHANNELS } from './ipc-channels';

const api: SoundboardAPI = {
  load: () => ipcRenderer.invoke(IPC_CHANNELS.load),
  createBoard: (name) => ipcRenderer.invoke(IPC_CHANNELS.createBoard, name),
  renameBoard: (boardId, name) => ipcRenderer.invoke(IPC_CHANNELS.renameBoard, boardId, name),
  removeBoard: (boardId) => ipcRenderer.invoke(IPC_CHANNELS.removeBoard, boardId),
  removeBoards: (boardIds) => ipcRenderer.invoke(IPC_CHANNELS.removeBoards, boardIds),
  importSounds: (boardId) => ipcRenderer.invoke(IPC_CHANNELS.importSounds, boardId),
  importDroppedSounds: (boardId, files) => ipcRenderer.invoke(IPC_CHANNELS.importDroppedSounds, boardId, files.map((file) => webUtils.getPathForFile(file))),
  importBoard: () => ipcRenderer.invoke(IPC_CHANNELS.importBoard),
  exportBoard: (boardId) => ipcRenderer.invoke(IPC_CHANNELS.exportBoard, boardId),
  listRemoved: () => ipcRenderer.invoke(IPC_CHANNELS.listRemoved),
  restoreRemoved: (id) => ipcRenderer.invoke(IPC_CHANNELS.restoreRemoved, id),
  removeSound: (boardId, soundId) => ipcRenderer.invoke(IPC_CHANNELS.removeSound, boardId, soundId),
  removeSounds: (boardId, soundIds) => ipcRenderer.invoke(IPC_CHANNELS.removeSounds, boardId, soundIds),
  updateSound: (boardId, soundId, settings) => ipcRenderer.invoke(IPC_CHANNELS.updateSound, boardId, soundId, settings),
  undoRemoval: () => ipcRenderer.invoke(IPC_CHANNELS.undoRemoval),
  undoRemovals: (count) => ipcRenderer.invoke(IPC_CHANNELS.undoRemovals, count),
  recoveryState: () => ipcRenderer.invoke(IPC_CHANNELS.recoveryState),
  startFresh: () => ipcRenderer.invoke(IPC_CHANNELS.startFresh),
};

contextBridge.exposeInMainWorld('soundboard', api);
