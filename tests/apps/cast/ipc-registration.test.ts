import { createIpcWindow, electronHarness, invokeIpc, resetIpcHarness, sendIpc } from './fixtures/ipc-harness';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AppSnapshot, IPC, MEDIA_DERIVATIVE_EVENTS, MEDIA_LIBRARY_EVENTS, PERSISTENCE_CHANNELS, PERSISTENCE_EVENTS, RPC_CHANNEL_NAMES, SNAPSHOT_TABLE_KEYS } from '@lumacast/protocol';
import { PATH_GRANT_CHANNELS, PROJECT_CHANNELS, RECOVERY_CHANNELS, SESSION_CHANNELS } from '../../../apps/cast/main/bridge-channels';
import { disposeIpcHandlers, fetchSessionMedia, registerIpcHandlers } from '../../../apps/cast/main/ipc';
import { WindowProjects } from '../../../apps/cast/main/session/project/window-projects';
import { workbenchReloadHandlers } from '../../../apps/cast/main/stream/workbench-reload';

const services = vi.hoisted(() => ({
  saveThumbnails: vi.fn(),
  coordinate: vi.fn((repo: unknown) => repo),
  adopt: vi.fn(async (_repo: unknown, _options: { onProgress: (p: unknown) => void; isCancelled: () => boolean }) => {}),
  schedule: vi.fn(),
  attach: vi.fn((result: unknown) => result),
  startSessions: vi.fn(),
  derivativeProgress: null as ((p: unknown) => void) | null,
}));
vi.mock('../../../apps/cast/main/media-library', () => ({
  MediaLibraryService: class {
    coordinateRepository = services.coordinate;
    adoptExistingAssets = services.adopt;
  },
}));
vi.mock('../../../apps/cast/main/media-derivatives', async () => ({
  ...await import('../../../apps/cast/main/media-derivatives/constants'),
  ...await import('../../../apps/cast/main/media-derivatives/image-probe'),
  MediaDerivativeService: class {
    attachToResult = services.attach;
    scheduleBatch = services.schedule;
    unfinished = async (assets: Array<{ id: string }>) => assets.map((asset) => asset.id);
    flush = services.saveThumbnails;
    onProgress = (callback: (p: unknown) => void) => { services.derivativeProgress = callback; return () => {}; };
  },
}));
vi.mock('../../../packages/agent-host/src/agent-runtime', () => ({
  AgentRuntime: class { stopAll = vi.fn(); },
}));
vi.mock('../../../apps/cast/main/session/project/start-sessions', () => ({ startSessions: services.startSessions }));
vi.mock('../../../apps/cast/main/mcp/mcp-service-proxy', () => ({
  McpService: class {
    onStatus = vi.fn();
    stop = vi.fn(async () => {});
  },
}));

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cast-ipc-registration-'));
  electronHarness.electron.app.getPath.mockReturnValue(directory);
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetIpcHarness();
});
afterEach(async () => {
  await disposeIpcHandlers();
  resetIpcHarness();
  services.derivativeProgress = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function setup(options: Parameters<typeof registerIpcHandlers>[3] = {}) {
  const appWindow = createIpcWindow();
  let window: typeof appWindow.window | null = appWindow.window;
  const snapshot = Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, []])) as unknown as AppSnapshot;
  const repo = { getSnapshot: vi.fn(async () => snapshot), getMediaAssets: vi.fn(async (): Promise<unknown[]> => []) };
  const ndi = {
    onFrameReleased: vi.fn(), onOutputStateChanged: vi.fn(), onDiagnosticsChanged: vi.fn(),
  };
  registerIpcHandlers(repo as never, ndi as never, () => window as never, options);
  return { ...appWindow, repo, ndi, snapshot, setWindow: (next: typeof appWindow.window | null) => { window = next; } };
}

