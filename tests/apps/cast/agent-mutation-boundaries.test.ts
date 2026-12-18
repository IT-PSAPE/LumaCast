import { decodeActionParams, SNAPSHOT_TABLE_KEYS, type AppSnapshot, type MainApi, type SnapshotPatch } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { runAgentMutation } from '../../../apps/cast/renderer/application/agent/agent-mutation';
import { resolveAssetIdReferences, UnknownMediaAssetError } from '../../../apps/cast/renderer/application/agent/asset-id-resolution';
import { invokeRpc } from '../../../apps/cast/renderer/application/agent/rpc-invokers';
import type { AppStoreState } from '../../../apps/cast/renderer/contexts/app-store';

function snapshot(name: string): AppSnapshot {
  return {
    presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [],
    overlays: [], presentationThemes: [], lyricThemes: [], overlayThemes: [],
    stages: [], playlistEntries: [], cues: [], automations: [], triggerBindings: [],
    playbackSchedules: [], slideTags: [], timers: [],
    playlists: [{ id: 'playlist', name, icon: null, order: 0, createdAt: '', updatedAt: '' }],
  };
}

describe('agent mutation boundaries', () => {
  function store() {
    const current = snapshot('Current');
    const changes: unknown[] = [];
    const batches: (string | null)[] = [];
    const mutateWithResult = vi.fn(async (run: (state: AppSnapshot) => Promise<{ result: unknown; change?: unknown }>, batch: string | null) => {
      batches.push(batch);
      const response = await run(current);
      changes.push(response.change);
      return response.result;
    });
    return { current, changes, batches, cast: { mutateWithResult } as unknown as Pick<AppStoreState, 'mutateWithResult'> };
  }

  it('publishes patches while returning only affected ids to the agent', async () => {
    const s = store();
    const patch: SnapshotPatch = {
      version: 1, upserts: { playlists: snapshot('Renamed').playlists }, deletes: { playlists: ['old'] },
    };
    const invoke = vi.fn(async () => ({ itemId: 'item', patch }));
    expect(await runAgentMutation(s.cast, 'playlist.rename', 'turn', invoke)).toEqual({
      ok: true, itemId: 'item', changed: { playlists: { upserted: ['playlist'], deleted: ['old'] } },
    });
    expect(invoke).toHaveBeenCalledWith(s.current);
    expect(s.changes).toEqual([{ kind: 'patch', patch }]);
    expect(s.batches).toEqual(['turn']);
    expect(await runAgentMutation(s.cast, 'playlist.rename', null, async () => patch))
      .toMatchObject({ ok: true, changed: { playlists: { deleted: ['old'] } } });
  });

  it('keeps project contents and recovery paths local while publishing full snapshots', async () => {
    const s = store();
    const imported = snapshot('Imported');
    const counts = Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, key === 'playlists' ? 1 : 0]));
    expect(await runAgentMutation(s.cast, 'project.importBundle', null, async () => imported)).toEqual({ ok: true, counts });
    expect(await runAgentMutation(s.cast, 'project.restoreBackup', 'batch', async () => ({
      snapshot: imported, retainedDatabasePath: '/private/recovery.sqlite',
    }))).toEqual({ ok: true, counts });
    expect(s.changes).toEqual([{ kind: 'snapshot', snapshot: imported }, { kind: 'recovery', snapshot: imported }]);
    await expect(runAgentMutation(s.cast, 'project.importBundle', null, async () => ({ invalid: true }))).rejects.toThrow();
  });

  it('leaves history unchanged for null, ordinary results, and failed calls', async () => {
    const s = store();
    expect(await runAgentMutation(s.cast, 'clipboard.write', null, async () => null)).toBeNull();
    expect(await runAgentMutation(s.cast, 'clipboard.write', null, async () => ({ copied: true }))).toEqual({ copied: true });
    await expect(runAgentMutation(s.cast, 'playlist.rename', null, async () => { throw new Error('RPC failed'); })).rejects.toThrow('RPC failed');
    expect(s.changes).toEqual([undefined, undefined]);
  });
});

describe('agent media references and RPC bridge', () => {
  it('rejects injected media links and paths in agent element writes', () => {
    const context = { boundary: 'agent-action', operation: 'element.create', path: '' } as const;
    const input = { slideId: 'slide', type: 'image', x: 0, y: 0, width: 100, height: 100 };
    expect(decodeActionParams('element.create', { ...input, payload: { assetId: 'picture' } }, context))
      .toMatchObject({ payload: { assetId: 'picture' } });
    expect(() => decodeActionParams('element.create', {
      ...input, payload: { assetId: 'picture', mediaAssetId: 'another' },
    }, context)).toThrow();
    expect(() => decodeActionParams('element.create', {
      ...input, payload: { assetId: 'picture', src: '/private/file.png' },
    }, context)).toThrow();
    const update = decodeActionParams('element.update', { id: 'element', payload: { assetId: 'picture' } }, context);
    expect(resolveAssetIdReferences(update, (id) => id === 'picture' ? 'cast-media:picture' : null))
      .toEqual({ id: 'element', payload: { src: 'cast-media:picture', mediaAssetId: 'picture' } });
    expect(() => decodeActionParams('element.update', {
      id: 'element', payload: { assetId: 'picture', mediaAssetId: 'another' },
    }, context)).toThrow();
  });
  it('resolves nested image and video references without mutating the model input', () => {
    const input = {
      background: { type: 'image', assetId: 'picture' },
      elements: [{ type: 'video', payload: { assetId: 'movie', volume: 0.5 } },
        { type: 'image', payload: { src: 'already-masked', assetId: 'ignored' } }],
    };
    const resolve = vi.fn((id: string) => ({ picture: 'cast-media:picture', movie: 'cast-media:movie' })[id] ?? null);
    expect(resolveAssetIdReferences(input, resolve)).toEqual({
      background: { type: 'image', src: 'cast-media:picture', mediaAssetId: 'picture' },
      elements: [{ type: 'video', payload: { src: 'cast-media:movie', volume: 0.5, mediaAssetId: 'movie' } },
        { type: 'image', payload: { src: 'already-masked', assetId: 'ignored' } }],
    });
    expect(input.background).toEqual({ type: 'image', assetId: 'picture' });
    expect(resolve.mock.calls).toEqual([['picture'], ['movie']]);
    expect(() => resolveAssetIdReferences({ type: 'image', assetId: 'missing' }, resolve)).toThrow(UnknownMediaAssetError);
  });

  it('keeps the bridge receiver and rejects missing methods', async () => {
    const api = { marker: 'receiver', writeClipboardText: vi.fn(function (this: { marker: string }, value: string) {
      return Promise.resolve(this.marker + value);
    }) };
    await expect(invokeRpc(api as unknown as MainApi, 'writeClipboardText', [' text'])).resolves.toBe('receiver text');
    await expect(invokeRpc({} as MainApi, 'writeClipboardText', [])).rejects.toThrow('castApi.writeClipboardText is unavailable');
  });
});
