// Exercise the actual main entry point. Electron and utility processes stay
// in memory. Recovery, IPC trust decisions, unload and quit gates are real.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultNdiOutputConfigs, PERSISTENCE_EVENTS } from '@lumacast/protocol';
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { registerIpcHandlers } from '../../../apps/cast/main/ipc';
import type { PersistenceHostTransport } from '../../../apps/cast/main/persistence/persistence-service-proxy';
import type { PersistenceHostCommand, PersistenceHostEvent } from '../../../apps/cast/main/persistence/persistence-protocol';

class WindowStub extends EventEmitter {
  constructor(readonly options: BrowserWindowConstructorOptions) { super(); }
  destroyed = false;
  isDestroyed = () => this.destroyed;
  setTitle = vi.fn();
  setMenuBarVisibility = vi.fn();
  setTitleBarOverlay = vi.fn();
  loadURL = vi.fn(async (_url: string) => {});
  loadFile = vi.fn(async (_filename: string) => {});
  show = vi.fn();
  hide = vi.fn();
  close = vi.fn();
  webContents = Object.assign(new EventEmitter(), {
    isDestroyed: this.isDestroyed, send: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    reload: vi.fn(), reloadIgnoringCache: vi.fn(), forcefullyCrashRenderer: vi.fn(),
    setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => { action: string }) => void>(),
  });
}

const event = () => ({ preventDefault: vi.fn() });
const tick = () => vi.advanceTimersByTimeAsync(0);
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), 'cast-lifecycle-'));
  vi.useFakeTimers();
  vi.resetModules();
  for (const key of ['log', 'warn', 'error'] as const) vi.spyOn(console, key).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

