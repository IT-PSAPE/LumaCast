import { ApplicationAudioRelay } from './application-audio-relay';
import type { NdiReceiveBandwidth, NdiSendSettings, NdiSource } from './ndi';
import type { StreamAPI } from './desktop-api';
import { IPC_CHANNELS } from './ipc-channels';
import { toStreamPlatform } from './platform-capabilities';
import type { StreamIpcEvent, StreamIpcRenderer } from './ipc-port';

/** StreamAPI methods that forward their arguments unchanged to the IPC channel of the same name. */
const INVOKE_METHODS = [
  'readClipboardText', 'writeClipboardText', 'loadProject', 'saveProject',
  'loadAudioSettings', 'saveAudioSettings', 'loadRecordingPreferences', 'saveRecordingFilenameFormat',
  'chooseRecordingDirectory', 'useDefaultRecordingDirectory', 'showRecordingsFolder', 'listRecoveryFiles',
  'recoverRecordingFile', 'discardRecoveryFile', 'createCollection', 'activateCollection',
  'renameCollection', 'deleteCollection', 'importCollection', 'exportCollection',
  'createProfile', 'activateProfile', 'renameProfile', 'deleteProfile',
  'importProfile', 'exportProfile', 'listDesktopSources', 'resolveDesktopCapture',
  'prepareDesktopCapture', 'listAudioApplications', 'importMedia', 'importSlideshowImages',
  'importPresentation', 'remuxRecording', 'openRecording', 'writeRecordingChunk',
  'closeRecording', 'showRecording', 'canOpenInRecast', 'openInRecast', 'abortRecording', 'startStreaming', 'getYouTubeAccount',
  'connectYouTubeAccount', 'disconnectYouTubeAccount', 'listYouTubeBroadcasts', 'getYouTubeLiveDetails',
  'getYouTubeStreamOptions', 'createYouTubeStream', 'applyYouTubeStreamParts', 'getYouTubeStream',
  'updateYouTubeStream', 'chooseYouTubeThumbnail', 'fetchYouTubeThumbnail', 'getLastYouTubeThumbnail',
  'startYouTubeStreaming', 'getZoomAccount', 'connectZoomAccount',
  'disconnectZoomAccount', 'listZoomMeetings', 'createZoomMeeting', 'getZoomMeeting', 'updateZoomMeeting', 'startZoomStreaming',
  'stopZoomStreaming', 'writeStreamingChunk', 'cancelStreamStart', 'restartStreaming', 'stopStreaming',
  'setGlobalHotkeys', 'createBrowserSource', 'sendBrowserSourceInput', 'setBrowserSourceActivity',
  'resetBrowserSource', 'getBrowserSourceAudioCaptureId', 'closeBrowserSource', 'controlOnlineVideo', 'loadStreamServiceSettings',
  'saveStreamServiceSettings', 'openExternal',
] as const;
type InvokeMethod = (typeof INVOKE_METHODS)[number];
/** Methods with their own wiring below. */
type CustomPromiseMethod = 'importDroppedFiles' | 'getRuntimeStats' | 'startApplicationAudioCapture' | 'startSystemAudioCapture' | 'stopApplicationAudioCapture';
type PromiseMethod = { [K in keyof StreamAPI]-?: StreamAPI[K] extends (...args: never[]) => Promise<unknown> ? K : never }[keyof StreamAPI];
/** Compile-time check: every promise-returning StreamAPI method is either forwarded or wired by hand, never silently missing. */
const invokeMethodsCoverStreamApi: Exclude<PromiseMethod, InvokeMethod | CustomPromiseMethod> extends never ? true : never = true;
void invokeMethodsCoverStreamApi;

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
 * own `ipcRenderer`, exposes the result through `contextBridge`, and nothing else is needed: the Zoom and
 * NDI media port forwarding is registered here too.
 */
export function createStreamApi({ ipcRenderer, getPathForFile, platform, postWindowMessage }: StreamApiPort): StreamAPI {
  const applicationAudioRelay = new ApplicationAudioRelay(ipcRenderer);
  const post = postWindowMessage ?? ((message, targetOrigin, transfer) => window.postMessage(message, targetOrigin, transfer));

  const forwarded = Object.fromEntries(INVOKE_METHODS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(IPC_CHANNELS[name], ...args)])) as unknown as Pick<StreamAPI, InvokeMethod>;

  const api: StreamAPI = {
    ...forwarded,
    platform: toStreamPlatform(platform),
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
    startApplicationAudioCapture: (sourceId, pid, applicationPath) => applicationAudioRelay.start(IPC_CHANNELS.startApplicationAudioCapture, sourceId, [pid, applicationPath]),
    startSystemAudioCapture: (sourceId) => applicationAudioRelay.start(IPC_CHANNELS.startSystemAudioCapture, sourceId, []),
    stopApplicationAudioCapture: (sourceId) => applicationAudioRelay.stop(sourceId),
    onApplicationAudioFrame: (listener) => applicationAudioRelay.subscribe(listener),
    importDroppedFiles: (files) => ipcRenderer.invoke(IPC_CHANNELS.importDroppedFiles, files.map((file) => getPathForFile(file))),
    onPresentationProgress(listener) {
      const handler = (_event: StreamIpcEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
      ipcRenderer.on(IPC_CHANNELS.presentationProgress, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.presentationProgress, handler);
    },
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
    onBrowserSourceFrame(listener) {
      const handler = (_event: StreamIpcEvent, id: string, frame: ArrayBuffer, sequence: number, sessionToken: string) => listener(id, frame, sequence, sessionToken);
      ipcRenderer.on(IPC_CHANNELS.browserSourceFrame, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.browserSourceFrame, handler);
    },
    ackBrowserSourceFrame: (id, sequence) => ipcRenderer.send(IPC_CHANNELS.ackBrowserSourceFrame, id, sequence),
    onOnlineVideoState(listener) {
      const handler = (_event: StreamIpcEvent, id: string, state: Parameters<typeof listener>[1], sessionToken: string) => listener(id, state, sessionToken);
      ipcRenderer.on(IPC_CHANNELS.onlineVideoState, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.onlineVideoState, handler);
    },
    getRuntimeStats: () => ipcRenderer.invoke(IPC_CHANNELS.runtimeStats),
    ndi: {
      discover: () => ipcRenderer.invoke(IPC_CHANNELS.ndiDiscover),
      startReceive: (source: NdiSource, includeAudio?: boolean, bandwidth?: NdiReceiveBandwidth) => ipcRenderer.invoke(IPC_CHANNELS.ndiStartReceive, source, includeAudio, bandwidth),
      stopReceive: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.ndiStopReceive, id),
      startSend: (settings: NdiSendSettings) => ipcRenderer.invoke(IPC_CHANNELS.ndiStartSend, settings),
      sendAudio: (id, frame) => ipcRenderer.invoke(IPC_CHANNELS.ndiSendAudio, id, frame),
      stopSend: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.ndiStopSend, id),
    },
  };

  const forwardPort = (channel: string, type: string) => ipcRenderer.on(channel, (event, sessionId: string) => {
    const port = event.ports[0];
    if (!port || typeof sessionId !== 'string') return;
    post({ source: 'stream-main', type, sessionId }, '*', [port]);
  });
  forwardPort(IPC_CHANNELS.zoomMediaPort, 'zoom-media-port');
  forwardPort(IPC_CHANNELS.ndiMediaPort, 'ndi-media-port');

  return api;
}
