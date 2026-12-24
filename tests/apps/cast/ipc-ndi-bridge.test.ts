import { createIpcWindow, electronHarness, invokeIpc, resetIpcHarness, sendIpc } from './fixtures/ipc-harness';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC, NDI_AUDIO_TRANSPORT_PORT_CHANNEL, NDI_AUDIO_TRANSPORT_VERSION, NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, NDI_EVENTS, NDI_FRAME_TRANSPORT_PORT_CHANNEL, NDI_FRAME_TRANSPORT_VERSION, NDI_FRAME_TRANSPORT_WINDOW_MESSAGE } from '@lumacast/protocol';
import { PATH_GRANT_CHANNELS, RECOVERY_CHANNELS } from '../../../apps/cast/main/bridge-channels';
import { createNdiHandlers, registerNdiChannels } from '../../../apps/cast/main/ipc/ndi';
import { registerRendererBridgeChannels } from '../../../apps/cast/main/ipc/renderer-bridge';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';
import { createRecoveryStateStore } from '../../../apps/cast/main/recovery-state';

beforeEach(() => {
  resetIpcHarness();
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  resetIpcHarness();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function setupNdi() {
  const appWindow = createIpcWindow();
  let window: typeof appWindow.window | null = appWindow.window;
  const callbacks: Record<string, (value: unknown) => void> = {};
  const service = {
    onFrameReleased: (callback: (value: unknown) => void) => { callbacks.frame = callback; },
    onOutputStateChanged: (callback: (value: unknown) => void) => { callbacks.state = callback; },
    onDiagnosticsChanged: (callback: (value: unknown) => void) => { callbacks.diagnostics = callback; },
    setOutputEnabled: vi.fn(() => 'enabled'),
    getOutputState: vi.fn(() => 'state'),
    getOutputConfigs: vi.fn(() => 'configs'),
    updateOutputConfig: vi.fn(() => ({ audience: { senderName: 'Audience', withAlpha: true } })),
    getDiagnostics: vi.fn(() => 'diagnostics'),
    receiveFrame: vi.fn(),
    receiveAudioFrame: vi.fn(),
  };
  const framePort = { close: vi.fn() };
  const audioPort = { close: vi.fn() };
  const options = {
    createNdiFrameTransport: vi.fn(() => framePort),
    createNdiAudioTransport: vi.fn(() => audioPort),
    publishNdiGpuScene: vi.fn(),
    saveNdiOutputConfigs: vi.fn(),
  };
  const ctx = { ndiService: service, options, getMainWindow: () => window } as unknown as IpcContext;
  registerNdiChannels(ctx);
  return { ...appWindow, service, options, framePort, audioPort, callbacks, handlers: createNdiHandlers(ctx), setWindow: (value: typeof appWindow.window | null) => { window = value; } };
}

const scene = {
  name: 'audience', surface: 'program', revisionId: 'revision-1',
  scene: { width: 1920, height: 1080, slide: { id: 'slide' }, nodes: [] },
  binding: { timerReadings: {}, currentSlideText: null, nextSlideText: null, slideNotes: null, stageMessage: null },
  layerVideo: null,
};

describe('NDI IPC', () => {
  it('validates control requests and persists the actual updated configuration', () => {
    const { handlers, service, options, event } = setupNdi();
    expect(handlers.setNdiOutputEnabled(event as never, 'stage', true)).toBe('enabled');
    expect(service.setOutputEnabled).toHaveBeenCalledWith('stage', true);
    expect(() => handlers.setNdiOutputEnabled(event as never, 'bad' as never, true)).toThrow();
    expect(() => handlers.setNdiOutputEnabled(event as never, 'stage', 1 as never)).toThrow();
    expect(handlers.updateNdiOutputConfig(event as never, 'audience', { withAlpha: true })).toEqual({ audience: { senderName: 'Audience', withAlpha: true } });
    expect(options.saveNdiOutputConfigs).toHaveBeenCalledWith(service.updateOutputConfig.mock.results[0].value);
    expect(() => handlers.updateNdiOutputConfig(event as never, 'stage', { extra: true } as never)).toThrow();
    expect(handlers.getNdiOutputState(event as never)).toBe('state');
    expect(handlers.getNdiOutputConfigs(event as never)).toBe('configs');
    expect(handlers.getNdiDiagnostics(event as never)).toBe('diagnostics');
  });

  it('forwards service events only to a live window and validates workbench scene publishers', () => {
    const { event, sender, window, callbacks, options, setWindow } = setupNdi();
    callbacks.frame({ id: 'frame' });
    callbacks.state({ enabled: true });
    callbacks.diagnostics({ dropped: 1 });
    expect(sender.send.mock.calls).toEqual([
      [NDI_EVENTS.frameReleased, { id: 'frame' }],
      [NDI_EVENTS.outputStateChanged, { enabled: true }],
      [NDI_EVENTS.diagnosticsChanged, { dropped: 1 }],
    ]);
    sendIpc(IPC.publishNdiGpuScene, event, scene);
    expect(options.publishNdiGpuScene).toHaveBeenCalledWith(expect.objectContaining(scene));
    sendIpc(IPC.publishNdiGpuScene, createIpcWindow().event, scene);
    sendIpc(IPC.publishNdiGpuScene, event, { ...scene, scene: {} });
    sendIpc(IPC.publishNdiGpuScene, { ...event, senderFrame: null }, scene);
    expect(options.publishNdiGpuScene).toHaveBeenCalledTimes(1);
    window.isDestroyed.mockReturnValue(true);
    callbacks.frame({});
    callbacks.state({});
    callbacks.diagnostics({});
    setWindow(null);
    callbacks.state({});
    callbacks.diagnostics({});
    sendIpc(IPC.publishNdiGpuScene, event, scene);
    expect(sender.send).toHaveBeenCalledTimes(3);
    expect(options.publishNdiGpuScene).toHaveBeenCalledTimes(1);
  });

  it('transfers frame and audio ports, closes failed transfers, and rejects malformed handshakes', () => {
    const { event, frame, framePort, audioPort, options } = setupNdi();
    sendIpc(IPC.requestNdiFrameTransport, event, { name: 'audience' });
    sendIpc(IPC.requestNdiAudioTransport, event, { name: 'stage' });
    expect(frame.postMessage.mock.calls).toEqual([
      [NDI_FRAME_TRANSPORT_PORT_CHANNEL, { type: NDI_FRAME_TRANSPORT_WINDOW_MESSAGE, version: NDI_FRAME_TRANSPORT_VERSION, name: 'audience' }, [framePort]],
      [NDI_AUDIO_TRANSPORT_PORT_CHANNEL, { type: NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, version: NDI_AUDIO_TRANSPORT_VERSION, name: 'stage' }, [audioPort]],
    ]);
    expect(framePort.close).not.toHaveBeenCalled();
    expect(audioPort.close).not.toHaveBeenCalled();
    for (const channel of [IPC.requestNdiFrameTransport, IPC.requestNdiAudioTransport]) {
      sendIpc(channel, event, null);
      sendIpc(channel, event, []);
      sendIpc(channel, event, { name: 'invalid' });
      sendIpc(channel, { ...event, senderFrame: null }, { name: 'stage' });
      frame.postMessage.mockImplementationOnce(() => { throw new Error('frame gone'); });
      sendIpc(channel, event, { name: 'stage' });
    }
    expect(options.createNdiFrameTransport).toHaveBeenCalledTimes(2);
    expect(options.createNdiAudioTransport).toHaveBeenCalledTimes(2);
    expect(framePort.close).toHaveBeenCalledTimes(1);
    expect(audioPort.close).toHaveBeenCalledTimes(1);
    options.createNdiFrameTransport.mockReturnValueOnce(null as never);
    sendIpc(IPC.requestNdiFrameTransport, event, { name: 'stage' });
    options.createNdiAudioTransport.mockReturnValueOnce(null as never);
    sendIpc(IPC.requestNdiAudioTransport, event, { name: 'stage' });
    expect(frame.postMessage).toHaveBeenCalledTimes(4);
    sendIpc(IPC.requestNdiAudioTransport, { ...event, senderFrame: null }, { name: 'stage' });
    sendIpc(IPC.requestNdiFrameTransport, createIpcWindow('https://evil.example').event, { name: 'stage' });
  });

  it('delivers bounded frame and audio buffers and drops malformed or untrusted frames', () => {
    const { event, service } = setupNdi();
    const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
    const frame = { name: 'audience', buffer, width: 1, height: 1, telemetry: { captureDurationMs: 3 } };
    const audio = { name: 'stage', buffer, sampleRate: 48000, channels: 1, samplesPerChannel: 1 };
    sendIpc(IPC.sendNdiFrame, event, frame);
    sendIpc(IPC.sendNdiFrame, event, { ...frame, telemetry: undefined });
    sendIpc(IPC.sendNdiAudio, event, audio);
    expect(service.receiveFrame).toHaveBeenNthCalledWith(1, 'audience', new Uint8Array(buffer), 1, 1, expect.objectContaining({ captureDurationMs: 3, mainReceivedAtMs: expect.any(Number) }));
    expect(service.receiveFrame).toHaveBeenNthCalledWith(2, 'audience', new Uint8Array(buffer), 1, 1, undefined);
    expect(service.receiveAudioFrame).toHaveBeenCalledWith('stage', new Float32Array(buffer), 48000, 1, 1);
    for (const payload of [null, { ...frame, name: 'other' }, { ...frame, buffer: [] }, { ...frame, width: 0 }]) sendIpc(IPC.sendNdiFrame, event, payload);
    for (const payload of [null, { ...audio, name: 'other' }, { ...audio, buffer: [] }, { ...audio, samplesPerChannel: 2 }]) sendIpc(IPC.sendNdiAudio, event, payload);
    sendIpc(IPC.sendNdiFrame, { ...event, senderFrame: null }, frame);
    sendIpc(IPC.sendNdiAudio, { ...event, senderFrame: null }, audio);
    expect(service.receiveFrame).toHaveBeenCalledTimes(2);
    expect(service.receiveAudioFrame).toHaveBeenCalledTimes(1);
  });
});

describe('renderer recovery and dropped-file bridge', () => {
  it('recovers the last valid live state once, grants absolute dropped paths, and rejects untrusted input', async () => {
    const { event } = createIpcWindow();
    const invalid = { ...event, senderFrame: null };
    const recoveryState = createRecoveryStateStore();
    const pathGrants = createPathGrantRegistry();
    const reloadRenderer = vi.fn(async () => { throw new Error('reload refused'); });
    registerRendererBridgeChannels({ pathGrants, recoveryState, reloadRenderer });
    const live = { itemRef: { type: 'lyric', id: 'lyric' }, playlistEntryId: null, slideId: 'slide' };
    sendIpc(RECOVERY_CHANNELS.reportLiveState, event, live);
    sendIpc(RECOVERY_CHANNELS.reportLiveState, event, { ...live, slideId: '' });
    sendIpc(RECOVERY_CHANNELS.reportLiveState, invalid, null);
    recoveryState.markRecovered();
    await expect(invokeIpc(RECOVERY_CHANNELS.takeRecoveryInfo, event)).resolves.toEqual({ recovered: true, liveState: live });
    await expect(invokeIpc(RECOVERY_CHANNELS.takeRecoveryInfo, event)).resolves.toEqual({ recovered: false, liveState: null });
    await expect(invokeIpc(RECOVERY_CHANNELS.takeRecoveryInfo, invalid)).rejects.toThrow();
    sendIpc(PATH_GRANT_CHANNELS.grantDroppedPath, event, '/picked/deck.cst');
    sendIpc(PATH_GRANT_CHANNELS.grantDroppedPath, event, 42);
    sendIpc(PATH_GRANT_CHANNELS.grantDroppedPath, event, 'relative');
    sendIpc(PATH_GRANT_CHANNELS.grantDroppedPath, invalid, '/evil/deck.cst');
    expect(pathGrants.isGranted('bundle-import', '/picked/deck.cst')).toBe(true);
    expect(pathGrants.isGranted('replacement-media', '/picked/deck.cst')).toBe(true);
    expect(pathGrants.isGranted('bundle-import', '/evil/deck.cst')).toBe(false);
    sendIpc(RECOVERY_CHANNELS.reloadRenderer, invalid);
    sendIpc(RECOVERY_CHANNELS.reloadRenderer, event);
    await Promise.resolve();
    expect(reloadRenderer).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
    expect(electronHarness.listeners.has(RECOVERY_CHANNELS.reloadRenderer)).toBe(true);
  });
});