async function start(options: {
  platform?: NodeJS.Platform; packaged?: boolean; devServer?: boolean; failNdi?: boolean;
  notReady?: boolean; failStartup?: boolean; failLoad?: boolean; inaccessibleDocuments?: boolean;
} = {}) {
  const events = new EventEmitter();
  const exit = vi.fn();
  // Never install a listener on the test runner process or call its exit().
  vi.stubGlobal('process', Object.create(process, {
    platform: { value: options.platform ?? 'darwin' },
    argv: { value: ['electron', 'cast', '--user-data-dir=ignored', '--user-data-dir=' + directory] },
    on: { value: events.on.bind(events) }, exit: { value: exit },
    resourcesPath: { value: directory }, exitCode: { value: 0, writable: true },
  }));
  const origin = 'http://localhost:5197/';
  vi.stubEnv('ELECTRON_RENDERER_URL', options.devServer ? origin : '');
  vi.stubEnv('LUMACAST_DOCUMENTS_DIR', directory);
  if (options.inaccessibleDocuments) writeFileSync(path.join(directory, 'LumaCast'), 'occupied');

  const windows: WindowStub[] = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: !!options.packaged, isReady: () => !options.notReady,
    setName: vi.fn(), setPath: vi.fn(), getPath: () => directory, getAppMetrics: () => [], getVersion: () => '1.0.0',
    setAboutPanelOptions: vi.fn(), setAppUserModelId: vi.fn(), dock: { setIcon: vi.fn() },
    whenReady: async () => { if (options.failStartup) throw new Error('startup'); },
    quit: vi.fn(), exit: vi.fn(),
  });
  const dialog = { showErrorBox: vi.fn(), showMessageBox: vi.fn(async () => ({ response: 0 })) };
  const nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
  const protocol = {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn<(scheme: string, handler: (request: Request) => Response | Promise<Response>) => void>(),
  };
  const session = {
    setDisplayMediaRequestHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
  };
  const shell = { openExternal: vi.fn(async (_url: string) => {}) };
  const globalShortcut = { register: vi.fn(() => true), unregister: vi.fn() };
  const ipcMain = { handle: vi.fn(), removeHandler: vi.fn() };
  const powerSaveBlocker = { start: () => 1, stop: vi.fn() };
  vi.doMock('electron', () => ({
    app, dialog, protocol, shell, globalShortcut, ipcMain, nativeTheme, powerSaveBlocker, session: { defaultSession: session },
    nativeImage: { createFromPath: (name: string) => name }, Menu: { setApplicationMenu: vi.fn() },
    BrowserWindow: class extends WindowStub {
      static getAllWindows() { return windows; }
      constructor(config: BrowserWindowConstructorOptions) {
        super(config);
        if (options.failLoad) this.loadFile.mockRejectedValueOnce(new Error('navigation cancelled'));
        windows.push(this);
      }
    },
  }));
  const stream = {
    started: false, attachWindow: vi.fn(), permissions: { request: () => false, check: () => false },
    registerMediaProtocol: vi.fn(), displayMediaHandler: vi.fn(), recordingDirectory: () => directory,
    windowOpenPolicy: vi.fn(() => ({ action: 'deny' })), isHelperWindow: vi.fn(() => false),
    flush: vi.fn(async () => {}), resume: vi.fn(), confirmQuit: vi.fn(async () => true),
    confirmReload: vi.fn(async () => true), prepareForTermination: vi.fn(),
    teardown: vi.fn(async () => {}), killAll: vi.fn(), unregister: vi.fn(),
    setShortcutCapture: vi.fn(), liveActivity: () => ({ streamOutputs: 0, recordings: 0 }),
  };
  const displays = {
    start: vi.fn(), stop: vi.fn(), attachWindow: vi.fn(),
    windowOpenPolicy: vi.fn<() => { action: string } | null>(() => null),
  };
  const registerStart = vi.fn((_host: unknown, _getWindow: () => unknown) => vi.fn());
  vi.doMock('@lumacast/stream-host', async () => ({
    STREAM_HOST_SCHEMES: [{ scheme: 'stream-media' }],
    ...await import('../../../packages/stream-host/src/unload-gate'),
  }));
  const streamFactory = vi.fn((_options: { getWindow(): unknown }) => stream);
  const displayFactory = vi.fn((_getWindow: () => unknown) => displays);
  vi.doMock('../../../apps/cast/main/stream/stream-runtime', () => ({
    createCastStreamHost: streamFactory, registerStreamStartHandler: registerStart,
  }));
  vi.doMock('../../../apps/cast/main/output-displays', () => ({ createOutputDisplays: displayFactory }));
  vi.doMock('../../../apps/cast/main/logger', () => ({ initializeLogger: vi.fn(), getLogFilePath: () => null }));
  vi.doMock('../../../apps/cast/main/application-menu', () => ({ createApplicationMenu: vi.fn() }));
  const register = vi.fn<typeof registerIpcHandlers>();
  const dispose = vi.fn(async () => {});
  vi.doMock('../../../apps/cast/main/ipc', () => ({
    registerIpcHandlers: register, disposeIpcHandlers: dispose, fetchSessionMedia: async () => null,
  }));
  const ndi = {
    destroy: vi.fn(), setOutputEnabled: vi.fn(), getOutputState: () => ({ audience: true, stage: false }),
    createFrameTransport: vi.fn(), createAudioTransport: vi.fn(),
  };
  let invalidate!: () => void;
  const gpu = { stop: vi.fn(async () => {}), invalidate: vi.fn(), publish: vi.fn() };
  vi.doMock('../../../apps/cast/main/ndi/ndi-service-proxy', () => ({
    NdiServiceProxy: class {
      constructor(config: { onOutputConfigsChanged: () => void }) {
        if (options.failNdi) throw new Error('NDI missing');
        invalidate = config.onOutputConfigsChanged;
        Object.assign(this, ndi);
      }
    },
  }));
  vi.doMock('../../../apps/cast/main/ndi/ndi-gpu-output', () => ({
    NdiGpuOutput: class { constructor() { Object.assign(this, gpu); } },
  }));
  let receive!: (event: PersistenceHostEvent) => void;
  let hostExit!: (code: number) => void;
  const transport = {
    onMessage: (cb) => { receive = cb; return vi.fn(); },
    onExit: (cb) => { hostExit = cb; return vi.fn(); },
    postMessage: vi.fn<(command: PersistenceHostCommand) => void>(), kill: vi.fn(),
  } satisfies PersistenceHostTransport;
  vi.doMock('../../../apps/cast/main/persistence/utility-process-transport', () => ({
    forkPersistenceHost: () => transport,
  }));
  await import('../../../apps/cast/main');
  await tick();
  if (!options.failStartup) {
    expect(register).toHaveBeenCalledOnce();
    receive({ type: 'ready' });
    // The project is read before the window asks for it.
    const early = transport.postMessage.mock.lastCall![0];
    if (early.type !== 'call' || early.method !== 'getSnapshot') throw new Error('Expected the project to be read at once');
    receive({ type: 'result', requestId: early.requestId, result: {} });
  }
  const [repository, service, getWindow, ipc] = register.mock.calls[0] ?? [];
  return {
    app, dialog, displays, events, exit, gpu, invalidate, ipc: ipc!, ndi, nativeTheme,
    origin, protocol, repository, service, getWindow, shell, session, stream, transport, windows,
    dispose, registerStart, streamFactory, displayFactory, win: windows[0], receive, hostExit,
  };
}

