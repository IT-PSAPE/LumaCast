import { ApplicationAudioRelay } from './application-audio-relay';
import type { NdiSendSettings, NdiSource } from './ndi';
import type { StreamAPI } from './desktop-api';
import { IPC_CHANNELS } from './ipc-channels';
import { toStreamPlatform } from './platform-capabilities';
import type { StreamIpcEvent, StreamIpcRenderer } from './ipc-port';

export interface StreamApiPort {
  ipcRenderer: StreamIpcRenderer;
  /** Resolves a dropped `File` to its path (Electron: `webUtils.getPathForFile`). */
  getPathForFile(file: File): string;
  /** `process.platform` of the preload. */
  platform: string;
  /** Posts to the renderer's window; defaults to `window.postMessage`. */
  postWindowMessage?(message: unknown, targetOrigin: string, transfer: MessagePort[]): void;
}

/**
 * Builds the `window.streamApi` object. The preload (or any host with the same channels) calls this with its
 * own `ipcRenderer`, exposes the result through `contextBridge`, and nothing else is needed: the Zoom media
 * port forwarding is registered here too.
 */
export function createStreamApi({ ipcRenderer, getPathForFile, platform, postWindowMessage }: StreamApiPort): StreamAPI {
  const applicationAudioRelay = new ApplicationAudioRelay(ipcRenderer);
  const post = postWindowMessage ?? ((message, targetOrigin, transfer) => window.postMessage(message, targetOrigin, transfer));

  const api: StreamAPI = {
    platform: toStreamPlatform(platform),
    readClipboardText: () => ipcRenderer.invoke(IPC_CHANNELS.readClipboardText),
    quit: () => ipcRenderer.invoke(IPC_CHANNELS.quit),
    loadProject: () => ipcRenderer.invoke(IPC_CHANNELS.loadProject),
    saveProject: (collectionId, profileId, project) => ipcRenderer.invoke(IPC_CHANNELS.saveProject, collectionId, profileId, project),
    onProjectFlush(listener) {
      const handler = (_event: StreamIpcEvent, requestId: number, closing = true) => {
        void Promise.resolve().then(() => listener(closing)).then(
          () => { if (closing) ipcRenderer.send(IPC_CHANNELS.projectFlushed, requestId, true); },
          (error: unknown) => {
            if (closing) ipcRenderer.send(IPC_CHANNELS.projectFlushed, requestId, false, error instanceof Error ? error.message : undefined);
          },
        );
      };
      ipcRenderer.on(IPC_CHANNELS.flushProject, handler);
      // Main waits for an answer only while something here can give one.
      ipcRenderer.send(IPC_CHANNELS.projectFlushListening, true);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.flushProject, handler);
        ipcRenderer.send(IPC_CHANNELS.projectFlushListening, false);
      };
    },
    loadAudioSettings: () => ipcRenderer.invoke(IPC_CHANNELS.loadAudioSettings),
    saveAudioSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.saveAudioSettings, settings),
    loadRecordingPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.loadRecordingPreferences),
    saveRecordingFilenameFormat: (filenameFormat) => ipcRenderer.invoke(IPC_CHANNELS.saveRecordingFilenameFormat, filenameFormat),
    chooseRecordingDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.chooseRecordingDirectory),
    useDefaultRecordingDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.useDefaultRecordingDirectory),
    showRecordingsFolder: () => ipcRenderer.invoke(IPC_CHANNELS.showRecordingsFolder),
    listRecoveryFiles: () => ipcRenderer.invoke(IPC_CHANNELS.listRecoveryFiles),
    recoverRecordingFile: (name) => ipcRenderer.invoke(IPC_CHANNELS.recoverRecordingFile, name),
    discardRecoveryFile: (name) => ipcRenderer.invoke(IPC_CHANNELS.discardRecoveryFile, name),
    createCollection: (name, duplicateCurrent) => ipcRenderer.invoke(IPC_CHANNELS.createCollection, name, duplicateCurrent),
    activateCollection: (id) => ipcRenderer.invoke(IPC_CHANNELS.activateCollection, id),
    renameCollection: (id, name) => ipcRenderer.invoke(IPC_CHANNELS.renameCollection, id, name),
    deleteCollection: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteCollection, id),
    importCollection: () => ipcRenderer.invoke(IPC_CHANNELS.importCollection),
    exportCollection: (id) => ipcRenderer.invoke(IPC_CHANNELS.exportCollection, id),
    createProfile: (name, duplicateCurrent) => ipcRenderer.invoke(IPC_CHANNELS.createProfile, name, duplicateCurrent),
    activateProfile: (id) => ipcRenderer.invoke(IPC_CHANNELS.activateProfile, id),
    renameProfile: (id, name) => ipcRenderer.invoke(IPC_CHANNELS.renameProfile, id, name),
    deleteProfile: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteProfile, id),
    importProfile: () => ipcRenderer.invoke(IPC_CHANNELS.importProfile),
    exportProfile: (id) => ipcRenderer.invoke(IPC_CHANNELS.exportProfile, id),
    listDesktopSources: (kind) => ipcRenderer.invoke(IPC_CHANNELS.listDesktopSources, kind),
    resolveDesktopCapture: (kind, captureId, target, legacySourceName) => ipcRenderer.invoke(IPC_CHANNELS.resolveDesktopCapture, kind, captureId, target, legacySourceName),
    prepareDesktopCapture: (sourceId, includeSystemAudio, mode) => ipcRenderer.invoke(IPC_CHANNELS.prepareDesktopCapture, sourceId, includeSystemAudio, mode),
    listAudioApplications: () => ipcRenderer.invoke(IPC_CHANNELS.listAudioApplications),
    startApplicationAudioCapture: (sourceId, pid, applicationPath) => applicationAudioRelay.start(IPC_CHANNELS.startApplicationAudioCapture, sourceId, [pid, applicationPath]),
    startSystemAudioCapture: (sourceId) => applicationAudioRelay.start(IPC_CHANNELS.startSystemAudioCapture, sourceId, []),
    stopApplicationAudioCapture: (sourceId) => applicationAudioRelay.stop(sourceId),
    onApplicationAudioFrame: (listener) => applicationAudioRelay.subscribe(listener),
    importMedia: (kind) => ipcRenderer.invoke(IPC_CHANNELS.importMedia, kind),
    importSlideshowImages: (maxImages) => ipcRenderer.invoke(IPC_CHANNELS.importSlideshowImages, maxImages),
    importPresentation: () => ipcRenderer.invoke(IPC_CHANNELS.importPresentation),
    importDroppedFiles: (files) => ipcRenderer.invoke(IPC_CHANNELS.importDroppedFiles, files.map((file) => getPathForFile(file))),
    remuxRecording: () => ipcRenderer.invoke(IPC_CHANNELS.remuxRecording),
    openRecording: (settings) => ipcRenderer.invoke(IPC_CHANNELS.openRecording, settings),
    writeRecordingChunk: (id, track, bytes) => ipcRenderer.invoke(IPC_CHANNELS.writeRecordingChunk, id, track, bytes),
    closeRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.closeRecording, id),
    abortRecording: (id) => ipcRenderer.invoke(IPC_CHANNELS.abortRecording, id),
    startStreaming: (destination, settings, outputId) => ipcRenderer.invoke(IPC_CHANNELS.startStreaming, destination, settings, outputId),
    getYouTubeAccount: () => ipcRenderer.invoke(IPC_CHANNELS.getYouTubeAccount),
    connectYouTubeAccount: () => ipcRenderer.invoke(IPC_CHANNELS.connectYouTubeAccount),
    disconnectYouTubeAccount: () => ipcRenderer.invoke(IPC_CHANNELS.disconnectYouTubeAccount),
    listYouTubeBroadcasts: () => ipcRenderer.invoke(IPC_CHANNELS.listYouTubeBroadcasts),
    getYouTubeLiveDetails: (broadcastId) => ipcRenderer.invoke(IPC_CHANNELS.getYouTubeLiveDetails, broadcastId),
    createYouTubeBroadcast: (draft) => ipcRenderer.invoke(IPC_CHANNELS.createYouTubeBroadcast, draft),
    startYouTubeStreaming: (broadcastId, settings) => ipcRenderer.invoke(IPC_CHANNELS.startYouTubeStreaming, broadcastId, settings),
    getZoomAccount: () => ipcRenderer.invoke(IPC_CHANNELS.getZoomAccount),
    connectZoomAccount: () => ipcRenderer.invoke(IPC_CHANNELS.connectZoomAccount),
    disconnectZoomAccount: () => ipcRenderer.invoke(IPC_CHANNELS.disconnectZoomAccount),
    listZoomMeetings: () => ipcRenderer.invoke(IPC_CHANNELS.listZoomMeetings),
    createZoomMeeting: (draft) => ipcRenderer.invoke(IPC_CHANNELS.createZoomMeeting, draft),
    startZoomStreaming: (meetingId, settings) => ipcRenderer.invoke(IPC_CHANNELS.startZoomStreaming, meetingId, settings),
    stopZoomStreaming: (id) => ipcRenderer.invoke(IPC_CHANNELS.stopZoomStreaming, id),
    writeStreamingChunk: (id, bytes, captureGeneration) => ipcRenderer.invoke(IPC_CHANNELS.writeStreamingChunk, id, bytes, captureGeneration),
    cancelStreamStart: (provider) => ipcRenderer.invoke(IPC_CHANNELS.cancelStreamStart, provider),
    stopStreaming: (id) => ipcRenderer.invoke(IPC_CHANNELS.stopStreaming, id),
    setGlobalHotkeys: (hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys) => ipcRenderer.invoke(IPC_CHANNELS.setGlobalHotkeys, hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys),
    onGlobalHotkey(listener) {
      const handler = (_event: StreamIpcEvent, action: Parameters<typeof listener>[0]) => listener(action);
      ipcRenderer.on(IPC_CHANNELS.globalHotkey, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.globalHotkey, handler);
    },
    onStreamStatus(listener) {
      const handler = (_event: StreamIpcEvent, status: Parameters<typeof listener>[0]) => listener(status);
      ipcRenderer.on(IPC_CHANNELS.streamStatus, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.streamStatus, handler);
    },
    createBrowserSource: (id, url, width, height) => ipcRenderer.invoke(IPC_CHANNELS.createBrowserSource, id, url, width, height),
    sendBrowserSourceInput: (id, input) => ipcRenderer.invoke(IPC_CHANNELS.sendBrowserSourceInput, id, input),
    setBrowserSourceActivity: (id, activity) => ipcRenderer.invoke(IPC_CHANNELS.setBrowserSourceActivity, id, activity),
    resetBrowserSource: (id) => ipcRenderer.invoke(IPC_CHANNELS.resetBrowserSource, id),
    getBrowserSourceAudioCaptureId: (id) => ipcRenderer.invoke(IPC_CHANNELS.getBrowserSourceAudioCaptureId, id),
    closeBrowserSource: (id) => ipcRenderer.invoke(IPC_CHANNELS.closeBrowserSource, id),
    onBrowserSourceFrame(listener) {
      const handler = (_event: StreamIpcEvent, id: string, frame: ArrayBuffer) => listener(id, frame);
      ipcRenderer.on(IPC_CHANNELS.browserSourceFrame, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.browserSourceFrame, handler);
    },
    loadStreamServiceSettings: () => ipcRenderer.invoke(IPC_CHANNELS.loadStreamServiceSettings),
    saveStreamServiceSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.saveStreamServiceSettings, settings),
    openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),
    getRuntimeStats: () => ipcRenderer.invoke(IPC_CHANNELS.runtimeStats),
    setApplicationMenu: (template) => ipcRenderer.invoke(IPC_CHANNELS.setApplicationMenu, template),
    onMenuAction(listener) {
      const handler = (_event: StreamIpcEvent, id: string) => listener(id);
      ipcRenderer.on(IPC_CHANNELS.menuAction, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.menuAction, handler);
    },
    ndi: {
      discover: () => ipcRenderer.invoke(IPC_CHANNELS.ndiDiscover),
      startReceive: (source: NdiSource, includeAudio?: boolean) => ipcRenderer.invoke(IPC_CHANNELS.ndiStartReceive, source, includeAudio),
      readFrame: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.ndiReadFrame, id),
      stopReceive: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.ndiStopReceive, id),
      startSend: (settings: NdiSendSettings) => ipcRenderer.invoke(IPC_CHANNELS.ndiStartSend, settings),
      sendVideo: (id, frame) => ipcRenderer.invoke(IPC_CHANNELS.ndiSendVideo, id, frame),
      sendAudio: (id, frame) => ipcRenderer.invoke(IPC_CHANNELS.ndiSendAudio, id, frame),
      stopSend: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.ndiStopSend, id),
    },
  };

  ipcRenderer.on(IPC_CHANNELS.zoomMediaPort, (event, sessionId: string) => {
    const port = event.ports[0];
    if (!port || typeof sessionId !== 'string') return;
    post({ source: 'lumastream-main', type: 'zoom-media-port', sessionId }, '*', [port]);
  });

  return api;
}
