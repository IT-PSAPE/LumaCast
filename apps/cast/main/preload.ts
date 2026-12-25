import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { AGENT_EVENTS } from '@lumacast/agent-model';
import {
  AGENT_ACTION_EVENTS,
  APP_MENU_EVENTS,
  IPC,
  MEDIA_DERIVATIVE_EVENTS,
  MEDIA_LIBRARY_EVENTS,
  NDI_AUDIO_TRANSPORT_PORT_CHANNEL,
  NDI_EVENTS,
  NDI_FRAME_TRANSPORT_PORT_CHANNEL,
  PERSISTENCE_CHANNELS,
  PERSISTENCE_EVENTS,
  RPC_CHANNEL_NAMES,
  SESSION_EVENTS,
  isNdiAudioTransportPortAnnouncement,
  isNdiFrameTransportPortAnnouncement,
  type MainApi,
  type NdiFrameTelemetry,
  type NdiOutputName,
  type PersistenceProgress,
  type RpcSurface,
} from '@lumacast/protocol';
import { createStreamApi, type StreamShortcutProfile } from '@lumacast/stream-model';
import { OUTPUT_DISPLAY_CHANNELS, OUTPUT_SHORTCUT_CHANNELS, PATH_GRANT_CHANNELS, PROJECT_CHANNELS, RECOVERY_CHANNELS, SESSION_CHANNELS, STREAM_CHANNELS, type OutputDisplay } from './bridge-channels';
import type { RecoveryInfo, LiveRecoveryState } from './recovery-state';

// Every request/response operation is forwarded by name to its `IPC` channel; `IPC` stays the explicit allow-list,
// and `RpcSurface` (derived from `RpcMethodSignatures`) types the result. Argument shapes are validated in main.
const rpc = Object.fromEntries(
  RPC_CHANNEL_NAMES.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(IPC[name], ...args)]),
) as unknown as RpcSurface;

