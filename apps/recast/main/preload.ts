import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { channels, EXPORT_CANCELLED_MESSAGE, type ExportedFile, type Intake, type RecastApi } from '../shared/api';

const api: RecastApi = {
  configuration: () => ipcRenderer.invoke(channels.configuration),
  pickFiles: (category) => ipcRenderer.invoke(channels.pick, category),
  onDroppedFiles(listener) {
    const drop = (event: DragEvent) => {
      if (!event.isTrusted || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      const paths = Array.from(event.dataTransfer.files, (file) => webUtils.getPathForFile(file)).filter(Boolean);
      void ipcRenderer.invoke(channels.drop, paths).then(
        (result: Intake) => listener(result),
        () => listener({ files: [], errors: ['The dropped files could not be added.'] }),
      );
    };
    window.addEventListener('drop', drop);
    return () => window.removeEventListener('drop', drop);
  },
  removeFiles: (ids) => ipcRenderer.invoke(channels.remove, ids),
  chooseFolder: () => ipcRenderer.invoke(channels.folder),
  preview: (id, page) => ipcRenderer.invoke(channels.preview, id, page),
  async exportFiles(request) {
    const result: ExportedFile[] | null = await ipcRenderer.invoke(channels.export, request);
    if (result === null) throw new Error(EXPORT_CANCELLED_MESSAGE);
    return result;
  },
  cancelExport: () => ipcRenderer.invoke(channels.cancelExport),
  reveal: (id) => ipcRenderer.invoke(channels.reveal, id),
  openOutputFolder: () => ipcRenderer.invoke(channels.openFolder),
};

contextBridge.exposeInMainWorld('recast', api);
