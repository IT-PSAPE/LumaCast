import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clipboard } from 'electron';
import type { IpcMainInvokeEvent, MessagePortMain } from 'electron';

/**
 * Regression coverage for issue #152: main registers every RPC handler
 * through the canonical operation map (`IPC` / `RpcOperations` in
 * app/core/ipc.ts), and unknown operations or malformed input fail before
 * application/repository code rather than silently doing nothing.
 *
 * `app/main/ipc.ts` now builds a single `rpcHandlers` object literal typed
 * against `RpcHandlerMap` (a mapped type over `RpcOperations`) and registers
 * it in one call to `registerRpcHandlers`, which iterates the canonical `IPC`
 * map (skipping the four frame/control channels) and calls `ipcMain.handle` for each.
 * That gives a compile-time guarantee that `rpcHandlers` has exactly the
 * required keys — this file adds the runtime half: that the *actual*
 * `ipcMain.handle`/`ipcMain.on` registrations produced by
 * `registerIpcHandlers` match that map exactly, with nothing missing and
 * nothing extra.
 *
 * `electron` is mocked following the pattern in
 * tests/apps/cast/main/application-menu.test.ts: `vi.mock('electron', ...)` with
 * `vi.fn()` spies, declared before importing the module under test.
 * `./security`'s `assertTrustedIpcSender` is also mocked to a no-op so tests
 * can invoke captured handlers directly without constructing a real trusted
 * `BrowserWindow`/webContents graph — sender-trust enforcement is covered by
 * its own test, not this one.
 *
 * `preload.ts` is deliberately never imported here (it calls
 * `contextBridge`/`ipcRenderer` at module scope and is not safely importable
 * in a test environment). Its completeness against the canonical map is
 * enforced at compile time instead: `preload.ts`'s exported `api` object
 * `satisfies MainApi`, and `MainApi`'s RPC surface is itself derived from
 * `RpcOperations`, so an extra, missing, or mistyped member there fails
 * `tsc`, not this test.
 */

// safeHandle in app/main/ipc.ts always registers an async wrapper, so every
// captured handler here is a promise-returning function at runtime.
type InvokeHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;
type OnListener = (...args: unknown[]) => void;

const { handleRegistrations, onRegistrations } = vi.hoisted(() => {
  return {
    handleRegistrations: new Map<string, InvokeHandler>(),
    onRegistrations: new Map<string, OnListener>(),
  };
});

vi.mock('electron', () => {
  const handle = vi.fn((channel: string, handler: InvokeHandler) => {
    handleRegistrations.set(channel, handler);
  });
  const on = vi.fn((channel: string, listener: OnListener) => {
    onRegistrations.set(channel, listener);
  });
  return {
    ipcMain: { handle, on },
    BrowserWindow: { fromWebContents: vi.fn(() => null) },
    Menu: {
      buildFromTemplate: vi.fn(() => []),
      setApplicationMenu: vi.fn(),
      getApplicationMenu: vi.fn(() => null),
    },
    app: { isPackaged: false, getPath: vi.fn(() => '/tmp') },
    clipboard: { readText: vi.fn(), writeText: vi.fn() },
    dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
    // The agent credential store is constructed during registration; it only
    // touches safeStorage when a key is actually read or written.
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((value: string) => Buffer.from(value, 'utf-8')),
      decryptString: vi.fn((buffer: Buffer) => buffer.toString('utf-8')),
    },
    shell: { openPath: vi.fn(), openExternal: vi.fn() },
  };
});

vi.mock('../../../../apps/cast/main/security', () => ({
  assertTrustedIpcSender: vi.fn(),
}));

import {
  IPC,
  MEDIA_DERIVATIVE_EVENTS,
  MEDIA_LIBRARY_EVENTS,
  NDI_AUDIO_TRANSPORT_PORT_CHANNEL,
  NDI_AUDIO_TRANSPORT_VERSION,
  NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE,
  NDI_FRAME_TRANSPORT_PORT_CHANNEL,
  NDI_FRAME_TRANSPORT_VERSION,
  NDI_FRAME_TRANSPORT_WINDOW_MESSAGE,
  NDI_FRAME_CHANNEL_NAMES,
  PERSISTENCE_CHANNELS,
  PERSISTENCE_EVENTS,
  createDefaultNdiOutputConfigs,
  type MediaDerivativeProgress,
  type MediaLibraryProgress,
  type NdiOutputName,
  type PersistenceProgress,
} from '@lumacast/protocol';
vi.mock('../../../../apps/cast/main/deck-bundle-archive', () => ({
  readDeckBundleArchive: vi.fn(async () => ({ items: [] })),
  writeDeckBundleArchive: vi.fn(async () => undefined),
}));

import { dialog } from 'electron';
import { PATH_GRANT_CHANNELS, RECOVERY_CHANNELS } from '../../../../apps/cast/main/bridge-channels';
import { readDeckBundleArchive, writeDeckBundleArchive } from '../../../../apps/cast/main/deck-bundle-archive';
import { registerIpcHandlers } from '../../../../apps/cast/main/ipc';
import { MediaDerivativeService } from '../../../../apps/cast/main/media-derivatives';
import { MediaLibraryService } from '../../../../apps/cast/main/media-library';
import { maskManagedMediaSource, revokeManagedMediaSource } from '../../../../apps/cast/main/media-capability';
import type { PersistenceServiceLike } from '../../../../apps/cast/main/persistence/persistence-service-proxy';
import type { NdiServiceLike } from '@lumacast/engine';

