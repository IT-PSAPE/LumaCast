/** NDI output configuration RPCs and the frame/audio transport channels. */
import { assertTrustedIpcSender } from '../security';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { assertNdiAudioShape, assertNdiFrameDimensions } from './validation';
import { IPC, NDI_AUDIO_TRANSPORT_PORT_CHANNEL, NDI_AUDIO_TRANSPORT_VERSION, NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, NDI_EVENTS, NDI_FRAME_TRANSPORT_PORT_CHANNEL, NDI_FRAME_TRANSPORT_VERSION, NDI_FRAME_TRANSPORT_WINDOW_MESSAGE, type NdiDiagnostics, type NdiFrameTelemetry, type NdiOutputConfig, type NdiOutputName, decodeNdiGpuSceneSnapshot, decodeNdiOutputConfigInput, decodeNdiOutputName, expectRpcPrimitiveArgs, isNdiOutputName, sanitizeNdiFrameTelemetry } from '@lumacast/protocol';
import { type MessagePortMain, ipcMain } from 'electron';

export function createNdiHandlers(ctx: IpcContext) {
  const { ndiService, options } = ctx;
  return defineHandlers({
    setNdiOutputEnabled: (_event, name: NdiOutputName, enabled: boolean) => {
      const ctx = rpcContext('setNdiOutputEnabled');
      const validatedName = decodeNdiOutputName(name, ctx);
      expectRpcPrimitiveArgs([enabled], [{ name: 'enabled', kind: 'boolean' }], ctx);
      console.log(`[ipc] setNdiOutputEnabled ${validatedName}=${enabled}`);
      return ndiService.setOutputEnabled(validatedName, enabled);
    },
    getNdiOutputState: () => ndiService.getOutputState(),
    getNdiOutputConfigs: () => ndiService.getOutputConfigs(),
    updateNdiOutputConfig: (_event, name: NdiOutputName, config: Partial<NdiOutputConfig>) => {
      const ctx = rpcContext('updateNdiOutputConfig');
      const validatedName = decodeNdiOutputName(name, ctx);
      const validatedConfig = decodeNdiOutputConfigInput(config, rpcContext('updateNdiOutputConfig', 'config'));
      const configs = ndiService.updateOutputConfig(validatedName, validatedConfig);
      options.saveNdiOutputConfigs?.(configs);
      return configs;
    },
    getNdiDiagnostics: (): NdiDiagnostics => ndiService.getDiagnostics(),
  });
}