// One-way main -> renderer events: subscribe, and hand back the unsubscribe.
const subscribe = <T>(channel: string) => (callback: (payload: T) => void) => {
  const handler = (_event: IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
};

// Main refuses what the window sent before it heard that another project is open. The answer keeps its
// place among the window's other messages, so main can tell them from what comes after.
for (const channel of [SESSION_EVENTS.state, SESSION_EVENTS.project]) {
  ipcRenderer.on(channel, (_event: IpcRendererEvent, _payload: unknown, change?: number) => {
    if (change !== undefined) ipcRenderer.send(SESSION_CHANNELS.projectChangeHeard, change);
  });
}

ipcRenderer.on(NDI_FRAME_TRANSPORT_PORT_CHANNEL, (event, announcement: unknown) => {
  const [port] = event.ports;
  if (!port || event.ports.length !== 1 || !isNdiFrameTransportPortAnnouncement(announcement)) {
    for (const candidate of event.ports) candidate.close();
    return;
  }
  // MessagePort is intentionally handed to the main world outside
  // contextBridge: contextBridge would clone calls crossing isolated worlds.
  // The renderer validates source, origin and the typed announcement before
  // transferring this port into its readback worker.
  window.postMessage(announcement, '*', [port]);
});

ipcRenderer.on(NDI_AUDIO_TRANSPORT_PORT_CHANNEL, (event, announcement: unknown) => {
  const [port] = event.ports;
  if (!port || event.ports.length !== 1 || !isNdiAudioTransportPortAnnouncement(announcement)) {
    for (const candidate of event.ports) candidate.close();
    return;
  }
  window.postMessage(announcement, '*', [port]);
});


const api = {
  ...rpc,
  platform: process.platform,
  getPathForFile: (file: File) => {
    const filePath = webUtils.getPathForFile(file);
    // Main only honours bundle/relink paths it can attribute to a dialog or a
    // real dropped file; this is the dropped-file half of that allowlist.
    if (filePath) ipcRenderer.send(PATH_GRANT_CHANNELS.grantDroppedPath, filePath);
    return filePath;
  },
  requestNdiFrameTransport: (name: NdiOutputName) => {
    ipcRenderer.send(IPC.requestNdiFrameTransport, { name });
  },
  requestNdiAudioTransport: (name: NdiOutputName) => {
    ipcRenderer.send(IPC.requestNdiAudioTransport, { name });
  },
  publishNdiGpuScene: (snapshot) => ipcRenderer.send(IPC.publishNdiGpuScene, snapshot),
  sendNdiFrame: (name: NdiOutputName, buffer: ArrayBuffer, width: number, height: number, telemetry?: NdiFrameTelemetry) => {
    // Use ordinary IPC cloning for frame delivery. Electron's renderer
    // transfer-list path rejects ArrayBuffer here, which prevents frames from
    // reaching main and leaves NDI diagnostics stuck at zero.
    const stamped: NdiFrameTelemetry | undefined = telemetry
      ? { ...telemetry, rendererSendAtMs: Date.now() }
      : undefined;
    ipcRenderer.send(IPC.sendNdiFrame, { name, buffer, width, height, telemetry: stamped });
  },
  sendNdiAudio: (
    name: NdiOutputName,
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ) => {
    // Slice so the buffer we ship is exactly the audio data — Float32Array
    // views can sit inside a larger backing buffer.
    const buffer = samples.slice().buffer as ArrayBuffer;
    ipcRenderer.send(IPC.sendNdiAudio, { name, buffer, sampleRate, channels, samplesPerChannel });
  },
  onNdiOutputStateChanged: subscribe(NDI_EVENTS.outputStateChanged),
  onNdiDiagnosticsChanged: subscribe(NDI_EVENTS.diagnosticsChanged),
  onNdiFrameReleased: subscribe(NDI_EVENTS.frameReleased),
  onAppMenuCommand: subscribe(APP_MENU_EVENTS.command),
  onMediaDerivativeProgress: subscribe(MEDIA_DERIVATIVE_EVENTS.progress),
  onMediaLibraryProgress: subscribe(MEDIA_LIBRARY_EVENTS.progress),
  onPersistenceProgress: (callback) => {
    const unsubscribe = subscribe<PersistenceProgress>(PERSISTENCE_EVENTS.progress)(callback);
    ipcRenderer.send(PERSISTENCE_CHANNELS.subscribe);
    return unsubscribe;
  },
  onAgentActionRequest: subscribe(AGENT_ACTION_EVENTS.request),
  onAgentBatch: subscribe(AGENT_ACTION_EVENTS.batch),
  onAgentActionCancelled: subscribe(AGENT_ACTION_EVENTS.cancelled),
  onAgentThreadEvent: subscribe(AGENT_EVENTS.threadEvent),
  onAgentMcpStatus: subscribe(AGENT_EVENTS.mcpStatus),
  onSessionState: subscribe(SESSION_EVENTS.state),
  onSessionLive: subscribe(SESSION_EVENTS.live),
  onSessionProject: subscribe(SESSION_EVENTS.project),
  onSessionPerform: subscribe(SESSION_EVENTS.perform),
  onSessionStream: subscribe(SESSION_EVENTS.stream),
  onSessionStreamFrame: subscribe(SESSION_EVENTS.streamFrame),
  onSessionStreamWatched: subscribe(SESSION_EVENTS.streamWatched),
} satisfies MainApi;

// Cast-local additions outside the shared MainApi contract.
const recoveryApi = {
  reportLiveState: (state: LiveRecoveryState | null) => ipcRenderer.send(RECOVERY_CHANNELS.reportLiveState, state),
  takeRecoveryInfo: () => ipcRenderer.invoke(RECOVERY_CHANNELS.takeRecoveryInfo) as Promise<RecoveryInfo>,
  reloadRenderer: () => ipcRenderer.send(RECOVERY_CHANNELS.reloadRenderer),
};

// `getSnapshot` answers with objects, which contextBridge copies into the page property by property. For a large
// library that takes longer than the read itself, and text is copied whole.
const projectApi = {
  getSnapshotText: () => ipcRenderer.invoke(PROJECT_CHANNELS.readText) as Promise<string>,
};

// The stream runtime lives in main and costs nothing until this is called; the renderer awaits it before using
// `window.streamApi`, whose handlers it registers.
const streamRuntimeApi = {
  startStreamRuntime: () => ipcRenderer.invoke(STREAM_CHANNELS.start) as Promise<void>,
  prepareStreamShortcuts: (next?: StreamShortcutProfile) => ipcRenderer.invoke(STREAM_CHANNELS.prepareShortcuts, next) as Promise<StreamShortcutProfile>,
};

const outputDisplaysApi = {
  listOutputDisplays: () => ipcRenderer.invoke(OUTPUT_DISPLAY_CHANNELS.list) as Promise<OutputDisplay[]>,
  onOutputDisplaysChanged: (callback: (displays: OutputDisplay[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, displays: OutputDisplay[]) => callback(displays);
    ipcRenderer.on(OUTPUT_DISPLAY_CHANNELS.changed, listener);
    return () => { ipcRenderer.removeListener(OUTPUT_DISPLAY_CHANNELS.changed, listener); };
  },
};

const outputShortcutsApi = {
  setOutputShortcuts: (bindings: Record<string, string>) => ipcRenderer.invoke(OUTPUT_SHORTCUT_CHANNELS.set, bindings) as Promise<void>,
  onOutputShortcut: subscribe<string>(OUTPUT_SHORTCUT_CHANNELS.activated),
  setShortcutCapture: (active: boolean) => ipcRenderer.invoke(OUTPUT_SHORTCUT_CHANNELS.capture, active) as Promise<void>,
};

contextBridge.exposeInMainWorld('castApi', { ...api, ...projectApi, ...recoveryApi, ...streamRuntimeApi, ...outputDisplaysApi, ...outputShortcutsApi });
// The studio's API. Until the runtime starts, main answers
// none of them.
contextBridge.exposeInMainWorld('streamApi', createStreamApi({
  ipcRenderer,
  getPathForFile: (file) => webUtils.getPathForFile(file),
  platform: process.platform,
}));