const FRAME_CHANNEL_NAME_SET = new Set<string>(NDI_FRAME_CHANNEL_NAMES);
let repositoryMethods: Record<string, ReturnType<typeof vi.fn>>;
let ndiService: NdiServiceLike;
let latestPersistenceProgress: PersistenceProgress | null;
let reportedPersistenceProgress: PersistenceProgress[];
const saveNdiOutputConfigs = vi.fn();
let createNdiFrameTransport = vi.fn<(name: NdiOutputName) => MessagePortMain | null>(() => null);
let createNdiAudioTransport = vi.fn<(name: NdiOutputName) => MessagePortMain | null>(() => null);

// Every `IPC` key that is not one of the four frame/control channels: this is the set
// `registerRpcHandlers` is expected to register through `ipcMain.handle`,
// mirroring `RpcChannelName` (`keyof RpcOperations`) in app/main/ipc.ts.
const RPC_CHANNEL_NAMES = (Object.keys(IPC) as (keyof typeof IPC)[]).filter(
  (name) => !FRAME_CHANNEL_NAME_SET.has(name),
);

function fakeEvent(): IpcMainInvokeEvent {
  return {} as IpcMainInvokeEvent;
}

function emptySnapshot() {
  return {
    presentations: [],
    lyrics: [],
    slides: [],
    slideElements: [],
    mediaAssets: [],
    overlays: [],
    presentationThemes: [],
    lyricThemes: [],
    overlayThemes: [],
    stages: [],
    playlists: [],
    playlistEntries: [],
    cues: [],
    automations: [],
    triggerBindings: [],
    slideTags: [],
  };
}

function makeFakeNdiService(): NdiServiceLike {
  return {
    getOutputState: vi.fn(),
    getOutputConfigs: vi.fn(),
    getDiagnostics: vi.fn(),
    setOutputEnabled: vi.fn(),
    updateOutputConfig: vi.fn(),
    receiveFrame: vi.fn(),
    receiveAudioFrame: vi.fn(),
    onOutputStateChanged: vi.fn(() => () => {}),
    onDiagnosticsChanged: vi.fn(() => () => {}),
    onFrameReleased: vi.fn(() => () => {}),
    flushBlackoutAndDestroy: vi.fn(),
    destroy: vi.fn(),
  };
}

