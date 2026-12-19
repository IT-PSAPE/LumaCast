import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC, RPC_CHANNEL_NAMES, type CodecContext } from '@lumacast/protocol';
import { createIpcWindow, electronHarness, invokeIpc, resetIpcHarness } from './fixtures/ipc-harness';
import { getAgentActionBroker, getAgentMcpService, getAgentRuntime, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from '../../../apps/cast/main/ipc/agent-state';
import { decodeAppMenuState, decodeItemRef, assertNdiAudioShape, assertNdiFrameDimensions, MAX_NDI_FRAME_DIMENSION } from '../../../apps/cast/main/ipc/validation';
import { registerRpcHandlers, rpcContext, safeHandle, stringArg, repoHandlers, type RpcHandlerMap } from '../../../apps/cast/main/ipc/rpc';
import { maskManagedMediaSource, revokeAllManagedMedia } from '../../../apps/cast/main/media-capability';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';

beforeEach(() => {
  resetIpcHarness();
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  revokeAllManagedMedia();
  resetIpcHarness();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Cast IPC boundary', () => {
  it('returns values and preserves useful errors while rejecting untrusted senders before dispatch', async () => {
    const { event, sender, frame, window } = createIpcWindow();
    const handler = vi.fn((_event, value: string) => value.toUpperCase());
    safeHandle('test:upper', handler);
    await expect(invokeIpc('test:upper', event, 'live')).resolves.toBe('LIVE');
    const rejected = [
      { ...event, senderFrame: null },
      { ...event, senderFrame: { ...frame } },
    ];
    window.isDestroyed.mockReturnValueOnce(true);
    await expect(invokeIpc('test:upper', event, 'bad')).rejects.toThrow('not attached');
    for (const invalid of rejected) {
      await expect(invokeIpc('test:upper', invalid, 'bad')).rejects.toThrow('main frame');
    }
    sender.isDestroyed.mockReturnValueOnce(true);
    await expect(invokeIpc('test:upper', event, 'bad')).rejects.toThrow('not attached');
    await expect(invokeIpc('test:upper', createIpcWindow('https://evil.example/').event, 'bad')).rejects.toThrow('Untrusted IPC sender URL');
    frame.url = 'https://evil.example/';
    await expect(invokeIpc('test:upper', event, 'bad')).rejects.toThrow('Untrusted IPC frame URL');
    expect(handler).toHaveBeenCalledTimes(1);
    safeHandle('test:failure', () => { throw 'failed'; });
    await expect(invokeIpc('test:failure', createIpcWindow().event)).rejects.toMatchObject({ message: 'failed', cause: 'failed' });
    safeHandle('test:async-failure', async () => { throw new Error('storage unavailable'); });
    await expect(invokeIpc('test:async-failure', createIpcWindow().event)).rejects.toMatchObject({ message: 'storage unavailable' });
  });

  it('registers every canonical RPC once and translates managed media across the boundary', async () => {
    const handlers = Object.fromEntries(RPC_CHANNEL_NAMES.map((name) => [name, vi.fn(() => null)])) as unknown as RpcHandlerMap;
    const media = '/local/picture.png';
    const managed = maskManagedMediaSource(media, 'image');
    const create = vi.fn((...args: unknown[]) => ({ version: 1, upserts: { mediaAssets: [{ id: 'asset', type: 'image', src: media }] }, deletes: {}, received: args[1] }));
    const cover = vi.fn((_event: unknown, src: unknown) => src);
    Object.assign(handlers, { createMediaAsset: create, getAudioCoverArt: cover });
    const transform = vi.fn((result: unknown) => result);
    registerRpcHandlers(handlers, createPathGrantRegistry(), transform);
    expect([...electronHarness.handles.keys()]).toHaveLength(RPC_CHANNEL_NAMES.length);
    const { event } = createIpcWindow();
    const result = await invokeIpc(IPC.createMediaAsset, event, { name: 'Picture', type: 'image', src: managed });
    expect(create).toHaveBeenCalledWith(event, { name: 'Picture', type: 'image', src: media });
    expect(result).toMatchObject({ upserts: { mediaAssets: [{ id: 'asset', type: 'image', src: managed }] } });
    await expect(invokeIpc(IPC.getAudioCoverArt, event, managed)).resolves.toBe(managed);
    expect(cover).toHaveBeenCalledWith(event, managed);
    await expect(invokeIpc(IPC.createMediaAsset, event, { src: 'cast-media://m00000000000000000000000000000000' })).rejects.toThrow('unknown-id');
    expect(create).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledTimes(2);
    resetIpcHarness();
    const overview = vi.fn(() => ({ count: 4 }));
    Object.assign(handlers, { getProjectOverview: overview });
    registerRpcHandlers(handlers, createPathGrantRegistry());
    await expect(invokeIpc(IPC.getProjectOverview, event)).resolves.toEqual({ count: 4 });
    expect(overview).toHaveBeenCalledWith(event);
  });

  it('validates repository forwarding arguments and decoded inputs before calling methods', () => {
    const repo = { rename: vi.fn(), list: vi.fn(), create: vi.fn() };
    const handlers = repoHandlers(repo, {
      rename: [stringArg('id'), { name: 'order', kind: 'number' }],
      list: [],
      create: (value: unknown, context: CodecContext) => decodeItemRef(value, context),
    } as never);
    const calls = handlers as unknown as Record<string, (...args: unknown[]) => unknown>;
    calls.rename({}, 'a', 2, 'ignored');
    calls.list({});
    calls.create({}, { type: 'lyric', id: 'lyric-1' });
    expect(repo.rename).toHaveBeenCalledWith('a', 2);
    expect(repo.list).toHaveBeenCalledWith();
    expect(repo.create).toHaveBeenCalledWith({ type: 'lyric', id: 'lyric-1' });
    expect(() => calls.rename({}, 'a', NaN)).toThrow(/rename/);
    expect(() => calls.create({}, { type: 'overlay', id: 'x' })).toThrow(/create.*type/);
    expect(repo.rename).toHaveBeenCalledTimes(1);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('reports precise field paths for invalid references and menu flags', () => {
    const context = rpcContext('test', 'itemRef');
    expect(decodeItemRef({ type: 'presentation', id: 'p' }, context)).toEqual({ type: 'presentation', id: 'p' });
    for (const value of [null, [], 1]) expect(() => decodeItemRef(value, context)).toThrow(/itemRef/);
    expect(() => decodeItemRef({ type: 'lyric', id: 'x', extra: true }, context)).toThrow(/itemRef.extra/);
    expect(() => decodeItemRef({ type: 'overlay', id: 'x' }, context)).toThrow(/itemRef.type/);
    expect(() => decodeItemRef({ type: 'lyric', id: 1 }, context)).toThrow(/itemRef.id/);
    const state = {
      workbenchMode: 'show', slideBrowserMode: 'grid',
      hasCurrentPlaylist: true, hasCurrentItem: true, hasCurrentSlide: true, hasMultipleSlides: false, hasEditableSelection: false,
      canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, hasEditableFocus: false, canDuplicate: false, canDelete: false,
      canClearSelection: false, canTakeSlide: true, canGoToPreviousSlide: false, canGoToNextSlide: true, canExportWorkspace: true,
      canExportCurrentItem: true, canSave: false, canCreateStreamScene: false, canCreateStreamPlaylist: false,
      canSelectAll: false, hasBlockingOverlay: false, undoLabel: null, redoLabel: null,
      audienceOutputEnabled: false, hasStageOutput: true, stageOutputEnabled: false,
    };
    expect(decodeAppMenuState({ ...state, ignored: 'value' }, context)).toEqual(state);
    expect(() => decodeAppMenuState(null, context)).toThrow(/object/);
    expect(() => decodeAppMenuState([], context)).toThrow(/object/);
    expect(() => decodeAppMenuState({ ...state, workbenchMode: 'bad' }, context)).toThrow(/workbenchMode/);
    expect(() => decodeAppMenuState({ ...state, slideBrowserMode: 'bad' }, context)).toThrow(/slideBrowserMode/);
    expect(() => decodeAppMenuState({ ...state, stageOutputEnabled: 1 }, context)).toThrow(/stageOutputEnabled/);
    expect(() => decodeAppMenuState({ ...state, undoLabel: 1 }, context)).toThrow(/undoLabel/);
    expect(() => decodeAppMenuState({ ...state, redoLabel: 'x'.repeat(201) }, context)).toThrow(/redoLabel/);
  });

  it('bounds NDI frame dimensions and audio buffers', () => {
    expect(() => assertNdiFrameDimensions(1, MAX_NDI_FRAME_DIMENSION)).not.toThrow();
    for (const [width, height] of [[0, 1], [1, 0], [1.1, 1], [MAX_NDI_FRAME_DIMENSION + 1, 1], [1, Infinity]]) {
      expect(() => assertNdiFrameDimensions(width, height)).toThrow(/dimensions/);
    }
    expect(() => assertNdiAudioShape(8000, 1, 0, 0)).not.toThrow();
    expect(() => assertNdiAudioShape(384000, 32, 2, 256)).not.toThrow();
    for (const args of [[7999, 1, 1, 4], [384001, 1, 1, 4], [8000, 0, 1, 4], [8000, 33, 1, 132], [8000, 1, -1, 4], [8000, 1, 1048577, 4]]) {
      expect(() => assertNdiAudioShape(...args as [number, number, number, number])).toThrow(/shape/);
    }
    expect(() => assertNdiAudioShape(8000, 2, 2, 15)).toThrow(/buffer/);
    expect(() => assertNdiAudioShape(8000, 2, 2, 12)).toThrow(/buffer/);
  });

  it('publishes and replaces agent services through the shared state', () => {
    const broker = {} as Parameters<typeof setAgentActionBroker>[0];
    const runtime = {} as Parameters<typeof setAgentRuntime>[0];
    const mcp = {} as Parameters<typeof setAgentMcpService>[0];
    setAgentActionBroker(broker);
    setAgentRuntime(runtime);
    setAgentMcpService(mcp);
    expect(getAgentActionBroker()).toBe(broker);
    expect(getAgentRuntime()).toBe(runtime);
    expect(getAgentMcpService()).toBe(mcp);
    setAgentActionBroker(null);
    setAgentRuntime(null);
    setAgentMcpService(null as never);
    expect(getAgentActionBroker()).toBeNull();
    expect(getAgentRuntime()).toBeNull();
    expect(getAgentMcpService()).toBeNull();
  });
});