it('wires the secure window, stream and media services before showing the first frame', async () => {
  const { app, win, stream, session, protocol, displays, nativeTheme, transport, getWindow, ipc, registerStart } = await start();
  expect(app.setPath).toHaveBeenCalledWith('userData', directory);
  expect(transport.postMessage).toHaveBeenCalledWith({
    type: 'initialize', options: expect.objectContaining({ dbPath: path.join(directory, 'lumacast.sqlite') }),
  });
  expect(win.options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false });
  expect(win.loadFile).toHaveBeenCalledWith(expect.stringContaining('index.html'));
  // The loading screen's background, so the window opens in one colour.
  expect(win.options.backgroundColor).toBe('#171717');
  expect(win.show).not.toHaveBeenCalled();
  expect(getWindow()).toBe(win);
  expect(registerStart.mock.calls[0][1]()).toBe(win);
  expect(ipc.getRecordingDirectory?.()).toBe(directory);
  expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith([
    expect.objectContaining({ scheme: 'cast-media' }), { scheme: 'stream-media' },
  ]);
  expect(stream.attachWindow).toHaveBeenCalledWith(win);
  expect(displays.attachWindow).toHaveBeenCalledWith(win);
  expect(session.setDisplayMediaRequestHandler).toHaveBeenCalledWith(stream.displayMediaHandler);
  const callback = vi.fn();
  session.setPermissionRequestHandler.mock.calls[0][0](win.webContents, 'camera', callback, { requestingUrl: 'file:///test', isMainFrame: true });
  expect(callback).toHaveBeenCalledWith(false);
  expect(app.dock.setIcon).toHaveBeenCalledOnce();
  win.emit('ready-to-show');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(win.show).toHaveBeenCalledOnce();
  win.emit('closed');
  expect(nativeTheme.listenerCount('updated')).toBe(0);
  expect(getWindow()).toBeNull();
});

it('uses only the local build when packaged and shows even if readiness is never signalled', async () => {
  const { win, app, nativeTheme } = await start({ platform: 'win32', packaged: true, devServer: true });
  expect(win.loadURL).not.toHaveBeenCalled();
  expect(win.loadFile).toHaveBeenCalledOnce();
  expect(win.setMenuBarVisibility).toHaveBeenCalledWith(false);
  expect(app.setAppUserModelId).toHaveBeenCalledOnce();
  expect(win.options.icon).toBe(path.join(directory, 'icon.ico'));
  expect(win.options.titleBarOverlay).toMatchObject({ height: 36, color: '#171717' });
  // The renderer resolves the app theme. An OS change must not overwrite it.
  nativeTheme.emit('updated');
  expect(win.setTitleBarOverlay).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(win.show).toHaveBeenCalledOnce();
  win.emit('closed');
  await tick();
  expect(app.quit).toHaveBeenCalledOnce();
});

