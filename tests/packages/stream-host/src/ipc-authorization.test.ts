// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

const electron = vi.hoisted(() => ({
  app: { quit: vi.fn() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  clipboard: {}, BrowserWindow: {}, dialog: {}, shell: {}, Menu: {}, webContents: {},
}));
vi.mock('electron', () => electron);
vi.mock('../../../../apps/stream/node_modules/electron/index.js', () => electron);
import { registerStreamIpc } from '../../../../packages/stream-host/src/ipc';
import { IPC_CHANNELS } from '@lumacast/stream-model';

afterEach(() => vi.clearAllMocks());

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function registerWithTrustedFrame() {
  const frame = { url: 'app://trusted' };
  const contents = { mainFrame: frame };
  // Dependencies are never reached: authorization must fail before any handler touches them.
  const unreachable = () => new Proxy({}, { get: () => () => { throw new Error('dependency reached before authorization'); } });
  const dependencies = new Proxy({} as Record<string, unknown>, {
    get: (_, key) => key === 'excludeChannels' ? undefined : key === 'getContents' ? () => contents : key === 'isTrustedUrl' ? (url: string) => url === 'app://trusted' : unreachable(),
  });
  const register = registerStreamIpc as unknown as (dependencies: unknown) => () => void;
  register(dependencies);
  const handlers = electron.ipcMain.handle.mock.calls as Array<[string, Handler]>;
  return { frame, contents, handlers };
}

describe('Stream IPC sender authorization', () => {
  it('registers a handler for a substantial set of known channels', () => {
    const { handlers } = registerWithTrustedFrame();
    const known = new Set<string>(Object.values(IPC_CHANNELS));
    expect(handlers.length).toBeGreaterThan(40);
    for (const [channel] of handlers) expect(known.has(channel)).toBe(true);
    expect(new Set(handlers.map(([channel]) => channel)).size).toBe(handlers.length);
  });

  it('rejects every registered channel for an untrusted sender without touching dependencies', async () => {
    const { frame, contents, handlers } = registerWithTrustedFrame();
    const untrustedEvents = [
      { sender: {}, senderFrame: frame },
      { sender: contents, senderFrame: { url: 'app://trusted' } },
      { sender: contents, senderFrame: null },
      { sender: contents, senderFrame: { url: 'https://evil.example', ...{} } },
    ];
    for (const [channel, handler] of handlers) {
      for (const event of untrustedEvents) {
        await expect(
          Promise.resolve().then(() => handler(event as unknown as IpcMainInvokeEvent)),
          `${channel} must reject an untrusted sender`,
        ).rejects.toThrow('Untrusted renderer invocation.');
      }
    }
  });

  it('rejects every channel when the main frame navigated away from the trusted URL', async () => {
    const { frame, contents, handlers } = registerWithTrustedFrame();
    frame.url = 'https://evil.example';
    for (const [channel, handler] of handlers) {
      await expect(
        Promise.resolve().then(() => handler({ sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent)),
        `${channel} must reject after navigation`,
      ).rejects.toThrow('Untrusted renderer invocation.');
    }
  });
});

describe('Stream IPC argument validation at the handler table', () => {
  function registerWithSpies(isClosing = () => false, acceptsRecordingOpens = () => true) {
    const frame = { url: 'app://trusted' };
    const contents = { mainFrame: frame, id: 1 };
    const spies = {
      projectStore: { save: vi.fn(async () => undefined) },
      recordings: { open: vi.fn(async () => ({ id: 'r', name: 'n' })) },
      streamOutput: { start: vi.fn(() => 'stream-id') },
      streamSettings: { save: vi.fn(async (value: unknown) => value) },
      youtubeLive: { cancelPendingStart: vi.fn(), startBroadcast: vi.fn(async () => 'yt') },
      zoomStreaming: { cancelPendingStart: vi.fn(), start: vi.fn(async () => 'zm') },
    };
    const dependencies = { ...spies, isClosing, acceptsRecordingOpens, getContents: () => contents, isTrustedUrl: (url: string) => url === 'app://trusted' };
    (registerStreamIpc as unknown as (dependencies: unknown) => () => void)(dependencies);
    const handlers = new Map((electron.ipcMain.handle.mock.calls as Array<[string, Handler]>));
    const invoke = (channel: string, ...args: unknown[]) => Promise.resolve().then(() => handlers.get(channel)!({ sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent, ...args));
    return { spies, invoke };
  }

  const streamOutput = {
    width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
    rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
  };
  const recordingOutput = {
    container: 'mkv', frameRate: 30, videoBitrateKbps: 8000, audioBitrateKbps: 160, audioTracks: [1],
    rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
  };

  it('cancels only the chosen provider startup', async () => {
    const { spies, invoke } = registerWithSpies();
    await invoke(IPC_CHANNELS.cancelStreamStart, 'youtube');
    expect(spies.youtubeLive.cancelPendingStart).toHaveBeenCalledOnce();
    expect(spies.zoomStreaming.cancelPendingStart).not.toHaveBeenCalled();
    await invoke(IPC_CHANNELS.cancelStreamStart, 'zoom');
    expect(spies.zoomStreaming.cancelPendingStart).toHaveBeenCalledOnce();
    await expect(invoke(IPC_CHANNELS.cancelStreamStart, 'unknown')).rejects.toThrow('Invalid streaming provider.');
  });

  it('rejects late live output starts during close while letting an accepted replay save open', async () => {
    let draining = true;
    const { invoke } = registerWithSpies(() => true, () => draining);
    for (const channel of [IPC_CHANNELS.startStreaming, IPC_CHANNELS.startYouTubeStreaming, IPC_CHANNELS.startZoomStreaming]) {
      await expect(invoke(channel, '123', streamOutput)).rejects.toThrow('Stream is closing.');
    }
    await expect(invoke(IPC_CHANNELS.openRecording, recordingOutput)).resolves.toMatchObject({ id: 'r' });
    draining = false;
    await expect(invoke(IPC_CHANNELS.openRecording, recordingOutput)).rejects.toThrow('Stream is closing.');
  });

  it.each([null, 'x', [], { ...streamOutput, encoder: '; rm -rf /' }, { ...streamOutput, width: 'wide' }])('rejects malformed stream output settings before ffmpeg argument building (%j)', async (bad) => {
    const { spies, invoke } = registerWithSpies();
    await expect(invoke(IPC_CHANNELS.startStreaming, 'rtmps://live.example/app/key', bad)).rejects.toThrow(/streaming output settings/);
    await expect(invoke(IPC_CHANNELS.startYouTubeStreaming, 'broadcast', bad)).rejects.toThrow(/streaming output settings/);
    await expect(invoke(IPC_CHANNELS.startZoomStreaming, '123', bad)).rejects.toThrow(/streaming output settings/);
    expect(spies.streamOutput.start).not.toHaveBeenCalled();
    expect(spies.youtubeLive.startBroadcast).not.toHaveBeenCalled();
    expect(spies.zoomStreaming.start).not.toHaveBeenCalled();
  });

  it('passes validated stream settings (own fields only) to the output', async () => {
    const { spies, invoke } = registerWithSpies();
    await invoke(IPC_CHANNELS.startStreaming, 'rtmps://live.example/app/key', { ...streamOutput, injected: '-f lavfi' });
    expect(spies.streamOutput.start).toHaveBeenCalledWith('rtmps://live.example/app/key', streamOutput, undefined);
  });

  it.each([undefined, 7, { ...recordingOutput, container: 'avi' }, { ...recordingOutput, audioTracks: [9] }])('rejects malformed recording settings (%j)', async (bad) => {
    const { spies, invoke } = registerWithSpies();
    await expect(invoke(IPC_CHANNELS.openRecording, bad)).rejects.toThrow(/Recording output settings/);
    expect(spies.recordings.open).not.toHaveBeenCalled();
    await invoke(IPC_CHANNELS.openRecording, recordingOutput);
    expect(spies.recordings.open).toHaveBeenCalledWith(recordingOutput);
  });

  it('rejects malformed stream service settings and project payloads before they reach the stores', async () => {
    const { spies, invoke } = registerWithSpies();
    await expect(invoke(IPC_CHANNELS.saveStreamServiceSettings, { service: 'youtube' })).rejects.toThrow(/service settings are invalid/);
    await expect(invoke(IPC_CHANNELS.saveStreamServiceSettings, 'nope')).rejects.toThrow(/service settings are invalid/);
    expect(spies.streamSettings.save).not.toHaveBeenCalled();
    await expect(invoke(IPC_CHANNELS.saveProject, 'collection', 'profile', { version: 1 })).rejects.toThrow(/project data is invalid/);
    await expect(invoke(IPC_CHANNELS.saveProject, 'collection', 'profile', null)).rejects.toThrow(/project data is invalid/);
    expect(spies.projectStore.save).not.toHaveBeenCalled();
  });
});

describe('Stream IPC channels an embedding app owns', () => {
  it('leaves quit and the native application menu unregistered when excluded, and registers the rest', () => {
    const unreachable = () => new Proxy({}, { get: () => () => { throw new Error('unreachable'); } });
    const exclude = [IPC_CHANNELS.quit, IPC_CHANNELS.setApplicationMenu];
    const dependencies = new Proxy({} as Record<string, unknown>, {
      get: (_, key) => key === 'excludeChannels' ? exclude : key === 'getContents' ? () => null : key === 'isTrustedUrl' ? () => false : unreachable(),
    });
    const unregister = (registerStreamIpc as unknown as (dependencies: unknown) => () => void)(dependencies);
    const registered = (electron.ipcMain.handle.mock.calls as Array<[string]>).map(([channel]) => channel);
    for (const channel of exclude) expect(registered).not.toContain(channel);
    expect(registered).toContain(IPC_CHANNELS.loadProject);
    expect(registered.length).toBeGreaterThan(40);
    unregister();
    const removed = (electron.ipcMain.removeHandler.mock.calls as Array<[string]>).map(([channel]) => channel);
    expect(removed).toEqual(registered);
  });
});

