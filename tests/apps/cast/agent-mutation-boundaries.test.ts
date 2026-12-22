import { decodeActionParams, SNAPSHOT_TABLE_KEYS, type AppSnapshot, type MainApi, type SnapshotPatch } from '@lumacast/protocol';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { describe, expect, it, vi } from 'vitest';
import { runAgentMutation } from '../../../apps/cast/renderer/application/agent/agent-mutation';
import { changeRows } from '../../../apps/cast/renderer/application/agent/change-rows';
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
      rows: [{ label: 'Name', before: 'Current', after: 'Renamed' }],
    });
    expect(invoke).toHaveBeenCalledWith(s.current);
    expect(s.changes).toEqual([{ kind: 'patch', patch }]);
    expect(s.batches).toEqual(['turn']);
    expect(await runAgentMutation(s.cast, 'playlist.rename', null, async () => patch))
      .toMatchObject({ ok: true, changed: { playlists: { deleted: ['old'] } } });
  });

  it('publishes what the database really answers to an import, keeping its rows and file paths local', async () => {
    const s = store();
    const { repository, close, cleanup } = createTestRepository({ seed: false });
    try {
      const presentationId = repository.createPresentation('Welcome').upserts.presentations![0].id;
      const manifest = repository.exportBundle({ itemIds: [presentationId], themeIds: [], overlayIds: [], stageIds: [], automationIds: [], includeMedia: false });
      const answer = repository.finalizeImportBundle(manifest, {
        decisions: [{ key: `presentation:${presentationId}`, action: 'keep-both' }], connections: [],
      });
      const pending = [{ key: 'media:/private/logo.png', kind: 'media' as const, name: 'logo.png', usedIn: ['Welcome'], mediaType: 'image' as const, cueIds: [], mediaAssetId: 'logo' }];
      const result = await runAgentMutation(s.cast, 'project.importBundle', 'turn', async () => ({ ...answer, pending }));
      expect(result).toEqual({
        ok: true, counts: expect.objectContaining({ presentations: 2 }),
        pending: [{ kind: 'media', name: 'logo.png', usedIn: ['Welcome'], cueIds: [], mediaAssetId: 'logo' }],
      });
      expect(JSON.stringify(result)).not.toContain('/private/');
      expect(s.changes).toEqual([{ kind: 'patch', patch: answer.patch }]);
    } finally { close(); cleanup(); }
    await expect(runAgentMutation(s.cast, 'project.importBundle', null, async () => ({ invalid: true }))).rejects.toThrow();
  });

  it('keeps project contents and recovery paths local while publishing a recovery', async () => {
    const s = store();
    const imported = snapshot('Imported');
    const counts = Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, key === 'playlists' ? 1 : 0]));
    expect(await runAgentMutation(s.cast, 'project.restoreBackup', 'batch', async () => ({
      snapshot: imported, retainedDatabasePath: '/private/recovery.sqlite',
    }))).toEqual({ ok: true, counts });
    expect(s.changes).toEqual([{ kind: 'recovery', snapshot: imported }]);
  });

  it('leaves history unchanged for null, ordinary results, and failed calls', async () => {
    const s = store();
    expect(await runAgentMutation(s.cast, 'clipboard.write', null, async () => null)).toBeNull();
    expect(await runAgentMutation(s.cast, 'clipboard.write', null, async () => ({ copied: true }))).toEqual({ copied: true });
    await expect(runAgentMutation(s.cast, 'playlist.rename', null, async () => { throw new Error('RPC failed'); })).rejects.toThrow('RPC failed');
    expect(s.changes).toEqual([undefined, undefined]);
  });
});

describe('what a change looks like to a person', () => {
  const before = {
    ...snapshot('Sunday'),
    lyrics: [{ id: 'song', title: 'Morning Light' }],
    slides: [{ id: 's1', order: 0, lyricId: 'song' }, { id: 's2', order: 1, lyricId: 'song' }],
    slideElements: [
      { id: 'e1', slideId: 's1', type: 'text', payload: { text: 'First line\nTeh sun is rising' } },
      { id: 'e2', slideId: 's2', type: 'text', payload: { text: 'Second' } },
    ],
  } as unknown as AppSnapshot;
  const patch = (upserts: object, deletes: object = {}) => ({ version: 1, upserts, deletes }) as unknown as SnapshotPatch;
  const element = (index: number, payload: object) => ({ ...before.slideElements[index], payload });

  it('shows only the line that changed, in slide order, and skips what kept its text', () => {
    expect(changeRows(before, patch({ slideElements: [
      element(1, { text: 'Second verse' }), element(0, { text: 'First line\nThe sun is rising' }),
    ] }))).toEqual([
      { label: 'Slide 1', before: 'Teh sun is rising', after: 'The sun is rising' },
      { label: 'Slide 2', before: 'Second', after: 'Second verse' },
    ]);
    expect(changeRows(before, patch({ slideElements: [element(1, { text: 'Second', visible: false })] }))).toEqual([]);
  });

  it('names what was created or deleted once, without the slides that came or went with it', () => {
    expect(changeRows(before, patch({
      lyrics: [{ id: 'new', title: 'New Song' }], slides: [{ id: 'n1', order: 0, lyricId: 'new' }, { id: 's3', order: 2, lyricId: 'song' }],
    }))).toEqual([{ label: 'New Song' }, { label: 'Slide 3' }]);
    expect(changeRows(before, patch({}, { lyrics: ['song'], slides: ['s1', 's2'] }))).toEqual([{ label: 'Morning Light' }]);
    expect(changeRows(before, patch({}, { slides: ['s2'] }))).toEqual([{ label: 'Slide 2' }]);
  });

  it('stays small and never fails a change that has been made', () => {
    const playlists = Array.from({ length: 30 }, (_, index) => ({ id: `p${index}`, name: 'x'.repeat(200) }));
    const rows = changeRows(before, patch({ playlists }));
    expect(rows).toHaveLength(12);
    expect(rows[0].label).toHaveLength(80);
    expect(changeRows(before, { version: 1 } as unknown as SnapshotPatch)).toEqual([]);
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