describe('main IPC registration (issue #152)', () => {
  beforeEach(() => {
    handleRegistrations.clear();
    onRegistrations.clear();
    vi.clearAllMocks();

    // A minimal repo stub is enough: every test either checks registration
    // shape without invoking a handler, or invokes a handler whose codec
    // validation throws before any `repo.*` method is reached.
    repositoryMethods = {};
    // `registerIpcHandlers` now starts a media library adoption pass off the
    // `PERSISTENCE_CHANNELS.subscribe` handler, which several tests below
    // invoke directly for unrelated reasons; a default empty snapshot keeps
    // that pass a same-tick no-op (no pending assets) for every test that
    // doesn't care about it, rather than an unhandled `getSnapshot is not a
    // function` rejection on every subscribe.
    repositoryMethods.getSnapshot = vi.fn(() => Promise.resolve(emptySnapshot()));
    latestPersistenceProgress = null;
    reportedPersistenceProgress = [];
    createNdiFrameTransport = vi.fn<(name: NdiOutputName) => MessagePortMain | null>(() => null);
    createNdiAudioTransport = vi.fn<(name: NdiOutputName) => MessagePortMain | null>(() => null);
    const repo = repositoryMethods as unknown as PersistenceServiceLike;
    ndiService = makeFakeNdiService();
    registerIpcHandlers(repo, ndiService, () => null, {
      onPersistenceProgress: (progress) => reportedPersistenceProgress.push(progress),
      getLatestPersistenceProgress: () => latestPersistenceProgress,
      saveNdiOutputConfigs,
      createNdiFrameTransport,
      createNdiAudioTransport,
    });
  });

  it('registers a handler for every operation in the canonical map (missing-registration regression)', () => {
    const missing = RPC_CHANNEL_NAMES.filter((name) => !handleRegistrations.has(IPC[name]));
    expect(missing, `missing ipcMain.handle registration for: ${missing.join(', ')}`).toEqual([]);
    // Sanity: this is the full operation surface, not a partial list.
    // The exact operation count is pinned to catch accidental contract drift.
    expect(RPC_CHANNEL_NAMES.length).toBe(148);
  });

  it('registers nothing outside the canonical map (extra-registration regression)', () => {
    // Widened to Set<string> deliberately: the registered channels this is
    // compared against are Map keys typed as plain strings, and the point of
    // the test is to catch a channel *outside* the canonical union.
    const canonicalChannels = new Set<string>(RPC_CHANNEL_NAMES.map((name) => IPC[name]));
    // The cast-local recovery bridge is the one deliberate addition.
    const registeredChannels = [...handleRegistrations.keys()].filter((channel) => channel !== RECOVERY_CHANNELS.takeRecoveryInfo);
    const extra = registeredChannels.filter((channel) => !canonicalChannels.has(channel));

    expect(extra, `unexpected ipcMain.handle registration(s) for: ${extra.join(', ')}`).toEqual([]);
    expect(registeredChannels.length).toBe(canonicalChannels.size);
  });

  it('fails rather than silently succeeding for an unknown/unregistered operation', async () => {
    const bogusChannel = 'cast:totallyMadeUpOperation';
    expect(handleRegistrations.has(bogusChannel)).toBe(false);

    // Mirrors Electron's own ipcMain.handle/invoke contract: calling invoke
    // on a channel with no registered handler rejects instead of resolving
    // silently. There is no real `ipcRenderer.invoke` in this unit test, so
    // this small wrapper models exactly that documented failure mode against
    // the handler map `registerIpcHandlers` actually produced.
    async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
      const handler = handleRegistrations.get(channel);
      if (!handler) throw new Error(`No handler registered for '${channel}'`);
      return handler(fakeEvent(), ...args);
    }

    await expect(invoke(bogusChannel)).rejects.toThrow(`No handler registered for '${bogusChannel}'`);
  });

  it('acknowledges clipboard writes only after the operating system finishes', async () => {
    let finishWrite!: () => void;
    vi.mocked(clipboard.writeText).mockReturnValueOnce(new Promise<void>((resolve) => { finishWrite = resolve; }));
    const handler = handleRegistrations.get(IPC.writeClipboardText)!;
    let acknowledged = false;
    const result = handler(fakeEvent(), 'Slide title').then(() => { acknowledged = true; });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(clipboard.writeText).toHaveBeenCalledWith('Slide title');
    expect(acknowledged).toBe(false);

    finishWrite();
    await result;
    expect(acknowledged).toBe(true);
  });

  it('returns asynchronous clipboard write failures to the caller', async () => {
    const write = Promise.reject(new Error('Clipboard is unavailable'));
    void write.catch(() => undefined);
    vi.mocked(clipboard.writeText).mockReturnValueOnce(write);

    await expect(handleRegistrations.get(IPC.writeClipboardText)!(fakeEvent(), 'Slide title'))
      .rejects.toThrow('Clipboard is unavailable');
  });

  it('registers the four NDI frame channels via ipcMain.on only, never through the RPC handle path', () => {
    for (const frameChannelName of NDI_FRAME_CHANNEL_NAMES) {
      const channel = IPC[frameChannelName];
      expect(onRegistrations.has(channel), `expected ${frameChannelName} to be registered via ipcMain.on`).toBe(true);
      expect(handleRegistrations.has(channel), `${frameChannelName} must not be registered via ipcMain.handle`).toBe(false);
    }
  });

  it('saves the complete merged NDI preferences before returning the update request', async () => {
    const initial = createDefaultNdiOutputConfigs();
    const afterAudience = { ...initial, audience: { ...initial.audience, senderName: 'Broadcast' } };
    const afterStage = { ...afterAudience, stage: { ...initial.stage, withAlpha: true } };
    vi.mocked(ndiService.updateOutputConfig)
      .mockReturnValueOnce(afterAudience)
      .mockReturnValueOnce(afterStage);
    const update = handleRegistrations.get(IPC.updateNdiOutputConfig)!;

    await expect(update(fakeEvent(), 'audience', { senderName: 'Broadcast' })).resolves.toEqual(afterAudience);
    expect(saveNdiOutputConfigs).toHaveBeenLastCalledWith(afterAudience);
    await expect(update(fakeEvent(), 'stage', { withAlpha: true })).resolves.toEqual(afterStage);
    expect(saveNdiOutputConfigs).toHaveBeenLastCalledWith(afterStage);
    expect(saveNdiOutputConfigs).toHaveBeenCalledTimes(2);
  });

  it('does not save an NDI update rejected by the host proxy', async () => {
    vi.mocked(ndiService.updateOutputConfig).mockImplementationOnce(() => {
      throw new Error('NDI host is unavailable');
    });

    await expect(handleRegistrations.get(IPC.updateNdiOutputConfig)!(fakeEvent(), 'stage', { withAlpha: true }))
      .rejects.toThrow('NDI host is unavailable');
    expect(saveNdiOutputConfigs).not.toHaveBeenCalled();
  });

  it('creates and transfers a direct NDI frame port only for a valid trusted output request', () => {
    const postMessage = vi.fn();
    const close = vi.fn();
    const port = { close } as unknown as MessagePortMain;
    createNdiFrameTransport.mockReturnValue(port);
    const listener = onRegistrations.get(IPC.requestNdiFrameTransport);
    expect(listener).toBeDefined();

    listener!({ senderFrame: { postMessage } }, { name: 'audience' });

    expect(createNdiFrameTransport).toHaveBeenCalledWith('audience');
    expect(postMessage).toHaveBeenCalledWith(
      NDI_FRAME_TRANSPORT_PORT_CHANNEL,
      {
        type: NDI_FRAME_TRANSPORT_WINDOW_MESSAGE,
        version: NDI_FRAME_TRANSPORT_VERSION,
        name: 'audience',
      },
      [port],
    );

    createNdiFrameTransport.mockClear();
    postMessage.mockClear();
    listener!({ senderFrame: { postMessage } }, { name: 'preview' });
    expect(createNdiFrameTransport).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('does not create a transport without a sender frame and closes a port when transfer fails', () => {
    const listener = onRegistrations.get(IPC.requestNdiFrameTransport);
    expect(listener).toBeDefined();

    listener!({ senderFrame: null }, { name: 'audience' });
    expect(createNdiFrameTransport).not.toHaveBeenCalled();

    const close = vi.fn();
    const port = { close } as unknown as MessagePortMain;
    createNdiFrameTransport.mockReturnValue(port);
    listener!(
      { senderFrame: { postMessage: vi.fn(() => { throw new Error('transfer failed'); }) } },
      { name: 'stage' },
    );
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('creates and transfers a direct NDI audio port only for a valid trusted output request', () => {
    const postMessage = vi.fn();
    const close = vi.fn();
    const port = { close } as unknown as MessagePortMain;
    createNdiAudioTransport.mockReturnValue(port);
    const listener = onRegistrations.get(IPC.requestNdiAudioTransport);
    expect(listener).toBeDefined();

    listener!({ senderFrame: { postMessage } }, { name: 'audience' });

    expect(createNdiAudioTransport).toHaveBeenCalledWith('audience');
    expect(postMessage).toHaveBeenCalledWith(
      NDI_AUDIO_TRANSPORT_PORT_CHANNEL,
      {
        type: NDI_AUDIO_TRANSPORT_WINDOW_MESSAGE,
        version: NDI_AUDIO_TRANSPORT_VERSION,
        name: 'audience',
      },
      [port],
    );

    createNdiAudioTransport.mockClear();
    postMessage.mockClear();
    listener!({ senderFrame: { postMessage } }, { name: 'preview' });
    expect(createNdiAudioTransport).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('does not create an audio transport without a sender frame and closes a port when transfer fails', () => {
    const listener = onRegistrations.get(IPC.requestNdiAudioTransport);
    expect(listener).toBeDefined();

    listener!({ senderFrame: null }, { name: 'audience' });
    expect(createNdiAudioTransport).not.toHaveBeenCalled();

    const close = vi.fn();
    const port = { close } as unknown as MessagePortMain;
    createNdiAudioTransport.mockReturnValue(port);
    listener!(
      { senderFrame: { postMessage: vi.fn(() => { throw new Error('transfer failed'); }) } },
      { name: 'stage' },
    );
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('replays the latest persistence progress when the preload subscribes after window creation', () => {
    const send = vi.fn();
    latestPersistenceProgress = {
      operation: 'initialize',
      phase: 'migration',
      completed: 4,
      total: 8,
    };
    const listener = onRegistrations.get(PERSISTENCE_CHANNELS.subscribe);
    expect(listener).toBeDefined();

    listener!({
      sender: {
        isDestroyed: () => false,
        send,
      },
    });

    expect(send).toHaveBeenCalledWith(PERSISTENCE_EVENTS.progress, latestPersistenceProgress);
  });

  it('keeps snapshot loading active with main-process heartbeats while the host is synchronously busy', async () => {
    vi.useFakeTimers();
    let resolveSnapshot!: (snapshot: ReturnType<typeof emptySnapshot>) => void;
    repositoryMethods.getSnapshot = vi.fn(() => new Promise<ReturnType<typeof emptySnapshot>>((resolve) => {
      resolveSnapshot = resolve;
    }));
    const handler = handleRegistrations.get(IPC.getSnapshot);
    expect(handler).toBeDefined();

    const pending = handler!(fakeEvent());
    expect(reportedPersistenceProgress).toEqual([{
      operation: 'getSnapshot',
      phase: 'running',
      completed: 0,
      total: 1,
    }]);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(reportedPersistenceProgress.filter((progress) => progress.phase === 'running')).toHaveLength(5);

    resolveSnapshot(emptySnapshot());
    await expect(pending).resolves.toEqual(emptySnapshot());
    expect(reportedPersistenceProgress.at(-1)).toEqual({
      operation: 'getSnapshot',
      phase: 'complete',
      completed: 1,
      total: 1,
    });
    const progressCount = reportedPersistenceProgress.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reportedPersistenceProgress).toHaveLength(progressCount);
    vi.useRealTimers();
  });

  it('serializes a typed CodecError instead of swallowing it, after malformed input is rejected before repository code', async () => {
    const handler = handleRegistrations.get(IPC.deleteCue);
    expect(handler).toBeDefined();

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // `deleteCue`'s only argument must be a string id. Passing a number is
    // rejected by `expectRpcPrimitiveArgs` before `repo.deleteCue` — which
    // this test's stub repo does not even implement — is ever reached.
    await expect(handler!(fakeEvent(), 123)).rejects.toThrow(/\[rpc\/deleteCue\].*must be a string/);

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining(`[IPC ${IPC.deleteCue}]`),
      expect.stringContaining('must be a string'),
    );

    consoleErrorSpy.mockRestore();
  });

  it('validates slide-tag mutations before forwarding them to persistence', async () => {
    repositoryMethods.createSlideTag = vi.fn(async () => ({
      version: 1,
      upserts: { slideTags: [] },
      deletes: {},
    }));
    repositoryMethods.assignSlideTags = vi.fn(async () => ({
      version: 1,
      upserts: { slides: [] },
      deletes: {},
    }));

    const create = handleRegistrations.get(IPC.createSlideTag);
    const assign = handleRegistrations.get(IPC.assignSlideTags);
    expect(create).toBeDefined();
    expect(assign).toBeDefined();

    await expect(create!(fakeEvent(), { name: '', colorKey: 'blue' })).rejects.toThrow(/createSlideTag.*name/);
    expect(repositoryMethods.createSlideTag).not.toHaveBeenCalled();

    await create!(fakeEvent(), { name: 'Chorus', colorKey: 'blue' });
    expect(repositoryMethods.createSlideTag).toHaveBeenCalledWith({ name: 'Chorus', colorKey: 'blue' });

    await expect(assign!(fakeEvent(), { slideIds: ['slide-1', 'slide-1'], tagId: 'tag-1' })).rejects.toThrow(/assignSlideTags.*duplicate/);
    expect(repositoryMethods.assignSlideTags).not.toHaveBeenCalled();

    await assign!(fakeEvent(), { slideIds: ['slide-1', 'slide-2'], tagId: null });
    expect(repositoryMethods.assignSlideTags).toHaveBeenCalledWith({
      slideIds: ['slide-1', 'slide-2'],
      tagId: null,
    });
  });

  it('does not split a media deletion into separately interleavable repository calls', async () => {
    const order: string[] = [];
    repositoryMethods.getMediaAsset = vi.fn();
    repositoryMethods.deleteMediaAsset = vi.fn(async () => {
      order.push('delete');
      return { version: 1, upserts: {}, deletes: { mediaAssets: ['asset-1'] } };
    });
    const handler = handleRegistrations.get(IPC.deleteMediaAsset);
    expect(handler).toBeDefined();

    await handler!(fakeEvent(), 'asset-1');
    expect(order).toEqual(['delete']);
    expect(repositoryMethods.getMediaAsset).not.toHaveBeenCalled();
  });

  it('reconciles derivative invalidation and rescheduling when applySnapshotPatch replaces a media source', async () => {
    const order: string[] = [];
    const invalidateManySpy = vi.spyOn(MediaDerivativeService.prototype, 'invalidateMany').mockImplementation(() => {});
    const scheduleBatchSpy = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    invalidateManySpy.mockImplementation(() => {
      order.push('invalidate');
    });
    scheduleBatchSpy.mockImplementation(() => {
      order.push('schedule');
    });
    repositoryMethods.getMediaAsset = vi.fn(async () => {
      order.push('get');
      return {
        id: 'asset-1',
        src: 'cast-media://%2Fold.mp4',
      };
    });
    repositoryMethods.applyPatch = vi.fn(async () => {
      order.push('apply');
    });
    const handler = handleRegistrations.get(IPC.applySnapshotPatch);
    expect(handler).toBeDefined();

    await handler!(fakeEvent(), {
      version: 1,
      deletes: {},
      upserts: {
        mediaAssets: [{
          id: 'asset-1',
          name: 'Asset 1',
          type: 'image',
          src: 'cast-media://%2Fnew.mp4',
          width: 640,
          height: 360,
          duration: null,
          codec: null,
          order: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        }],
      },
    });

    expect(repositoryMethods.getMediaAsset).toHaveBeenCalledWith('asset-1');
    expect(repositoryMethods.applyPatch).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['get', 'apply', 'invalidate', 'schedule']);
    expect(invalidateManySpy).toHaveBeenCalledWith(['asset-1']);
    expect(scheduleBatchSpy).toHaveBeenCalledWith(['asset-1']);
  });

  describe('bundle path grants', () => {
    const handler = (channel: string) => handleRegistrations.get(channel)!;

    it('rejects import and export paths that no dialog or drop produced', async () => {
      await expect(handler(IPC.inspectImportBundle)(fakeEvent(), '/etc/evil.cst')).rejects.toThrow(/not chosen in a file dialog/);
      await expect(handler(IPC.finalizeImportBundle)(fakeEvent(), '/etc/evil.cst', [])).rejects.toThrow(/not chosen in a file dialog/);
      await expect(handler(IPC.exportBundle)(fakeEvent(), ['item-1'], '/etc/cron.d/evil')).rejects.toThrow(/not chosen in a file dialog/);
      expect(readDeckBundleArchive).not.toHaveBeenCalled();
      expect(writeDeckBundleArchive).not.toHaveBeenCalled();
    });

    it('honours a path returned by the import dialog', async () => {
      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/deck.cst'] });
      repositoryMethods.inspectImportBundle = vi.fn(async () => ({ ok: true }));
      expect(await handler(IPC.chooseBundleImportPath)(fakeEvent())).toBe('/tmp/deck.cst');
      await handler(IPC.inspectImportBundle)(fakeEvent(), '/tmp/deck.cst');
      expect(readDeckBundleArchive).toHaveBeenCalledWith('/tmp/deck.cst');
    });

    it('honours the extension-normalised path returned by the export dialog, and only that path', async () => {
      vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: '/tmp/out' });
      repositoryMethods.exportBundle = vi.fn(async () => ({ items: [1] }));
      expect(await handler(IPC.chooseBundleExportPath)(fakeEvent(), 'Deck')).toBe('/tmp/out.cst');
      await expect(handler(IPC.exportBundle)(fakeEvent(), ['item-1'], '/tmp/other.cst')).rejects.toThrow(/not chosen/);
      await expect(handler(IPC.exportBundle)(fakeEvent(), ['item-1'], '/tmp/out.cst')).resolves.toEqual({ filePath: '/tmp/out.cst', itemCount: 1 });
      expect(writeDeckBundleArchive).toHaveBeenCalledTimes(1);
    });

    it('does not let an import grant authorise an export', async () => {
      vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/deck.cst'] });
      await handler(IPC.chooseBundleImportPath)(fakeEvent());
      await expect(handler(IPC.exportBundle)(fakeEvent(), ['item-1'], '/tmp/deck.cst')).rejects.toThrow(/not chosen/);
    });

    it('accepts a dropped file path granted through the preload channel', async () => {
      onRegistrations.get(PATH_GRANT_CHANNELS.grantDroppedPath)!({}, '/Users/me/dropped.cst');
      repositoryMethods.inspectImportBundle = vi.fn(async () => ({ ok: true }));
      await handler(IPC.inspectImportBundle)(fakeEvent(), '/Users/me/dropped.cst');
      expect(readDeckBundleArchive).toHaveBeenCalledWith('/Users/me/dropped.cst');
      // A dropped file never authorises writing.
      await expect(handler(IPC.exportBundle)(fakeEvent(), ['item-1'], '/Users/me/dropped.cst')).rejects.toThrow(/not chosen/);
    });

    it('ignores non-string and relative dropped paths', async () => {
      onRegistrations.get(PATH_GRANT_CHANNELS.grantDroppedPath)!({}, { path: '/tmp/x.cst' });
      onRegistrations.get(PATH_GRANT_CHANNELS.grantDroppedPath)!({}, 'relative/x.cst');
      await expect(handler(IPC.inspectImportBundle)(fakeEvent(), 'relative/x.cst')).rejects.toThrow(/not chosen/);
    });

    it('requires relink replacement media to come from a dialog or drop', async () => {
      await expect(handler(IPC.finalizeImportBundle)(fakeEvent(), '/tmp/none.cst', [{ action: 'replace', replacementPath: '/etc/passwd' }]))
        .rejects.toThrow();
    });
  });

  describe('recovery bridge', () => {
    it('never reports live state unless a recovery was armed', async () => {
      const live = { itemRef: { type: 'presentation', id: 'p1' }, playlistEntryId: 'e1', slideId: 's1' };
      onRegistrations.get(RECOVERY_CHANNELS.reportLiveState)!({}, live);
      const take = handleRegistrations.get(RECOVERY_CHANNELS.takeRecoveryInfo)!;
      expect(await take(fakeEvent())).toEqual({ recovered: false, liveState: null });
    });

    it('does not store malformed live state', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      onRegistrations.get(RECOVERY_CHANNELS.reportLiveState)!({}, { itemRef: { type: 'nope', id: 'x' }, playlistEntryId: null, slideId: 's' });
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  it('masks progress patches before sending them to the renderer', () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    const send = vi.fn();
    const progressListeners: Array<(progress: MediaDerivativeProgress) => void> = [];
    vi.spyOn(MediaDerivativeService.prototype, 'onProgress').mockImplementation(function (listener) {
      progressListeners.push(listener);
      return () => {};
    });

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => ({
        isDestroyed: () => false,
        webContents: { send },
      }) as never,
      { getLatestPersistenceProgress: () => latestPersistenceProgress },
    );

    const listener = progressListeners.at(-1);
    expect(listener).toBeDefined();

    listener!({
      active: 1,
      queued: 0,
      completed: 0,
      failed: 0,
      total: 1,
      statusText: 'Generating media thumbnails 0/1',
      patch: {
        version: 1,
        deletes: {},
        upserts: {
          mediaAssets: [{
            id: 'asset-progress',
            name: 'Progress asset',
            type: 'image',
            src: '/tmp/progress-source.png',
            thumbnailSrc: '/tmp/thumbs/progress-thumb.png',
            width: 640,
            height: 360,
            duration: null,
            codec: null,
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          }],
        },
      },
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      MEDIA_DERIVATIVE_EVENTS.progress,
      expect.objectContaining({
        statusText: 'Generating media thumbnails 0/1',
        patch: expect.objectContaining({
          upserts: expect.objectContaining({
            mediaAssets: [expect.objectContaining({
              src: expect.stringMatching(/^cast-media:\/\//),
            })],
          }),
        }),
      }),
    );
    const payload = send.mock.calls[0]?.[1] as {
      patch?: { upserts?: { mediaAssets?: Array<{ src: string; thumbnailSrc?: string | null }> } };
    };
    expect(payload.patch?.upserts?.mediaAssets?.[0]?.src).not.toBe('/tmp/progress-source.png');
    expect(payload.patch?.upserts?.mediaAssets?.[0]?.thumbnailSrc).not.toBe('/tmp/thumbs/progress-thumb.png');
  });

  it('starts the media library adoption pass at most once, no matter how many times the renderer subscribes', () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    const adoptExistingAssets = vi.spyOn(MediaLibraryService.prototype, 'adoptExistingAssets')
      .mockResolvedValue({ adopted: 0, unreadable: 0, failed: 0, cancelled: false });

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => null,
      { getLatestPersistenceProgress: () => latestPersistenceProgress },
    );

    const subscribeListener = onRegistrations.get(PERSISTENCE_CHANNELS.subscribe);
    expect(subscribeListener).toBeDefined();

    const fakeSubscribeEvent = { sender: { isDestroyed: () => false, send: vi.fn() } };
    // A second window subscribing (or the same one subscribing twice) must
    // not restart the pass — it runs at most once per process.
    subscribeListener!(fakeSubscribeEvent);
    subscribeListener!(fakeSubscribeEvent);
    subscribeListener!(fakeSubscribeEvent);

    expect(adoptExistingAssets).toHaveBeenCalledTimes(1);
    expect(adoptExistingAssets).toHaveBeenCalledWith(
      repositoryMethods,
      expect.objectContaining({ onProgress: expect.any(Function), isCancelled: expect.any(Function) }),
    );
  });

  it('backfills media derivatives once after startup adoption completes', async () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    const mediaAssets = [
      {
        id: 'legacy-image',
        name: 'Legacy image',
        type: 'image' as const,
        src: 'cast-media://library/image.png',
        thumbnailSrc: null,
        width: 640,
        height: 360,
        duration: null,
        codec: null,
        order: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'legacy-video',
        name: 'Legacy video',
        type: 'video' as const,
        src: 'cast-media://library/video.mp4',
        thumbnailSrc: null,
        width: 1920,
        height: 1080,
        duration: 12,
        codec: 'h264',
        order: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    repositoryMethods.getSnapshot = vi.fn().mockResolvedValue({ ...emptySnapshot(), mediaAssets });
    const adoptExistingAssets = vi.spyOn(MediaLibraryService.prototype, 'adoptExistingAssets')
      .mockResolvedValue({ adopted: 2, unreadable: 0, failed: 0, cancelled: false });
    const scheduleBatch = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    const mainWindow = {
      isDestroyed: () => false,
      webContents: { send: vi.fn() },
    };

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => mainWindow as never,
      { getLatestPersistenceProgress: () => latestPersistenceProgress },
    );

    const subscribeListener = onRegistrations.get(PERSISTENCE_CHANNELS.subscribe);
    expect(subscribeListener).toBeDefined();
    const fakeSubscribeEvent = { sender: { isDestroyed: () => false, send: vi.fn() } };
    subscribeListener!(fakeSubscribeEvent);
    subscribeListener!(fakeSubscribeEvent);

    await vi.waitFor(() => {
      expect(scheduleBatch).toHaveBeenCalledWith(['legacy-image', 'legacy-video']);
    });
    expect(adoptExistingAssets).toHaveBeenCalledTimes(1);
    expect(scheduleBatch).toHaveBeenCalledTimes(1);
  });

  it('still backfills managed assets when startup adoption fails', async () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    repositoryMethods.getSnapshot = vi.fn().mockResolvedValue({
      ...emptySnapshot(),
      mediaAssets: [{
        id: 'managed-image',
        name: 'Managed image',
        type: 'image',
        src: 'cast-media://library/image.png',
        thumbnailSrc: null,
        width: 640,
        height: 360,
        duration: null,
        codec: null,
        order: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    vi.spyOn(MediaLibraryService.prototype, 'adoptExistingAssets').mockRejectedValue(new Error('adoption failed'));
    const scheduleBatch = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mainWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } };

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => mainWindow as never,
    );
    onRegistrations.get(PERSISTENCE_CHANNELS.subscribe)!({ sender: { isDestroyed: () => false, send: vi.fn() } });

    await vi.waitFor(() => {
      expect(scheduleBatch).toHaveBeenCalledWith(['managed-image']);
    });
    expect(consoleError).toHaveBeenCalledWith('[MediaLibrary] Background adoption pass failed', expect.any(Error));
  });

  it('does not start the derivative backfill after the renderer window is gone', async () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    let destroyed = false;
    const adoptExistingAssets = vi.spyOn(MediaLibraryService.prototype, 'adoptExistingAssets')
      .mockResolvedValue({ adopted: 0, unreadable: 0, failed: 0, cancelled: true });
    const scheduleBatch = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    const mainWindow = { isDestroyed: () => destroyed, webContents: { send: vi.fn() } };

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => mainWindow as never,
    );
    onRegistrations.get(PERSISTENCE_CHANNELS.subscribe)!({ sender: { isDestroyed: () => false, send: vi.fn() } });
    destroyed = true;
    await adoptExistingAssets.mock.results[0]?.value;
    await Promise.resolve();

    expect(repositoryMethods.getSnapshot).not.toHaveBeenCalled();
    expect(scheduleBatch).not.toHaveBeenCalled();
  });

  it('masks media library adoption progress before sending it to the renderer', () => {
    handleRegistrations.clear();
    onRegistrations.clear();
    const send = vi.fn();
    let capturedOnProgress: ((progress: MediaLibraryProgress) => void) | undefined;
    vi.spyOn(MediaLibraryService.prototype, 'adoptExistingAssets').mockImplementation(async (_repo, options = {}) => {
      capturedOnProgress = options.onProgress;
      return { adopted: 0, unreadable: 0, failed: 0, cancelled: false };
    });

    registerIpcHandlers(
      repositoryMethods as unknown as PersistenceServiceLike,
      ndiService,
      () => ({
        isDestroyed: () => false,
        webContents: { send },
      }) as never,
      { getLatestPersistenceProgress: () => latestPersistenceProgress },
    );

    const subscribeListener = onRegistrations.get(PERSISTENCE_CHANNELS.subscribe);
    subscribeListener!({ sender: { isDestroyed: () => false, send: vi.fn() } });
    expect(capturedOnProgress).toBeDefined();

    capturedOnProgress!({
      copied: 1,
      total: 2,
      statusText: 'Copying media into the library (1/2)',
      patch: {
        version: 1,
        deletes: {},
        upserts: {
          mediaAssets: [{
            id: 'asset-adopted',
            name: 'Adopted asset',
            type: 'image',
            src: '/Users/someone/Pictures/original.png',
            thumbnailSrc: null,
            width: 640,
            height: 360,
            duration: null,
            codec: null,
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          }],
        },
      },
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      MEDIA_LIBRARY_EVENTS.progress,
      expect.objectContaining({
        statusText: 'Copying media into the library (1/2)',
        patch: expect.objectContaining({
          upserts: expect.objectContaining({
            mediaAssets: [expect.objectContaining({
              src: expect.stringMatching(/^cast-media:\/\//),
            })],
          }),
        }),
      }),
    );
    const payload = send.mock.calls[0]?.[1] as {
      patch?: { upserts?: { mediaAssets?: Array<{ src: string }> } };
    };
    expect(payload.patch?.upserts?.mediaAssets?.[0]?.src).not.toBe('/Users/someone/Pictures/original.png');
  });

  it('accepts undo patches for deleted media assets even after the derivative thumbnail capability was revoked', async () => {
    const source = 'cast-media:///tmp/restored-delete.png';
    const derivativeSource = 'cast-media:///tmp/restored-delete-thumb.png';
    const maskedSrc = maskManagedMediaSource(source, 'image');
    const maskedThumbnail = maskManagedMediaSource(derivativeSource, 'image');
    expect(revokeManagedMediaSource(derivativeSource, 'image')).toBe(true);
    repositoryMethods.getMediaAsset = vi.fn().mockResolvedValue(null);
    repositoryMethods.applyPatch = vi.fn().mockResolvedValue(undefined);
    const scheduleBatchSpy = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    const handler = handleRegistrations.get(IPC.applySnapshotPatch);
    expect(handler).toBeDefined();

    await expect(handler!(fakeEvent(), {
      version: 1,
      deletes: {},
      upserts: {
        mediaAssets: [{
          id: 'asset-delete',
          name: 'Deleted asset',
          type: 'image',
          src: maskedSrc,
          thumbnailSrc: maskedThumbnail,
          width: 640,
          height: 360,
          duration: null,
          codec: null,
          order: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
    })).resolves.toBeUndefined();

    expect(repositoryMethods.applyPatch).toHaveBeenCalledWith(expect.objectContaining({
      upserts: expect.objectContaining({
        mediaAssets: [expect.objectContaining({
          src: source,
          thumbnailSrc: undefined,
        })],
      }),
    }));
    expect(scheduleBatchSpy).toHaveBeenCalledWith(['asset-delete']);
  });

  it('accepts undo patches for media source replacement even after the old derivative thumbnail capability was revoked', async () => {
    const oldSource = 'cast-media:///tmp/source-before.png';
    const derivativeSource = 'cast-media:///tmp/source-before-thumb.png';
    const maskedOldSource = maskManagedMediaSource(oldSource, 'image');
    const maskedOldThumbnail = maskManagedMediaSource(derivativeSource, 'image');
    expect(revokeManagedMediaSource(derivativeSource, 'image')).toBe(true);
    repositoryMethods.getMediaAsset = vi.fn().mockResolvedValue({
      id: 'asset-replace',
      src: 'cast-media:///tmp/source-after.png',
    });
    repositoryMethods.applyPatch = vi.fn().mockResolvedValue(undefined);
    const invalidateManySpy = vi.spyOn(MediaDerivativeService.prototype, 'invalidateMany').mockImplementation(() => {});
    const scheduleBatchSpy = vi.spyOn(MediaDerivativeService.prototype, 'scheduleBatch').mockImplementation(() => {});
    const handler = handleRegistrations.get(IPC.applySnapshotPatch);
    expect(handler).toBeDefined();

    await expect(handler!(fakeEvent(), {
      version: 1,
      deletes: {},
      upserts: {
        mediaAssets: [{
          id: 'asset-replace',
          name: 'Replaced asset',
          type: 'image',
          src: maskedOldSource,
          thumbnailSrc: maskedOldThumbnail,
          width: 640,
          height: 360,
          duration: null,
          codec: null,
          order: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }],
      },
    })).resolves.toBeUndefined();

    expect(repositoryMethods.applyPatch).toHaveBeenCalledWith(expect.objectContaining({
      upserts: expect.objectContaining({
        mediaAssets: [expect.objectContaining({
          src: oldSource,
          thumbnailSrc: undefined,
        })],
      }),
    }));
    expect(invalidateManySpy).toHaveBeenCalledWith(['asset-replace']);
    expect(scheduleBatchSpy).toHaveBeenCalledWith(['asset-replace']);
  });

  it('reconciles derivative invalidation when restoreFromSnapshot deletes a media row', async () => {
    const invalidateManySpy = vi.spyOn(MediaDerivativeService.prototype, 'invalidateMany').mockImplementation(() => {});
    repositoryMethods.getSnapshot = vi.fn().mockResolvedValue({
      ...emptySnapshot(),
      mediaAssets: [{ id: 'asset-1', src: 'cast-media://%2Fold.mp4' }],
    });
    repositoryMethods.restoreFromSnapshot = vi.fn().mockResolvedValue(emptySnapshot());
    const handler = handleRegistrations.get(IPC.restoreFromSnapshot);
    expect(handler).toBeDefined();

    await handler!(fakeEvent(), emptySnapshot());

    expect(repositoryMethods.restoreFromSnapshot).toHaveBeenCalledTimes(1);
    expect(invalidateManySpy).toHaveBeenCalledWith(['asset-1']);
  });

  it('keeps the NDI frame relay responsive while an async persistence RPC is pending', async () => {
    let resolveSnapshot!: (value: unknown) => void;
    repositoryMethods.getSnapshot = vi.fn(() => new Promise((resolve) => {
      resolveSnapshot = resolve;
    }));
    const snapshotHandler = handleRegistrations.get(IPC.getSnapshot);
    const frameListener = onRegistrations.get(IPC.sendNdiFrame);

    const pendingSnapshot = snapshotHandler!(fakeEvent());
    const buffer = new ArrayBuffer(4);
    frameListener!(fakeEvent(), {
      name: 'audience',
      buffer,
      width: 1,
      height: 1,
    });

    expect(ndiService.receiveFrame).toHaveBeenCalledWith(
      'audience',
      new Uint8Array(buffer),
      1,
      1,
      undefined,
    );
    resolveSnapshot({ presentations: [] });
    await pendingSnapshot;
  });
});
