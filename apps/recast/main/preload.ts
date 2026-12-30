import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { channels, MEDIA_SCHEME, type ExportEvent, type Intake, type RecastApi } from '../shared/api';
import type { ExportReply } from './export-reply';

const exportListeners = new Set<(event: ExportEvent) => void>();
let received = 0;
let onReceived = () => {};
ipcRenderer.on(channels.exportEvent, (_event, event: ExportEvent) => {
  try { for (const listener of exportListeners) listener(event); }
  finally {
    received += 1;
    onReceived();
  }
});

const api: RecastApi = {
  platform: process.platform as RecastApi['platform'],
  openMenu: (x, y) => ipcRenderer.invoke(channels.menu, x, y),
  tools: () => ipcRenderer.invoke(channels.tools),
  checkTools: () => ipcRenderer.invoke(channels.checkTools),
  openInstallPage: (tool) => ipcRenderer.invoke(channels.installPage, tool),
  pickFiles: (kind) => ipcRenderer.invoke(channels.pick, kind),
  onReadingFiles(listener) {
    const receive = (_event: unknown, reading: Parameters<typeof listener>[0]) => listener(reading);
    ipcRenderer.on(channels.reading, receive);
    return () => ipcRenderer.removeListener(channels.reading, receive);
  },
  onDroppedFiles(listener, onFailure) {
    const drop = (event: DragEvent) => {
      if (!event.isTrusted || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      const paths = Array.from(event.dataTransfer.files, (file) => webUtils.getPathForFile(file)).filter(Boolean);
      void ipcRenderer.invoke(channels.drop, paths).then((intake: Intake) => listener(intake), onFailure);
    };
    window.addEventListener('drop', drop);
    return () => window.removeEventListener('drop', drop);
  },
  onHandedFiles(listener, onFailure) {
    const take = () => void ipcRenderer.invoke(channels.takeHanded).then((intake: Intake | null) => { if (intake) listener(intake); }, onFailure);
    ipcRenderer.on(channels.handed, take);
    take();
    return () => ipcRenderer.removeListener(channels.handed, take);
  },
  removeFiles: (ids) => ipcRenderer.invoke(channels.remove, ids),
  recheckFiles: () => ipcRenderer.invoke(channels.recheck),
  findFile: (id) => ipcRenderer.invoke(channels.find, id),
  thumbnail: (id) => ipcRenderer.invoke(channels.thumbnail, id),
  picture: (id, edge, at) => ipcRenderer.invoke(channels.picture, id, edge, at),
  mediaUrl: (id) => `${MEDIA_SCHEME}://preview/${encodeURIComponent(id)}`,
  strip: (id, start, end, count) => ipcRenderer.invoke(channels.strip, id, start, end, count),
  wave: (id, start, end, points) => ipcRenderer.invoke(channels.wave, id, start, end, points),
  page: (id, page, edge) => ipcRenderer.invoke(channels.page, id, page, edge),
  table: (id) => ipcRenderer.invoke(channels.table, id),
  curve: (id, edit, choices) => ipcRenderer.invoke(channels.curve, id, edit, choices),
  measure: (id, edit, choices) => ipcRenderer.invoke(channels.measure, id, edit, choices),
  chooseFolder: () => ipcRenderer.invoke(channels.folder),
  async exportFiles(request) {
    const before = received;
    const { summary, events }: ExportReply = await ipcRenderer.invoke(channels.export, request);
    while (received - before < events) await new Promise<void>((resolve) => { onReceived = resolve; });
    return summary;
  },
  onExportEvent(listener) {
    exportListeners.add(listener);
    return () => { exportListeners.delete(listener); };
  },
  stopExport: () => ipcRenderer.invoke(channels.stop),
  showSaved: () => ipcRenderer.invoke(channels.showSaved),
};

contextBridge.exposeInMainWorld('recast', api);