describe('IPC registration and lifecycle', () => {
  it('registers every RPC exactly once and routes snapshot heartbeats through completion', async () => {
    vi.useFakeTimers();
    const progress = vi.fn();
    const { event, repo, snapshot } = setup({ onPersistenceProgress: progress });
    expect(electronHarness.handles.size).toBe(RPC_CHANNEL_NAMES.length + 2);
    for (const name of RPC_CHANNEL_NAMES) expect(electronHarness.handles.has(IPC[name])).toBe(true);
    let resolveSnapshot: (value: AppSnapshot) => void = () => {};
    repo.getSnapshot.mockImplementationOnce(() => new Promise<AppSnapshot>((resolve) => { resolveSnapshot = resolve; }));
    const pending = invokeIpc(IPC.getSnapshot, event);
    expect(progress).toHaveBeenCalledWith({ operation: 'getSnapshot', phase: 'running', completed: 0, total: 1 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(progress).toHaveBeenCalledTimes(2);
    resolveSnapshot(snapshot);
    await expect(pending).resolves.toEqual(snapshot);
    await expect(invokeIpc(PROJECT_CHANNELS.readText, event)).resolves.toBe(JSON.stringify(snapshot));
    expect(progress).toHaveBeenLastCalledWith({ operation: 'getSnapshot', phase: 'complete', completed: 1, total: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('serves sessions and files from other machines until the app closes', async () => {
    const answer = new Response('bytes');
    const service = { getState: vi.fn(() => ({ phase: 'active' })), replay: vi.fn(), fetchMedia: vi.fn(async () => answer) };
    const dispose = vi.fn(async () => {});
    services.startSessions.mockReturnValue({ service, dispose });
    const ask = { method: 'GET', range: null } as const;
    await expect(fetchSessionMedia('file', ask)).resolves.toBeNull();
    const session = { openDatabase: vi.fn(), isBroadcasting: () => false, onFollowHost: vi.fn() };
    const { event } = setup({ session });
    expect(services.startSessions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...session, userDataPath: directory }));
    await expect(invokeIpc(IPC.sessionGetState, event)).resolves.toEqual({ phase: 'active' });
    await expect(fetchSessionMedia('file', ask)).resolves.toBe(answer);
    expect(services.saveThumbnails).not.toHaveBeenCalled();
    await disposeIpcHandlers();
    expect(dispose).toHaveBeenCalledOnce();
    expect(services.saveThumbnails).toHaveBeenCalledOnce();
    await expect(fetchSessionMedia('file', ask)).resolves.toBeNull();
  });

  it('takes the answer to a change of project only from its own window', async () => {
    const answer = vi.spyOn(WindowProjects.prototype, 'answer');
    setup();
    expect(() => sendIpc(SESSION_CHANNELS.projectChangeHeard, {}, 1)).toThrow('Missing listener');
    await disposeIpcHandlers();
    resetIpcHarness();

    services.startSessions.mockReturnValue({ service: { fetchMedia: vi.fn() }, dispose: vi.fn(async () => {}) });
    const { event, sender } = setup({ session: { openDatabase: vi.fn(), isBroadcasting: () => false, onFollowHost: vi.fn() } });
    sendIpc(SESSION_CHANNELS.projectChangeHeard, { sender, senderFrame: { url: 'http://127.0.0.1:5173/' } }, 1);
    sendIpc(SESSION_CHANNELS.projectChangeHeard, createIpcWindow('https://example.com/').event, 1);
    expect(answer).not.toHaveBeenCalled();
    sendIpc(SESSION_CHANNELS.projectChangeHeard, event, 1);
    expect(answer).toHaveBeenCalledExactlyOnceWith(sender, 1);
  });

  it('clears heartbeat on failure and isolates progress callback errors', async () => {
    vi.useFakeTimers();
    const { event, repo } = setup({ onPersistenceProgress: () => { throw new Error('observer failed'); } });
    repo.getSnapshot.mockRejectedValueOnce(new Error('database failed'));
    await expect(invokeIpc(IPC.getSnapshot, event)).rejects.toThrow('database failed');
    expect(vi.getTimerCount()).toBe(0);
    await expect(invokeIpc(IPC.getSnapshot, event)).resolves.toBeDefined();
  });

  it('subscribes once, forwards progress and backfills after adoption', async () => {
    const latest = { operation: 'getSnapshot', phase: 'running', completed: 0, total: 1 } as const;
    services.adopt.mockImplementationOnce(async (_repo, options) => {
      expect(options.isCancelled()).toBe(false);
      options.onProgress({ completed: 2 });
    });
    const { event, sender, repo } = setup({ getLatestPersistenceProgress: () => latest });
    repo.getMediaAssets.mockResolvedValueOnce([{ id: 'asset' }]);
    sendIpc(PERSISTENCE_CHANNELS.subscribe, event);
    sendIpc(PERSISTENCE_CHANNELS.subscribe, event);
    await vi.waitFor(() => expect(services.schedule).toHaveBeenCalledWith(['asset']));
    // The project itself is a large read, and the window is waiting for its own.
    expect(repo.getSnapshot).not.toHaveBeenCalled();
    expect(services.adopt).toHaveBeenCalledOnce();
    expect(repo.getMediaAssets).toHaveBeenCalledOnce();
    expect(sender.send).toHaveBeenCalledWith(PERSISTENCE_EVENTS.progress, latest);
    expect(sender.send).toHaveBeenCalledWith(MEDIA_LIBRARY_EVENTS.progress, { completed: 2 });
    services.derivativeProgress?.({ completed: 3 });
    expect(sender.send).toHaveBeenCalledWith(MEDIA_DERIVATIVE_EVENTS.progress, { completed: 3 });
    expect(services.attach).toHaveBeenCalledWith({ completed: 3 });
    sendIpc(PERSISTENCE_CHANNELS.subscribe, { ...event, senderFrame: null });
    expect(services.adopt).toHaveBeenCalledOnce();
  });

  it('stops background work when the window closes and tolerates adoption and backfill failures', async () => {
    const { event, sender, repo, setWindow } = setup();
    let finishAdoption: () => void = () => {};
    services.adopt.mockImplementationOnce((_repo, options) => new Promise((resolve) => {
      finishAdoption = () => {
        expect(options.isCancelled()).toBe(true);
        options.onProgress({ completed: 1 });
        resolve();
      };
    }));
    sendIpc(PERSISTENCE_CHANNELS.subscribe, event);
    setWindow(null);
    finishAdoption();
    await Promise.resolve();
    expect(repo.getMediaAssets).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
    services.derivativeProgress?.({ completed: 1 });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('continues backfill after adoption fails and contains a backfill failure', async () => {
    services.adopt.mockRejectedValueOnce(new Error('adoption failed'));
    const { event, repo } = setup();
    repo.getMediaAssets.mockRejectedValueOnce(new Error('read failed'));
    sendIpc(PERSISTENCE_CHANNELS.subscribe, event);
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('[MediaDerivatives] Background startup backfill failed', expect.any(Error)));
    expect(console.error).toHaveBeenCalledWith('[MediaLibrary] Background adoption pass failed', expect.any(Error));
    expect(services.schedule).not.toHaveBeenCalled();
  });

  it('uses the sender window for dialogs, sanitizes names and grants only chosen paths', async () => {
    const { event, window } = setup();
    const dialog = electronHarness.electron.dialog;
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '/exports/Show' });
    await expect(invokeIpc(IPC.chooseBundleExportPath, event, '  Show:/name?  ')).resolves.toBe('/exports/Show.cst');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(window, expect.objectContaining({ defaultPath: 'Show name.cst' }));
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await expect(invokeIpc(IPC.chooseBundleExportPath, event, '   ')).resolves.toBeNull();
    expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ defaultPath: 'cast-deck.cst' }));
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '/exports/Show.CST' });
    await expect(invokeIpc(IPC.chooseBundleExportPath, event, 'Show')).resolves.toBe('/exports/Show.CST');
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(invokeIpc(IPC.chooseBundleImportPath, event)).resolves.toBeNull();
    expect(dialog.showOpenDialog).toHaveBeenCalledWith(window, expect.objectContaining({ properties: ['openFile'] }));
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await invokeIpc(IPC.exportTextFile, event, { suggestedName: ' /:* ', extension: 'txt', filterName: 'Text', text: 'hello' });
    expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ defaultPath: 'export.txt' }));
  });

  it('routes recovery reload through the live workbench gate and falls back for missing dialog windows', async () => {
    const { event, window, setWindow } = setup();
    const reload = vi.fn(async () => {});
    workbenchReloadHandlers.set(window as never, reload);
    sendIpc(RECOVERY_CHANNELS.reloadRenderer, event);
    expect(reload).toHaveBeenCalledOnce();
    window.isDestroyed.mockReturnValue(true);
    sendIpc(RECOVERY_CHANNELS.reloadRenderer, event);
    expect(reload).toHaveBeenCalledOnce();
    window.isDestroyed.mockReturnValue(false);
    setWindow(null);
    sendIpc(RECOVERY_CHANNELS.reloadRenderer, event);
    expect(reload).toHaveBeenCalledOnce();
    electronHarness.electron.BrowserWindow.fromWebContents.mockReturnValueOnce(window).mockReturnValueOnce(null);
    electronHarness.electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(invokeIpc(IPC.chooseBundleImportPath, event)).resolves.toBeNull();
    expect(electronHarness.electron.dialog.showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ properties: ['openFile'] }));
    electronHarness.electron.BrowserWindow.fromWebContents.mockReturnValueOnce(window).mockReturnValueOnce(null);
    electronHarness.electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
    await expect(invokeIpc(IPC.chooseBundleExportPath, event, 'Show')).resolves.toBeNull();
    expect(electronHarness.electron.dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'Show.cst' }));
    sendIpc(PATH_GRANT_CHANNELS.grantDroppedPath, event, '/picked/show.cst');
    await expect(invokeIpc(RECOVERY_CHANNELS.takeRecoveryInfo, event)).resolves.toEqual({ recovered: false, liveState: null });
    workbenchReloadHandlers.delete(window as never);
  });
});
