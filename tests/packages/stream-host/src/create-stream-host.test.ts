// @vitest-environment node
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, WebContents } from 'electron';

const electron = vi.hoisted(() => ({
  app: { getPath: vi.fn(() => '/videos'), isPackaged: false },
  BrowserWindow: class {},
  dialog: { showMessageBox: vi.fn() },
  ipcMain: { on: vi.fn(), removeListener: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  protocol: { handle: vi.fn() },
  shell: { openExternal: vi.fn() },
  globalShortcut: {}, safeStorage: {}, desktopCapturer: {}, session: {}, utilityProcess: {}, clipboard: {}, Menu: {}, webContents: {}, net: {}, nativeImage: {}, screen: {},
}));
vi.mock('electron', () => electron);
vi.mock('../../../../apps/stream/node_modules/electron/index.js', () => electron);

import { EMBEDDED_EXCLUDED_CHANNELS, STREAM_HOST_SCHEMES, createStreamHost, type StreamHostOptions, type StreamHostServices } from '../../../../packages/stream-host/src/create-stream-host';
import { resolveStreamHostResources } from '../../../../packages/stream-host/src/host-resources';
import { MEDIA_SCHEME } from '../../../../packages/stream-host/src/media-assets';
import { IPC_CHANNELS, PROJECTOR_WINDOW_NAMES } from '@lumacast/stream-model';

afterEach(() => vi.clearAllMocks());

const TRUSTED = 'app://workbench/index.html';
const isTrustedUrl = (url: string) => url === TRUSTED;

function fakeContents(id: number, url = TRUSTED) {
  return Object.assign(new EventEmitter(), { id, mainFrame: { url }, isDestroyed: () => false, isCrashed: () => false });
}

function fakeServices() {
  const capture = {
    authorizeEmptyMediaTypesPermissionRequest: vi.fn(() => false),
    isCaptureAuthorized: vi.fn(() => false),
    isAutomaticCaptureAuthorized: vi.fn(() => false),
    handleDisplayMediaRequest: vi.fn(),
  };
  const browserSources = { isAudioCaptureAuthorized: vi.fn(() => false), closeAll: vi.fn() };
  const services = {
    projectStore: { flush: vi.fn().mockResolvedValue(undefined) },
    recordingPreferences: { load: vi.fn().mockResolvedValue({ directory: '', filenameFormat: '' }), knownDirectory: null as string | null },
    capture,
    mediaAssets: { handler: vi.fn<() => () => Response | Promise<Response>>(() => () => new Response()) },
    streamOutput: { activeCount: 0, killAll: vi.fn(), stopAll: vi.fn().mockResolvedValue(undefined) },
    recordings: { activeCount: 0, closeAll: vi.fn().mockResolvedValue(undefined) },
    recordingRemuxer: { killAll: vi.fn() },
    youtubeLive: { stopAll: vi.fn().mockResolvedValue(undefined) },
    zoomStreaming: { isActive: false, stopAll: vi.fn() },
    browserSources,
    globalHotkeys: { unregisterAll: vi.fn() },
    applicationAudio: { stopAll: vi.fn() },
  };
  return services;
}
type FakeServices = ReturnType<typeof fakeServices>;

function fixture(overrides: Partial<StreamHostOptions> = {}) {
  const services = fakeServices();
  const contents = fakeContents(7);
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const order: string[] = [];
  const ndiClients: Array<{ isSending: boolean; unregister: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
  const registerIpc = vi.fn(() => vi.fn());
  const registerNdi = vi.fn(() => {
    const client = { isSending: false, unregister: vi.fn(() => order.push('ndi-unregister')), close: vi.fn(async () => { order.push('ndi-close'); }) };
    ndiClients.push(client);
    return client;
  });
  const createServices = vi.fn(() => services as unknown as StreamHostServices);
  const showMessageBox = vi.fn();
  const host = createStreamHost({
    dataDirectory: '/data/stream',
    resources: resolveStreamHostResources({
      packaged: false, resourcesPath: '/res', hostRoot: '/host', platform: 'darwin',
      bundleDirectory: '/out/main', ndiHostFile: 'stream-ndi-host.js', presentationWorkerFile: 'stream-presentation-worker.js', rendererEntry: '/out/renderer/index.html',
    }),
    getWindow: () => window,
    isTrustedUrl,
    env: {},
    windowIcon: '/icon.png',
    overrides: { createServices, registerIpc: registerIpc as never, registerNdi: registerNdi as never, showMessageBox: showMessageBox as never },
    ...overrides,
  });
  return { host, services, contents, window, order, ndiClients, registerIpc, registerNdi, createServices, showMessageBox };
}

describe('resolveStreamHostResources', () => {
  const base = { resourcesPath: '/res', hostRoot: '/host', bundleDirectory: '/out/main', ndiHostFile: 'a.js', presentationWorkerFile: 'b.js', rendererEntry: '/r.html' } as const;
  it('reads the host directory unpackaged and the resources directory packaged', () => {
    const dev = resolveStreamHostResources({ ...base, packaged: false, platform: 'darwin' });
    expect(dev.audioHelper).toBe(path.join('/host', 'native', 'audio-tap', 'build', 'lumastream-audio-tap'));
    expect(dev.presentationFonts).toBeUndefined();
    expect(dev.ndiHost).toBe(path.join('/out/main', 'a.js'));
    expect(dev.presentationWorker).toBe(path.join('/out/main', 'b.js'));
    const packaged = resolveStreamHostResources({ ...base, packaged: true, platform: 'win32' });
    expect(packaged.audioHelper).toBe(path.join('/res', 'application-audio', 'AudioLoopback.exe'));
    expect(packaged.presentationFonts).toBe(path.join('/res', 'presentation-fonts'));
  });
});

describe('createStreamHost lifecycle', () => {
  it('builds nothing until start() and is inert before it', async () => {
    const f = fixture();
    expect(f.host.started).toBe(false);
    expect(f.createServices).not.toHaveBeenCalled();
    expect(f.registerIpc).not.toHaveBeenCalled();
    expect(f.registerNdi).not.toHaveBeenCalled();
    expect(f.host.liveActivity()).toEqual({ streamOutputs: 0, recordings: 0 });
    expect(await f.host.confirmQuit()).toBe(true);
    await f.host.flush();
    await f.host.teardown();
    f.host.killAll();
    f.host.unregister();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.host.recordingDirectory()).toBeNull();
  });

  it('start() is idempotent and registers the IPC and NDI handlers once', () => {
    const f = fixture();
    f.host.start();
    f.host.start();
    expect(f.host.started).toBe(true);
    expect(f.createServices).toHaveBeenCalledTimes(1);
    expect(f.registerIpc).toHaveBeenCalledTimes(1);
    expect(f.registerNdi).toHaveBeenCalledTimes(1);
    expect(f.services.recordingPreferences.load).toHaveBeenCalledTimes(1);
  });

  it('a start that fails half way is undone, so the next one really starts', () => {
    const f = fixture();
    f.registerNdi.mockImplementationOnce(() => { throw new Error('no helper'); });
    expect(() => f.host.start()).toThrow('no helper');
    expect(f.host.started).toBe(false);
    expect((f.registerIpc.mock.results[0] as { value: ReturnType<typeof vi.fn> }).value).toHaveBeenCalledTimes(1);
    f.host.start();
    expect(f.host.started).toBe(true);
    expect(f.createServices).toHaveBeenCalledTimes(2);
  });

  it('keeps quit and the native menu for LumaStream and leaves them to an embedding app', () => {
    const standalone = fixture();
    standalone.host.start();
    expect((standalone.registerIpc.mock.calls[0] as unknown as [{ excludeChannels?: unknown }])[0].excludeChannels).toBeUndefined();
    const embedded = fixture({ mode: 'embedded' });
    embedded.host.start();
    const excluded = (embedded.registerIpc.mock.calls[0] as unknown as [{ excludeChannels: string[] }])[0].excludeChannels;
    expect(excluded).toEqual([IPC_CHANNELS.quit, IPC_CHANNELS.setApplicationMenu]);
    expect(excluded).toBe(EMBEDDED_EXCLUDED_CHANNELS);
  });

  it('serves the media protocol once, before the host starts, and answers 404 until it does', async () => {
    const f = fixture();
    const served = new Response('image');
    f.services.mediaAssets.handler.mockReturnValue(async () => served);
    f.host.registerMediaProtocol();
    f.host.registerMediaProtocol();
    expect(f.host.started).toBe(false);
    expect(electron.protocol.handle).toHaveBeenCalledTimes(1);
    const [scheme, handle] = electron.protocol.handle.mock.calls[0] as unknown as [string, (request: Request) => Promise<Response>];
    expect(scheme).toBe(MEDIA_SCHEME);
    const request = { url: 'lumastream://media/a.png' } as Request;
    expect((await handle(request)).status).toBe(404);
    f.host.start();
    expect(await handle(request)).toBe(served);
  });

  it('exports one scheme set that never repeats a scheme Cast registers', () => {
    expect(STREAM_HOST_SCHEMES.map((entry) => entry.scheme)).toEqual([MEDIA_SCHEME]);
    expect(STREAM_HOST_SCHEMES.map((entry) => entry.scheme)).not.toContain('cast-media');
  });

  it('reports the recording folder once preferences are known', () => {
    const f = fixture();
    f.host.start();
    expect(f.host.recordingDirectory()).toBeNull();
    f.services.recordingPreferences.knownDirectory = '';
    expect(f.host.recordingDirectory()).toBe('/videos');
    f.services.recordingPreferences.knownDirectory = '/mnt/recordings';
    expect(f.host.recordingDirectory()).toBe('/mnt/recordings');
  });
});

describe('createStreamHost quit and teardown', () => {
  it('asks only when something is live and keeps everything running when the operator cancels', async () => {
    const f = fixture();
    f.host.start();
    expect(await f.host.confirmQuit()).toBe(true);
    expect(f.showMessageBox).not.toHaveBeenCalled();

    f.services.recordings.activeCount = 1;
    f.services.streamOutput.activeCount = 2;
    expect(f.host.liveActivity()).toEqual({ streamOutputs: 2, recordings: 1 });
    f.showMessageBox.mockResolvedValueOnce({ response: 1 });
    expect(await f.host.confirmQuit()).toBe(false);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    // Cancelling is a pure question: nothing was stopped.
    expect(f.services.streamOutput.stopAll).not.toHaveBeenCalled();
    expect(f.services.recordings.closeAll).not.toHaveBeenCalled();
    expect(f.services.streamOutput.killAll).not.toHaveBeenCalled();
    expect(f.ndiClients[0]!.close).not.toHaveBeenCalled();

    f.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await f.host.confirmQuit()).toBe(true);
  });

  it('asks before closing or reloading with only a Stream NDI sender running', async () => {
    const f = fixture();
    f.host.start();
    f.ndiClients[0]!.isSending = true;
    f.showMessageBox.mockResolvedValue({ response: 1 });
    expect(await f.host.confirmQuit()).toBe(false);
    expect(await f.host.confirmReload()).toBe(false);
    expect(f.showMessageBox.mock.calls.map(([prompt]) => prompt.message)).toEqual([
      'Stop an NDI output and quit?', 'Stop an NDI output and reload?',
    ]);
    expect(f.ndiClients[0]!.close).not.toHaveBeenCalled();
  });

  it('counts a Zoom output as live, and asks before a reload ends it', async () => {
    const f = fixture();
    f.host.start();
    expect(await f.host.confirmReload()).toBe(true);
    expect(f.showMessageBox).not.toHaveBeenCalled();
    f.services.zoomStreaming.isActive = true;
    expect(f.host.liveActivity()).toEqual({ streamOutputs: 1, recordings: 0 });
    f.showMessageBox.mockResolvedValueOnce({ response: 1 });
    expect(await f.host.confirmReload()).toBe(false);
    expect(f.showMessageBox.mock.calls[0]![0]).toMatchObject({ message: 'Stop a live stream and reload?' });
  });

  it('ends every output and finalizes recordings when the page reloads or crashes, not when a navigation is only attempted', async () => {
    for (const event of ['did-navigate', 'render-process-gone']) {
      const f = fixture();
      f.host.attachWindow(f.window);
      f.contents.emit('did-navigate');
      expect(f.services.streamOutput.killAll).not.toHaveBeenCalled();
      f.host.start();
      f.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      expect(f.services.streamOutput.killAll).not.toHaveBeenCalled();
      f.contents.emit(event);
      expect(f.services.streamOutput.killAll).toHaveBeenCalledTimes(1);
      expect(f.services.recordings.closeAll).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(f.services.zoomStreaming.stopAll).toHaveBeenCalledTimes(1));
      expect(f.host.started).toBe(true);
    }
  });

  it('treats a dialog that cannot be shown as a cancel', async () => {
    const f = fixture();
    f.host.start();
    f.services.recordings.activeCount = 1;
    f.showMessageBox.mockRejectedValueOnce(new Error('no window'));
    expect(await f.host.confirmQuit()).toBe(false);
  });

  it('flushes through the renderer and the stores before anything is torn down', async () => {
    const f = fixture();
    f.host.start();
    const finish = vi.fn();
    f.services.projectStore.flush.mockImplementation(async () => { finish('stores'); });
    (f.contents as typeof f.contents & { send: unknown }).send = vi.fn((channel: string, requestId: number) => {
      expect(channel).toBe(IPC_CHANNELS.flushProject);
      finish('renderer');
      queueMicrotask(() => {
        for (const [event, listener] of electron.ipcMain.on.mock.calls as Array<[string, (e: unknown, id: number, saved: boolean) => void]>) {
          if (event === IPC_CHANNELS.projectFlushed) listener({ sender: f.contents, senderFrame: f.contents.mainFrame }, requestId, true);
        }
      });
    }) as never;
    const listener = (electron.ipcMain.on.mock.calls as Array<[string, (e: unknown, listening: boolean) => void]>).find(([channel]) => channel === IPC_CHANNELS.projectFlushListening)![1];
    listener({ sender: f.contents, senderFrame: f.contents.mainFrame }, true);
    await f.host.flush();
    expect(finish.mock.calls.map(([step]) => step)).toEqual(['renderer', 'stores']);
    expect(f.services.streamOutput.stopAll).not.toHaveBeenCalled();
  });

  it('tears every output down, closes the NDI host, and stays usable afterwards', async () => {
    const f = fixture();
    f.host.start();
    await f.host.teardown();
    const s = f.services;
    expect(s.browserSources.closeAll).toHaveBeenCalledTimes(1);
    expect(s.applicationAudio.stopAll).toHaveBeenCalledTimes(1);
    expect(s.globalHotkeys.unregisterAll).toHaveBeenCalledTimes(1);
    expect(s.youtubeLive.stopAll).toHaveBeenCalledTimes(1);
    expect(s.streamOutput.stopAll).toHaveBeenCalledTimes(1);
    expect(s.recordings.closeAll).toHaveBeenCalledTimes(1);
    expect(s.zoomStreaming.stopAll).toHaveBeenCalledTimes(1);
    expect(f.ndiClients).toHaveLength(2);
    expect(f.ndiClients[0]!.close).toHaveBeenCalledTimes(1);
    expect(f.ndiClients[1]!.close).not.toHaveBeenCalled();
    // A second teardown (window closed on macOS, then quit) ends the fresh client instead of reusing a closed one.
    await f.host.teardown();
    expect(f.ndiClients[1]!.close).toHaveBeenCalledTimes(1);
  });

  it('a failing output does not stop the rest of the teardown', async () => {
    const f = fixture();
    f.host.start();
    f.services.youtubeLive.stopAll.mockRejectedValueOnce(new Error('network'));
    const first = f.host.teardown();
    expect(f.host.teardown()).toBe(first);
    await expect(first).rejects.toThrow('network');
    expect(f.services.youtubeLive.stopAll).toHaveBeenCalledTimes(1);
    expect(f.services.recordings.closeAll).toHaveBeenCalled();
    expect(f.services.zoomStreaming.stopAll).toHaveBeenCalled();
  });

  it('killAll kills encoders, remuxers, finalizers and the audio helper, repeatedly', () => {
    const f = fixture();
    f.host.start();
    f.host.killAll();
    f.host.killAll();
    expect(f.services.streamOutput.killAll).toHaveBeenCalledTimes(2);
    expect(f.services.recordingRemuxer.killAll).toHaveBeenCalledTimes(2);
    expect(f.services.applicationAudio.stopAll).toHaveBeenCalledTimes(2);
  });

  it('unregister removes handlers and shortcuts once', async () => {
    const f = fixture();
    f.host.start();
    const unregisterIpc = (f.registerIpc.mock.results[0] as { value: ReturnType<typeof vi.fn> }).value;
    f.host.unregister();
    f.host.unregister();
    expect(unregisterIpc).toHaveBeenCalledTimes(1);
    expect(f.ndiClients[0]!.unregister).toHaveBeenCalledTimes(1);
    expect(f.services.globalHotkeys.unregisterAll).toHaveBeenCalled();
    expect(f.services.browserSources.closeAll).toHaveBeenCalled();
  });
});