it('allows development navigation locally and delegates approved windows in priority order', async () => {
  const { win, app, stream, displays, shell, origin } = await start({ platform: 'linux', devServer: true });
  expect(win.setMenuBarVisibility).toHaveBeenCalledWith(false);
  expect(win.options.titleBarOverlay).toMatchObject({ height: 36 });
  expect(win.loadURL).toHaveBeenCalledWith(origin);
  expect(app.setAboutPanelOptions).toHaveBeenCalledWith(expect.objectContaining({ iconPath: expect.stringContaining('icon.png') }));
  const navigation = event();
  win.webContents.emit('will-navigate', navigation, origin + 'show');
  expect(navigation.preventDefault).not.toHaveBeenCalled();
  win.webContents.emit('will-navigate', navigation, 'file:///private/library');
  expect(navigation.preventDefault).toHaveBeenCalledOnce();
  const open = win.webContents.setWindowOpenHandler.mock.calls[0][0];
  displays.windowOpenPolicy.mockReturnValueOnce({ action: 'allow' });
  expect(open({ url: 'about:blank' })).toEqual({ action: 'allow' });
  expect(stream.windowOpenPolicy).not.toHaveBeenCalled();
  stream.windowOpenPolicy.mockReturnValueOnce({ action: 'allow' });
  expect(open({ url: 'about:blank' })).toEqual({ action: 'allow' });
  expect(open({ url: 'https://untrusted.test/private/library' })).toEqual({ action: 'deny' });
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private/library');
  expect(open({ url: 'https://ndi.video/' })).toEqual({ action: 'deny' });
  expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://ndi.video/');
  app.emit('window-all-closed');
  expect(app.quit).toHaveBeenCalledOnce();
});

it('contains a failed OS browser launch without disclosing the URL or quitting Cast', async () => {
  const { win, app, shell } = await start();
  const open = win.webContents.setWindowOpenHandler.mock.calls[0][0];
  shell.openExternal.mockRejectedValueOnce(new Error('could not launch /private/library'));
  expect(open({ url: 'https://ndi.video/private/library' })).toEqual({ action: 'deny' });
  await tick();
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('external'), expect.anything());
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('private/library');
  expect(app.quit).not.toHaveBeenCalled();
});

it('keeps failed main-frame loads visible and avoids logging private paths', async () => {
  const { win } = await start();
  const fail = (main: boolean) => win.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///private/library', main);
  fail(false);
  expect(win.show).not.toHaveBeenCalled();
  fail(true);
  expect(win.show).toHaveBeenCalledOnce();
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private/library');
  win.webContents.emit('preload-error', {}, 'preload.js', new Error('bridge failed'));
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('preload-error'), expect.objectContaining({ message: 'bridge failed' }));
  win.webContents.emit('console-message', { message: 'render failure', level: 3, lineNumber: 10, sourceId: 'renderer.js' });
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('render failure'));
});

it('serves only granted media and reports when an authorized local file disappears', async () => {
  const { protocol } = await start();
  const { maskManagedMediaSource } = await import('../../../apps/cast/main/media-capability');
  const handle = protocol.handle.mock.calls[0][1];
  const file = path.join(directory, 'cover.png');
  writeFileSync(file, 'cover');
  const src = maskManagedMediaSource(file, 'image');
  expect((await handle(new Request('cast-media://local/private/file.png'))).status).toBe(403);
  const request = () => new Request(src, { referrer: '', headers: { Range: 'bytes=0-4' } });
  expect((await handle(new Request(src, { referrer: '', method: 'HEAD' }))).status).toBe(200);
  const response = await handle(request());
  expect(response.status).toBe(206);
  expect(await response.text()).toBe('cover');
  rmSync(file);
  expect((await handle(request())).status).toBe(404);
});

