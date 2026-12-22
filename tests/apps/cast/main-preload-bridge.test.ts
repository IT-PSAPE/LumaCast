import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ACTION_EVENTS, APP_MENU_EVENTS, IPC, NDI_AUDIO_TRANSPORT_PORT_CHANNEL, NDI_AUDIO_TRANSPORT_VERSION,
  NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, NDI_FRAME_TRANSPORT_PORT_CHANNEL, NDI_FRAME_TRANSPORT_VERSION,
  NDI_FRAME_TRANSPORT_WINDOW_MESSAGE, PERSISTENCE_CHANNELS, PERSISTENCE_EVENTS, SESSION_EVENTS, type MainApi,
} from '@lumacast/protocol';
import { OUTPUT_DISPLAY_CHANNELS, OUTPUT_SHORTCUT_CHANNELS, PATH_GRANT_CHANNELS, RECOVERY_CHANNELS, SESSION_CHANNELS, STREAM_CHANNELS } from '../../../apps/cast/main/bridge-channels';
import type { LiveRecoveryState, RecoveryInfo } from '../../../apps/cast/main/recovery-state';
import type { OutputDisplay } from '../../../apps/cast/main/bridge-channels';

type Listener = (event: { ports: object[] }, ...args: unknown[]) => void;
const fake = vi.hoisted(() => {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    expose: vi.fn((_key: string, _api: unknown) => {}),
    send: vi.fn(), invoke: vi.fn(async (_channel: string, ..._args: unknown[]) => 'result'), post: vi.fn(),
    path: vi.fn((file: { path?: string }) => file.path ?? ''),
    on: vi.fn((channel: string, listener: Listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(listener);
    }),
    remove: vi.fn((channel: string, listener: Listener) => listeners.get(channel)?.delete(listener)),
  };
});
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: fake.expose },
  ipcRenderer: { on: fake.on, removeListener: fake.remove, send: fake.send, invoke: fake.invoke },
  webUtils: { getPathForFile: fake.path },
}));

type Bridge = MainApi & {
  reportLiveState(state: LiveRecoveryState | null): void;
  takeRecoveryInfo(): Promise<RecoveryInfo>;
  reloadRenderer(): void;
  startStreamRuntime(): Promise<void>;
  listOutputDisplays(): Promise<OutputDisplay[]>;
  onOutputDisplaysChanged(callback: (displays: OutputDisplay[]) => void): () => void;
  setOutputShortcuts(bindings: Record<string, string>): Promise<void>;
  onOutputShortcut(listener: (id: string) => void): () => void;
  setShortcutCapture(active: boolean): Promise<void>;
};
let api: Bridge;
function emit(channel: string, ports: object[], ...args: unknown[]) {
  for (const listener of fake.listeners.get(channel) ?? []) listener({ ports }, ...args);
}
beforeAll(async () => {
  vi.stubGlobal('window', { postMessage: fake.post });
  await import('../../../apps/cast/main/preload');
  api = fake.expose.mock.calls.find(([key]) => key === 'castApi')![1] as Bridge;
});
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => { fake.send.mockClear(); fake.invoke.mockClear(); fake.post.mockClear(); });