describe('createStreamHost permissions', () => {
  const allowed = (f: ReturnType<typeof fixture>, contents: unknown, permission: string, details: Record<string, unknown> = {}) =>
    f.host.permissions.request(contents as WebContents, permission, { requestingUrl: TRUSTED, isMainFrame: true, ...details });
  const checked = (f: ReturnType<typeof fixture>, contents: unknown, permission: string, details: Record<string, unknown> = {}) =>
    f.host.permissions.check(contents as WebContents, permission, { requestingUrl: TRUSTED, isMainFrame: true, ...details });

  it('denies everything before the runtime starts', () => {
    const f = fixture();
    expect(allowed(f, f.contents, 'media', { mediaTypes: ['video'] })).toBe(false);
    expect(allowed(f, f.contents, 'speaker-selection')).toBe(false);
    expect(checked(f, f.contents, 'media', { mediaType: 'audio' })).toBe(false);
  });

  it("allows Stream's set for the workbench window and nothing else", () => {
    const f = fixture();
    f.host.start();
    expect(allowed(f, f.contents, 'media', { mediaTypes: ['audio', 'video'] })).toBe(true);
    expect(allowed(f, f.contents, 'media', { mediaTypes: ['audio', 'screen'] })).toBe(false);
    expect(allowed(f, f.contents, 'speaker-selection')).toBe(true);
    expect(checked(f, f.contents, 'media', { mediaType: 'video' })).toBe(true);
    expect(checked(f, f.contents, 'speaker-selection')).toBe(true);
    for (const permission of ['geolocation', 'notifications', 'midi', 'clipboard-read', 'fullscreen', 'local-fonts']) {
      expect(allowed(f, f.contents, permission)).toBe(false);
      expect(checked(f, f.contents, permission)).toBe(false);
    }
  });

  it('allows display capture and empty media preflights only with a grant from the capture controller', () => {
    const f = fixture();
    f.host.start();
    expect(allowed(f, f.contents, 'display-capture')).toBe(false);
    expect(allowed(f, f.contents, 'media')).toBe(false);
    f.services.capture.isCaptureAuthorized.mockReturnValue(true);
    expect(allowed(f, f.contents, 'display-capture')).toBe(true);
    f.services.capture.isCaptureAuthorized.mockReturnValue(false);
    f.services.capture.authorizeEmptyMediaTypesPermissionRequest.mockReturnValueOnce(true);
    expect(allowed(f, f.contents, 'media')).toBe(true);
    expect(checked(f, f.contents, 'media')).toBe(false);
    f.services.capture.isAutomaticCaptureAuthorized.mockReturnValue(true);
    expect(checked(f, f.contents, 'media')).toBe(true);
  });

  it('denies any other window and any untrusted URL', () => {
    const f = fixture();
    f.host.start();
    const other = fakeContents(9);
    expect(allowed(f, other, 'media', { mediaTypes: ['video'] })).toBe(false);
    expect(checked(f, other, 'media', { mediaType: 'video' })).toBe(false);
    const hostile = fakeContents(7, 'https://example.com/');
    Object.assign(f.contents, { mainFrame: hostile.mainFrame });
    expect(allowed(f, f.contents, 'media', { mediaTypes: ['video'] })).toBe(false);
    expect(checked(f, f.contents, 'media', { mediaType: 'video' })).toBe(false);
    expect(allowed(f, f.contents, 'speaker-selection')).toBe(false);
  });

  it('routes display-media requests to the capture controller, and grants none before start', () => {
    const f = fixture();
    const callback = vi.fn();
    f.host.displayMediaHandler({} as never, callback);
    expect(callback).toHaveBeenCalledWith({});
    f.host.start();
    const request = {} as never;
    f.host.displayMediaHandler(request, callback);
    expect(f.services.capture.handleDisplayMediaRequest).toHaveBeenCalledWith(request, callback);
  });
});