it('keeps the latest persistence progress across failed notifications and absent windows', async () => {
  const { ipc, win, receive } = await start();
  expect(ipc.getLatestPersistenceProgress?.()).toBeNull();
  const progress = { operation: 'getSnapshot', phase: 'read' } as const;
  receive({ type: 'progress', progress, requestId: 7 });
  expect(win.webContents.send).toHaveBeenCalledWith(PERSISTENCE_EVENTS.progress, progress);
  win.webContents.send.mockImplementationOnce(() => { throw new Error('page gone'); });
  ipc.onPersistenceProgress?.({ ...progress, completed: 2 });
  expect(ipc.getLatestPersistenceProgress?.()).toEqual({ ...progress, completed: 2 });
  win.emit('closed');
  receive({ type: 'progress', progress: { ...progress, completed: 3 } });
  expect(win.webContents.send).toHaveBeenCalledTimes(2);
  expect(ipc.getLatestPersistenceProgress?.()).toEqual({ ...progress, completed: 3 });
});

it('routes audio and video to NDI and invalidates GPU output on configuration changes', async () => {
  const { ipc, gpu, ndi, invalidate } = await start();
  ndi.createFrameTransport.mockReturnValue('video');
  ndi.createAudioTransport.mockReturnValue('audio');
  expect(ipc.createNdiFrameTransport?.('audience')).toBe('video');
  expect(ipc.createNdiAudioTransport?.('stage')).toBe('audio');
  expect(ndi.createFrameTransport).toHaveBeenCalledWith('audience');
  expect(ndi.createAudioTransport).toHaveBeenCalledWith('stage');
  const configs = createDefaultNdiOutputConfigs();
  configs.stage.senderName = 'Replacement stage';
  ipc.saveNdiOutputConfigs?.(configs);
  const { NdiConfigStore } = await import('@lumacast/engine');
  expect(new NdiConfigStore(directory).load().stage.senderName).toBe('Replacement stage');
  invalidate();
  expect(gpu.invalidate).toHaveBeenCalledOnce();
  const scene = { name: 'stage', revisionId: 'rev-1' } as Parameters<NonNullable<typeof ipc.publishNdiGpuScene>>[0];
  ipc.publishNdiGpuScene?.(scene);
  expect(gpu.publish).toHaveBeenCalledWith(scene);
});

it('retains a usable workbench when NDI or the documents folder cannot be initialized', async () => {
  const { win, ipc, service, gpu } = await start({ failNdi: true, inaccessibleDocuments: true });
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('mkdir failed'), expect.anything());
  expect(ipc.createNdiFrameTransport?.('audience')).toBeNull();
  expect(ipc.createNdiAudioTransport?.('stage')).toBeNull();
  expect(service.getOutputState().audience).toBe(false);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await tick();
  expect(gpu.stop).not.toHaveBeenCalled();
  expect(win.webContents.reload).toHaveBeenCalledOnce();
});

it('blacks out NDI before recovery, restores the live slide once and prompts if the renderer crashes again', async () => {
  const { ipc, win, gpu, ndi, app, dialog } = await start();
  const live = { itemRef: { type: 'lyric', id: 'song' }, playlistEntryId: 'row', slideId: 'verse' };
  ipc.recoveryState!.reportLiveState(live);
  const crash = () => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  crash();
  await tick();
  expect(gpu.stop).toHaveBeenCalledBefore(ndi.setOutputEnabled);
  expect(ndi.setOutputEnabled).toHaveBeenCalledExactlyOnceWith('audience', false);
  expect(ndi.setOutputEnabled).toHaveBeenCalledBefore(win.webContents.reload);
  expect(ipc.recoveryState!.takeRecoveryInfo()).toEqual({ recovered: true, liveState: live });
  expect(ipc.recoveryState!.takeRecoveryInfo()).toEqual({ recovered: false, liveState: null });
  dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
  crash();
  await tick();
  expect(dialog.showMessageBox).toHaveBeenCalledWith(win, expect.objectContaining({ buttons: ['Reload', 'Quit'] }));
  expect(win.webContents.reload).toHaveBeenCalledOnce();
  expect(app.quit).toHaveBeenCalledOnce();
});

