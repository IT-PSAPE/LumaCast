import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createStreamApi } from '@lumacast/stream-model';

contextBridge.exposeInMainWorld('streamApi', createStreamApi({
  ipcRenderer,
  getPathForFile: (file) => webUtils.getPathForFile(file),
  platform: process.platform,
}));