describe('cast preload bridge', () => {
  it('exposes RPCs, recovery and output control through fixed channels', async () => {
    expect(fake.expose.mock.calls.map(([key]) => key)).toEqual(['castApi', 'streamApi']);
    expect(api.platform).toBe(process.platform);
    await api.getSnapshot();
    await api.takeRecoveryInfo();
    await api.startStreamRuntime();
    await api.listOutputDisplays();
    await api.setOutputShortcuts({ stage: 'Control+Shift+F11' });
    await api.setShortcutCapture(true);
    expect(fake.invoke.mock.calls.map(([channel]) => channel)).toEqual([
      IPC.getSnapshot, RECOVERY_CHANNELS.takeRecoveryInfo, STREAM_CHANNELS.start, OUTPUT_DISPLAY_CHANNELS.list,
      OUTPUT_SHORTCUT_CHANNELS.set, OUTPUT_SHORTCUT_CHANNELS.capture,
    ]);
    expect(fake.invoke).toHaveBeenCalledWith(OUTPUT_SHORTCUT_CHANNELS.set, { stage: 'Control+Shift+F11' });
    expect(fake.invoke).toHaveBeenCalledWith(OUTPUT_SHORTCUT_CHANNELS.capture, true);
    const live = { itemRef: { type: 'lyric', id: 'song' }, playlistEntryId: null, slideId: 'slide' } as const;
    api.reportLiveState(live);
    api.reloadRenderer();
    expect(fake.send).toHaveBeenCalledWith(RECOVERY_CHANNELS.reportLiveState, live);
    expect(fake.send).toHaveBeenCalledWith(RECOVERY_CHANNELS.reloadRenderer);
  });

  it('exposes the stream bridge with its file resolver', async () => {
    const stream = fake.expose.mock.calls.find(([key]) => key === 'streamApi')![1] as {
      importDroppedFiles(files: File[]): Promise<unknown>;
    };
    await stream.importDroppedFiles([{ path: '/dropped/clip' } as unknown as File]);
    expect(fake.invoke).toHaveBeenCalledWith(expect.any(String), ['/dropped/clip']);
  });

  it('grants dropped paths and copies only the requested audio view', () => {
    expect(api.getPathForFile({ path: '/dropped/file' } as unknown as File)).toBe('/dropped/file');
    expect(api.getPathForFile({} as File)).toBe('');
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(fake.send).toHaveBeenCalledWith(PATH_GRANT_CHANNELS.grantDroppedPath, '/dropped/file');
    const samples = new Float32Array([9, 1, 2, 9]).subarray(1, 3);
    api.sendNdiAudio('stage', samples, 48000, 1, 2);
    const payload = fake.send.mock.calls.at(-1)![1] as { buffer: ArrayBuffer; name: string };
    expect(payload.name).toBe('stage');
    expect([...new Float32Array(payload.buffer)]).toEqual([1, 2]);
    samples[0] = 7;
    expect([...new Float32Array(payload.buffer)]).toEqual([1, 2]);
  });

  it('sends NDI frames and stamps optional telemetry', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1234);
    try {
      const buffer = new ArrayBuffer(8);
      api.requestNdiFrameTransport('audience');
      api.requestNdiAudioTransport('stage');
      api.publishNdiGpuScene({ name: 'audience' } as never);
      api.sendNdiFrame('audience', buffer, 2, 1);
      api.sendNdiFrame('stage', buffer, 2, 1, { attemptId: 'attempt' } as never);
      expect(fake.send).toHaveBeenCalledWith(IPC.requestNdiFrameTransport, { name: 'audience' });
      expect(fake.send).toHaveBeenCalledWith(IPC.requestNdiAudioTransport, { name: 'stage' });
      expect(fake.send).toHaveBeenCalledWith(IPC.publishNdiGpuScene, { name: 'audience' });
      expect(fake.send).toHaveBeenCalledWith(IPC.sendNdiFrame, { name: 'audience', buffer, width: 2, height: 1, telemetry: undefined });
      expect(fake.send).toHaveBeenCalledWith(IPC.sendNdiFrame, {
        name: 'stage', buffer, width: 2, height: 1, telemetry: { attemptId: 'attempt', rendererSendAtMs: 1234 },
      });
    } finally { now.mockRestore(); }
  });

  it('answers a session event that comes with a number, before the page hears of it', () => {
    const heard: string[] = [];
    fake.send.mockImplementation(() => { heard.push('answer'); });
    const stop = [api.onSessionProject(() => { heard.push('page'); }), api.onSessionState(() => { heard.push('page'); })];
    try {
      emit(SESSION_EVENTS.state, [], { phase: 'off' });
      emit(SESSION_EVENTS.project, [], { kind: 'patch' });
      expect(fake.send).not.toHaveBeenCalled();
      heard.length = 0;
      emit(SESSION_EVENTS.project, [], { kind: 'reset' }, 7);
      emit(SESSION_EVENTS.state, [], { phase: 'off' }, 8);
      expect(heard).toEqual(['answer', 'page', 'answer', 'page']);
      expect(fake.send.mock.calls).toEqual([[SESSION_CHANNELS.projectChangeHeard, 7], [SESSION_CHANNELS.projectChangeHeard, 8]]);
    } finally {
      fake.send.mockReset();
      for (const each of stop) each();
    }
  });

  it('subscribes and unsubscribes events, including persistence registration', () => {
    const menu = vi.fn();
    const progress = vi.fn();
    const agent = vi.fn();
    const displays = vi.fn();
    const outputShortcut = vi.fn();
    const stops = [
      api.onAppMenuCommand(menu), api.onPersistenceProgress(progress), api.onAgentActionRequest(agent),
      api.onOutputDisplaysChanged(displays), api.onOutputShortcut(outputShortcut),
    ];
    expect(fake.send).toHaveBeenCalledWith(PERSISTENCE_CHANNELS.subscribe);
    emit(APP_MENU_EVENTS.command, [], { commandId: 'file.newLyric', source: 'menu' });
    emit(PERSISTENCE_EVENTS.progress, [], { completed: 1 });
    emit(AGENT_ACTION_EVENTS.request, [], { id: 'request' });
    emit(OUTPUT_DISPLAY_CHANNELS.changed, [], [{ id: '1' }]);
    emit(OUTPUT_SHORTCUT_CHANNELS.activated, [], 'stage');
    expect(menu).toHaveBeenCalledWith({ commandId: 'file.newLyric', source: 'menu' });
    expect(progress).toHaveBeenCalledWith({ completed: 1 });
    expect(agent).toHaveBeenCalledWith({ id: 'request' });
    expect(displays).toHaveBeenCalledWith([{ id: '1' }]);
    expect(outputShortcut).toHaveBeenCalledWith('stage');
    stops.forEach((stop) => stop());
    emit(APP_MENU_EVENTS.command, [], { commandId: 'file.newLyric', source: 'menu' });
    emit(OUTPUT_DISPLAY_CHANNELS.changed, [], []);
    emit(OUTPUT_SHORTCUT_CHANNELS.activated, [], 'stage');
    expect(menu).toHaveBeenCalledTimes(1);
    expect(displays).toHaveBeenCalledTimes(1);
    expect(outputShortcut).toHaveBeenCalledTimes(1);
  });

  it.each([
    [NDI_FRAME_TRANSPORT_PORT_CHANNEL, NDI_FRAME_TRANSPORT_WINDOW_MESSAGE, NDI_FRAME_TRANSPORT_VERSION],
    [NDI_AUDIO_TRANSPORT_PORT_CHANNEL, NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE, NDI_AUDIO_TRANSPORT_VERSION],
  ])('forwards only a valid single transport port on %s', (channel, type, version) => {
    const port = { close: vi.fn() };
    const extra = { close: vi.fn() };
    const announcement = { type, version, name: 'audience' };
    emit(channel, [], announcement);
    emit(channel, [port], { ...announcement, name: 'unknown' });
    expect(port.close).toHaveBeenCalledOnce();
    emit(channel, [port, extra], announcement);
    expect(port.close).toHaveBeenCalledTimes(2);
    expect(extra.close).toHaveBeenCalledOnce();
    emit(channel, [port], announcement);
    expect(fake.post).toHaveBeenCalledWith(announcement, '*', [port]);
  });
});