it('cancels a resolved hang and bounds the blackout wait for a persistent hang', async () => {
  const { win, gpu } = await start();
  win.emit('unresponsive');
  await vi.advanceTimersByTimeAsync(14_999);
  win.emit('responsive');
  await vi.advanceTimersByTimeAsync(15_000);
  expect(win.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  win.emit('unresponsive');
  await vi.advanceTimersByTimeAsync(15_000);
  expect(win.webContents.forcefullyCrashRenderer).toHaveBeenCalledOnce();
  gpu.stop.mockReturnValueOnce(new Promise(() => {}));
  win.webContents.emit('render-process-gone', {}, { reason: 'killed' });
  await vi.advanceTimersByTimeAsync(2_999);
  expect(win.webContents.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(win.webContents.reload).toHaveBeenCalledOnce();
});

it('preserves live outputs on cancelled or unsaved reload and retries after a GPU failure', async () => {
  const { ipc, win, stream, gpu, dialog } = await start();
  const { workbenchReloadHandlers } = await import('../../../apps/cast/main/stream/workbench-reload');
  const reload = workbenchReloadHandlers.get(win as unknown as BrowserWindow)!;
  stream.started = true;
  stream.confirmReload.mockResolvedValueOnce(false);
  await reload();
  expect(stream.flush).not.toHaveBeenCalled();
  stream.flush.mockRejectedValueOnce(new Error('disk full'));
  await reload();
  expect(dialog.showErrorBox).toHaveBeenCalledWith(expect.stringContaining('save Stream'), 'disk full');
  expect(gpu.stop).not.toHaveBeenCalled();
  expect(win.webContents.reload).not.toHaveBeenCalled();
  expect(ipc.recoveryState!.takeRecoveryInfo().recovered).toBe(false);
  gpu.stop.mockRejectedValueOnce(new Error('lost GPU'));
  await reload(true);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('blackout failed'), expect.any(Error));
  expect(win.webContents.reloadIgnoringCache).toHaveBeenCalledOnce();
  expect(ipc.recoveryState!.takeRecoveryInfo().recovered).toBe(true);
  const unload = event();
  win.webContents.emit('will-prevent-unload', unload);
  expect(unload.preventDefault).toHaveBeenCalledOnce();
});

it('deduplicates live close attempts, requires explicit discard and reports teardown errors', async () => {
  const { stream, win, dialog, gpu } = await start();
  const request = event();
  stream.started = true;
  stream.flush.mockRejectedValue(new Error('disk full'));
  win.emit('close', request);
  win.emit('close', request);
  await tick();
  expect(request.preventDefault).toHaveBeenCalledTimes(2);
  expect(stream.confirmQuit).toHaveBeenCalledOnce();
  expect(dialog.showMessageBox).toHaveBeenCalledWith(win, expect.objectContaining({
    buttons: ['Cancel', 'Continue Without Saving'], cancelId: 0, detail: expect.stringContaining('disk full'),
  }));
  expect(stream.teardown).not.toHaveBeenCalled();
  expect(gpu.stop).not.toHaveBeenCalled();
  expect(win.close).not.toHaveBeenCalled();
  dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
  stream.teardown.mockRejectedValueOnce(new Error('recording failed'));
  win.emit('close', request);
  await tick();
  expect(stream.teardown).toHaveBeenCalledOnce();
  expect(dialog.showErrorBox).toHaveBeenCalledWith(expect.stringContaining('finish stopping Stream'), 'recording failed');
  expect(win.close).toHaveBeenCalledOnce();
  const approved = event();
  win.emit('close', approved);
  expect(approved.preventDefault).not.toHaveBeenCalled();
});

it('reopens only one workbench after a failed GPU shutdown on macOS', async () => {
  const { win, windows, gpu, app, getWindow, streamFactory, displayFactory } = await start();
  gpu.stop.mockRejectedValueOnce(new Error('device gone'));
  win.emit('closed');
  app.emit('window-all-closed');
  app.emit('activate');
  app.emit('activate');
  await tick();
  expect(app.quit).not.toHaveBeenCalled();
  expect(windows).toHaveLength(2);
  expect(getWindow()).toBe(windows[1]);
  expect(streamFactory.mock.calls[0][0].getWindow()).toBe(windows[1]);
  expect(displayFactory.mock.calls[0][0]()).toBe(windows[1]);
  app.emit('activate');
  await tick();
  expect(windows).toHaveLength(2);
});

it('protects pending database work on quit, even if IPC and NDI teardown fail', async () => {
  const { win, app, stream, transport, receive, repository, gpu, ndi, dispose, windows, displays, registerStart } = await start();
  const helper = new WindowStub({});
  windows.push(helper);
  stream.isHelperWindow.mockReturnValueOnce(false).mockReturnValueOnce(true);
  const pending = repository.updateSlideNotes({ slideId: 's1', notes: 'Final edit' });
  const call = transport.postMessage.mock.lastCall![0];
  if (call.type !== 'call') throw new Error('Expected a pending repository request');
  gpu.stop.mockRejectedValue(new Error('device lost'));
  dispose.mockRejectedValueOnce(new Error('agent shutdown failed'));
  const request = event();
  app.emit('before-quit', request);
  app.emit('before-quit', request);
  await tick();
  expect(request.preventDefault).toHaveBeenCalledTimes(2);
  expect(registerStart.mock.calls[0][1]()).toBeNull();
  expect(stream.teardown).toHaveBeenCalledBefore(dispose);
  expect(dispose).toHaveBeenCalledOnce();
  expect(ndi.destroy).toHaveBeenCalledOnce();
  expect(app.quit).not.toHaveBeenCalled();
  expect(transport.postMessage.mock.lastCall![0]).toBe(call);
  receive({ type: 'result', requestId: call.requestId, result: { version: 1 } });
  await expect(pending).resolves.toEqual({ version: 1 });
  await vi.advanceTimersByTimeAsync(20);
  const shutdown = transport.postMessage.mock.lastCall![0];
  if (shutdown.type !== 'shutdown') throw new Error('Expected a graceful persistence shutdown');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(win.hide).toHaveBeenCalledOnce();
  expect(helper.hide).not.toHaveBeenCalled();
  expect(app.quit).not.toHaveBeenCalled();
  receive({ type: 'closed', requestId: shutdown.requestId });
  await tick();
  expect(app.quit).toHaveBeenCalledOnce();
  const approved = event();
  app.emit('before-quit', approved);
  expect(approved.preventDefault).not.toHaveBeenCalled();
  app.emit('will-quit');
  expect(displays.stop).toHaveBeenCalledOnce();
  expect(stream.unregister).toHaveBeenCalledOnce();
  expect(registerStart.mock.results[0].value).toHaveBeenCalledOnce();
});

it('prioritizes session termination over a live confirmation, even if the forced save fails', async () => {
  const { stream, app, events, win, dialog } = await start();
  stream.started = true;
  stream.confirmQuit.mockReturnValueOnce(new Promise(() => {}));
  app.emit('before-quit', event());
  expect(app.quit).not.toHaveBeenCalled();
  stream.flush.mockRejectedValueOnce(new Error('disk full'));
  const end = event();
  win.emit('query-session-end', end);
  events.emit('SIGTERM');
  await tick();
  expect(end.preventDefault).toHaveBeenCalledOnce();
  expect(stream.prepareForTermination).toHaveBeenCalledOnce();
  expect(stream.flush).toHaveBeenCalledOnce();
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(app.quit).toHaveBeenCalledOnce();
});

it('reports fatal library failure once, then exits if graceful quit stalls', async () => {
  const { hostExit, dialog, app, events } = await start();
  hostExit(42);
  events.emit('uncaughtException', new Error('secondary failure'));
  events.emit('unhandledRejection', new Error('another failure'));
  expect(dialog.showErrorBox).toHaveBeenCalledOnce();
  expect(app.quit).toHaveBeenCalledOnce();
  expect(app.exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(1);
});

it('skips blocking dialogs when the persistence host exits during process teardown', async () => {
  const { events, stream, dialog, hostExit, app } = await start();
  events.emit('exit');
  hostExit(1);
  expect(stream.killAll).toHaveBeenCalledOnce();
  expect(dialog.showErrorBox).not.toHaveBeenCalled();
  expect(app.quit).not.toHaveBeenCalled();
});

it('exits immediately when startup fails before Electron becomes ready', async () => {
  const { app, windows } = await start({ notReady: true, failStartup: true });
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(windows).toHaveLength(0);
});

it('shows a rejected window load once, even without a did-fail-load event', async () => {
  const { win, app } = await start({ failLoad: true });
  expect(win.show).toHaveBeenCalledOnce();
  win.emit('ready-to-show');
  expect(win.show).toHaveBeenCalledOnce();
  expect(app.quit).not.toHaveBeenCalled();
});

it('still requests permission to discard unsaved work when no window remains', async () => {
  const { app, win, stream, dialog } = await start();
  win.emit('closed');
  await tick();
  stream.started = true;
  stream.flush.mockRejectedValueOnce('unknown');
  app.emit('before-quit', event());
  await tick();
  expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.stringContaining('Stream work could not be saved'), cancelId: 0,
  }));
  expect(app.quit).not.toHaveBeenCalled();
});