describe('createStreamHost window policy', () => {
  const titleFor = (f: ReturnType<typeof fixture>, frameName: string) => (f.host.windowOpenPolicy({ url: 'about:blank', frameName }) as unknown as { overrideBrowserWindowOptions: { title: string } }).overrideBrowserWindowOptions.title;

  it('titles projector windows LumaStream by default and after the hosting app when it has a name', () => {
    const standalone = fixture();
    standalone.host.start();
    expect(titleFor(standalone, PROJECTOR_WINDOW_NAMES.preview)).toBe('LumaStream Preview');
    expect(titleFor(standalone, PROJECTOR_WINDOW_NAMES.program)).toBe('LumaStream Program');
    const embedded = fixture({ appName: 'LumaCast' });
    embedded.host.start();
    expect(titleFor(embedded, PROJECTOR_WINDOW_NAMES.preview)).toBe('LumaCast Preview');
    expect(titleFor(embedded, PROJECTOR_WINDOW_NAMES.program)).toBe('LumaCast Program');
    expect(titleFor(embedded, PROJECTOR_WINDOW_NAMES.multiview)).toBe('Multiview');
  });

  it('allows only the blank projector and multiview windows, with safe preferences', () => {
    const f = fixture();
    f.host.start();
    for (const name of Object.values(PROJECTOR_WINDOW_NAMES)) {
      const result = f.host.windowOpenPolicy({ url: 'about:blank', frameName: name });
      expect(result.action).toBe('allow');
      const options = (result as unknown as { overrideBrowserWindowOptions: { webPreferences: Record<string, unknown>; icon: string } }).overrideBrowserWindowOptions;
      expect(options.webPreferences.sandbox).toBe(true);
      expect(options.webPreferences.contextIsolation).toBe(true);
      expect(options.webPreferences.nodeIntegration).toBe(false);
      expect(options.webPreferences.preload).toBeUndefined();
      expect(options.icon).toBe('/icon.png');
    }
    for (const url of ['', 'about:blank?x=1', 'https://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'lumastream://media/x.png']) {
      expect(f.host.windowOpenPolicy({ url, frameName: PROJECTOR_WINDOW_NAMES.program }).action).toBe('deny');
    }
    expect(f.host.windowOpenPolicy({ url: 'about:blank', frameName: 'some-other-window' }).action).toBe('deny');
  });

  it('denies every window before the runtime starts', () => {
    const f = fixture();
    expect(f.host.windowOpenPolicy({ url: 'about:blank', frameName: PROJECTOR_WINDOW_NAMES.program }).action).toBe('deny');
  });

  it('hardens popups and remembers them as helper windows until they close', () => {
    const f = fixture();
    f.host.start();
    f.host.attachWindow(f.window);
    const popup = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
      once(event: string, listener: () => void) { return EventEmitter.prototype.once.call(this, event, listener); },
    });
    f.contents.emit('did-create-window', popup);
    expect(f.host.isHelperWindow(popup as unknown as BrowserWindow)).toBe(true);
    expect(f.host.isHelperWindow(f.window)).toBe(false);
    expect(popup.webContents.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    const navigation = { preventDefault: vi.fn() };
    popup.webContents.emit('will-navigate', navigation, 'https://example.com');
    expect(navigation.preventDefault).toHaveBeenCalled();
    popup.emit('closed');
    expect(f.host.isHelperWindow(popup as unknown as BrowserWindow)).toBe(false);
  });
});

export type { FakeServices };