/** Event fan-out from the NDI service plus the direct `ipcMain.on` frame/audio channels (never RPC). */
export function registerNdiChannels(ctx: IpcContext): void {
  const { getMainWindow, ndiService, options } = ctx;
  ndiService.onFrameReleased((release) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(NDI_EVENTS.frameReleased, release);
  });
  ndiService.onOutputStateChanged((state) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(NDI_EVENTS.outputStateChanged, state);
  });
  ndiService.onDiagnosticsChanged((diagnostics) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(NDI_EVENTS.diagnosticsChanged, diagnostics);
  });

  ipcMain.on(IPC.publishNdiGpuScene, (event, payload: unknown) => {
    try {
      assertTrustedIpcSender(event);
      if (event.sender !== getMainWindow()?.webContents) throw new Error('NDI scenes must originate in the workbench');
      const snapshot = decodeNdiGpuSceneSnapshot(payload);
      if (!snapshot) throw new Error('Invalid NDI scene');
      options.publishNdiGpuScene?.(snapshot);
    } catch (error) { console.error('[NDI GPU scene rejected]', error); }
  });

  ipcMain.on(IPC.requestNdiFrameTransport, (event, payload: unknown) => {
    let port: MessagePortMain | null = null;
    try {
      assertTrustedIpcSender(event);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('NDI frame transport request must be an object');
      }
      const name = (payload as { name?: unknown }).name;
      if (!isNdiOutputName(name)) {
        throw new Error(`Invalid NDI output name: ${String(name)}`);
      }
      const senderFrame = event.senderFrame;
      if (!senderFrame) {
        throw new Error('NDI frame transport request has no sender frame');
      }
      port = options.createNdiFrameTransport?.(name as NdiOutputName) ?? null;
      if (!port) return;
      senderFrame.postMessage(
        NDI_FRAME_TRANSPORT_PORT_CHANNEL,
        {
          type: NDI_FRAME_TRANSPORT_WINDOW_MESSAGE,
          version: NDI_FRAME_TRANSPORT_VERSION,
          name,
        },
        [port],
      );
      port = null;
    } catch (error) {
      port?.close();
      console.error(`[IPC ${IPC.requestNdiFrameTransport}]`, error);
    }
  });

  // Direct audio transport: one-shot MessagePort handshake carrying planar
  // float32 audio, mirroring the frame transport request above. Registered
  // directly via `ipcMain.on`, never through `registerRpcHandlers` — the
  // request is classified as a frame channel, not an RPC op.
  ipcMain.on(IPC.requestNdiAudioTransport, (event, payload: unknown) => {
    let port: MessagePortMain | null = null;
    try {
      assertTrustedIpcSender(event);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('NDI audio transport request must be an object');
      }
      const name = (payload as { name?: unknown }).name;
      if (!isNdiOutputName(name)) {
        throw new Error(`Invalid NDI output name: ${String(name)}`);
      }
      const senderFrame = event.senderFrame;
      if (!senderFrame) {
        throw new Error('NDI audio transport request has no sender frame');
      }
      port = options.createNdiAudioTransport?.(name as NdiOutputName) ?? null;
      if (!port) return;
      senderFrame.postMessage(
        NDI_AUDIO_TRANSPORT_PORT_CHANNEL,
        {
          type: NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE,
          version: NDI_AUDIO_TRANSPORT_VERSION,
          name,
        },
        [port],
      );
      port = null;
    } catch (error) {
      port?.close();
      console.error(`[IPC ${IPC.requestNdiAudioTransport}]`, error);
    }
  });

  // Frame transport (issue #150 acceptance criterion): sendNdiFrame's inline
  // validation below is untouched — no codec, no refactor, exactly as it was.
  // Registered directly via `ipcMain.on`, never through `registerRpcHandlers`
  // (fixed decision: frame channels never go through the RPC helper).
  ipcMain.on(
    IPC.sendNdiFrame,
    (event, payload: {
      name: NdiOutputName;
      buffer: ArrayBuffer;
      width: number;
      height: number;
      telemetry?: NdiFrameTelemetry;
    }) => {
    const mainReceivedAtMs = Date.now();
    try {
      assertTrustedIpcSender(event);
      if (!payload || typeof payload !== 'object') {
        throw new Error('NDI frame payload must be an object');
      }
      const { name, buffer, width, height, telemetry } = payload;
      if (!isNdiOutputName(name)) {
        throw new Error(`Invalid NDI output name: ${String(name)}`);
      }
      if (!(buffer instanceof ArrayBuffer)) {
        throw new Error('NDI frame payload must include an ArrayBuffer');
      }
      assertNdiFrameDimensions(width, height);
      const sanitizedTelemetry = sanitizeNdiFrameTelemetry(telemetry);
      const stampedTelemetry: NdiFrameTelemetry | undefined = sanitizedTelemetry
        ? { ...sanitizedTelemetry, mainReceivedAtMs }
        : undefined;
      ndiService.receiveFrame(name, new Uint8Array(buffer), width, height, stampedTelemetry);
    } catch (error) {
      console.error(`[IPC ${IPC.sendNdiFrame}]`, error);
    }
    },
  );
  // Frame transport (issue #150 acceptance criterion): sendNdiAudio's inline
  // validation below is untouched — no codec, no refactor, exactly as it was.
  // Registered directly via `ipcMain.on`, never through `registerRpcHandlers`
  // (fixed decision: frame channels never go through the RPC helper).
  ipcMain.on(
    IPC.sendNdiAudio,
    (event, payload: {
      name: NdiOutputName;
      buffer: ArrayBuffer;
      sampleRate: number;
      channels: number;
      samplesPerChannel: number;
    }) => {
      try {
        assertTrustedIpcSender(event);
        if (!payload || typeof payload !== 'object') {
          throw new Error('NDI audio payload must be an object');
        }
        const { name, buffer, sampleRate, channels, samplesPerChannel } = payload;
        if (!isNdiOutputName(name)) {
          throw new Error(`Invalid NDI output name: ${String(name)}`);
        }
        if (!(buffer instanceof ArrayBuffer)) {
          throw new Error('NDI audio payload must include an ArrayBuffer');
        }
        assertNdiAudioShape(sampleRate, channels, samplesPerChannel, buffer.byteLength);
        ndiService.receiveAudioFrame(name, new Float32Array(buffer), sampleRate, channels, samplesPerChannel);
      } catch (error) {
        console.error(`[IPC ${IPC.sendNdiAudio}]`, error);
      }
    },
  );
}