it('reports a failed close and lets the operator try again', async () => {
  const { stream, win } = await start();
  stream.started = true;
  win.close.mockImplementationOnce(() => { throw new Error('close refused'); });
  win.emit('close', event());
  await tick();
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('close preparation failed'), expect.any(Error));
  const retry = event();
  win.emit('close', retry);
  expect(retry.preventDefault).not.toHaveBeenCalled();
});

it('handles a recovery prompt failure and allows a later explicit reload', async () => {
  const { win, dialog } = await start();
  const crash = async () => {
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    await tick();
  };
  await crash();
  dialog.showMessageBox.mockRejectedValueOnce(new Error('dialog closed'));
  await crash();
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('[renderer-recovery] failed'), expect.any(Error));
  await crash();
  expect(win.webContents.reload).toHaveBeenCalledTimes(2);
});

it('retains a nonzero exit when the library failure dialog and Electron exit both fail', async () => {
  const { dialog, app, exit, hostExit } = await start();
  dialog.showErrorBox.mockImplementationOnce(() => { throw new Error('no display'); });
  app.exit.mockImplementationOnce(() => { throw new Error('failed to exit'); });
  hostExit(1);
  expect(app.quit).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(process.exitCode).toBe(1);
});

it('finishes quit after reporting output termination and database shutdown failures', async () => {
  const { stream, app, dialog } = await start();
  const { PersistenceServiceProxy } = await import('../../../apps/cast/main/persistence/persistence-service-proxy');
  vi.spyOn(PersistenceServiceProxy.prototype, 'destroy').mockRejectedValueOnce(new Error('database closed'));
  stream.teardown.mockRejectedValueOnce('remux failure');
  app.emit('before-quit', event());
  await tick();
  expect(dialog.showErrorBox).toHaveBeenCalledWith(expect.stringContaining('finish stopping Stream'), expect.stringContaining('recording directory'));
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('persistence shutdown failure'), expect.any(Error));
  expect(app.quit).toHaveBeenCalledOnce();
});
