import { SNAPSHOT_TABLE_KEYS, type AppSnapshot, type SnapshotPatch } from '@lumacast/protocol';
import type { SlideElement } from '@lumacast/composition';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAgentMutation } from '../../../apps/cast/renderer/application/agent/agent-mutation';

function project(name: string): AppSnapshot {
  return {
    presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [],
    overlays: [], presentationThemes: [], lyricThemes: [], overlayThemes: [],
    stages: [], playlistEntries: [], cues: [], automations: [], triggerBindings: [],
    playlists: [{ id: 'playlist', name, icon: null, order: 0, createdAt: '', updatedAt: '' }],
  };
}

function rename(name: string): SnapshotPatch {
  return { version: 1, upserts: { playlists: project(name).playlists }, deletes: {} };
}

const projectSummary = {
  ok: true,
  counts: Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, key === 'playlists' ? 1 : 0])),
};

async function setup(initial: AppSnapshot | null = project('Original')) {
  // The queue and both history stacks live for the lifetime of the module.
  vi.resetModules();
  const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
  const api = { applySnapshotPatch: vi.fn(), restoreFromSnapshot: vi.fn() };
  vi.stubGlobal('castApi', api);
  const state = useAppStore.getState;
  const cast = state();
  if (initial) await cast.mutate(async () => initial);
  const name = () => state().snapshot?.playlists[0]?.name;
  const write = (value: string, batchId: string | null = 'turn') =>
    runAgentMutation(cast, 'playlist.rename', batchId, async () => rename(value));
  return { cast, api, state, name, write };
}

afterEach(() => vi.unstubAllGlobals());

describe('agent mutations in Cast history', () => {
  it('names edits, groups a draft save, and clears redo after a new edit', async () => {
    const { cast, state, name } = await setup();
    await cast.mutatePatch(async () => rename('First'), { batchId: 'save-1', label: 'save automation' });
    await cast.mutatePatch(async () => rename('Second'), { batchId: 'save-1', label: 'save automation' });
    expect(state()).toMatchObject({ canUndo: true, undoLabel: 'Undo save automation' });
    await cast.undo();
    expect(name()).toBe('Original');
    expect(state().redoLabel).toBe('Redo save automation');
    await cast.mutatePatch(async () => rename('Third'));
    expect(state()).toMatchObject({ canRedo: false, redoLabel: 'Redo', undoLabel: 'Undo rename playlist' });
  });

  it('names a step from the rows a patch wrote without reading the rest of the project', async () => {
    const untouched = vi.fn();
    const row = (id: string, name: string, order: number) => ({ ...project(name).playlists[0], id, order });
    const others = Array.from({ length: 20 }, (_, index) => ({ ...row(`other-${index}`, 'Other', index), toJSON: untouched }));
    const { cast, state } = await setup({ ...project('Original'), playlists: [...others, row('playlist', 'Original', 20)] });
    const write = (patch: Partial<SnapshotPatch>) => cast.mutatePatch(async () => ({ version: 1, upserts: {}, deletes: {}, ...patch }));

    await write({ upserts: { playlists: [row('playlist', 'Original', 20)] } });
    expect(state().canUndo).toBe(false);
    await write({ upserts: { playlists: [row('playlist', 'Renamed', 20)] } });
    expect(state().undoLabel).toBe('Undo rename playlist');
    await write({ upserts: { playlists: [row('playlist', 'Renamed', 21)] } });
    expect(state().undoLabel).toBe('Undo edit playlist');
    await write({ upserts: { playlists: [row('added', 'Added', 22)] } });
    expect(state().undoLabel).toBe('Undo add playlist');
    await write({ deletes: { playlists: ['added'] } });
    expect(state().undoLabel).toBe('Undo delete playlist');
    expect(untouched).not.toHaveBeenCalled();
  });

  it('disables an unsafe history step without consuming it', async () => {
    const { cast, state, api, name } = await setup();
    await cast.mutatePatch(async () => rename('First'));
    cast.setHistoryGuard((current, target) => current.playlists[0].name === target.playlists[0].name);
    expect(state().canUndo).toBe(false);
    await cast.undo();
    expect(name()).toBe('First');
    expect(api.applySnapshotPatch).not.toHaveBeenCalled();
    cast.setHistoryGuard(null);
    expect(state().canUndo).toBe(true);
    await cast.undo();
    expect(name()).toBe('Original');
  });
  it('runs the RPC after earlier writes and publishes its changes before the next write', async () => {
    const { cast, name } = await setup();
    const events: string[] = [];
    const before = cast.mutatePatch(async () => {
      events.push('first');
      await Promise.resolve();
      return rename('First');
    });
    const agent = runAgentMutation(cast, 'playlist.rename', null, async (current) => {
      events.push(current.playlists[0].name);
      await Promise.resolve();
      return rename('Agent');
    });
    const after = cast.mutatePatch(async () => {
      events.push(name() ?? 'missing');
      return rename('Last');
    });
    await Promise.all([before, agent, after]);
    expect(events).toEqual(['first', 'First', 'Agent']);
    expect(await agent).toEqual({
      ok: true,
      changed: { playlists: { upserted: ['playlist'], deleted: [] } },
      rows: [{ label: 'Name', before: 'First', after: 'Agent' }],
    });
    expect(name()).toBe('Last');
    await cast.undo();
    expect(name()).toBe('Agent');
    await cast.undo();
    expect(name()).toBe('First');
  });

  it('keeps a user edit during a prompt separate from both runs of the same agent batch', async () => {
    const { cast, state, name, write } = await setup();
    await write('First');
    await write('Second');
    expect(state().canUndo).toBe(true);
    await cast.mutatePatch(async () => rename('User'));
    await write('Third');
    await write('Fourth');

    for (const expected of ['User', 'Second', 'Original']) {
      await cast.undo();
      expect(name()).toBe(expected);
    }
    expect(state().canUndo).toBe(false);
    for (const expected of ['Second', 'User', 'Fourth']) {
      await cast.redo();
      expect(name()).toBe(expected);
    }
  });

  it('splits different batches and a resumed batch after undo', async () => {
    const { cast, state, name, write } = await setup();
    await write('A', 'a');
    await write('B', 'b');
    await cast.undo();
    expect(name()).toBe('A');
    await write('C', 'b');
    expect(state().canRedo).toBe(false);
    await cast.undo();
    expect(name()).toBe('A');
  });

  it('applies item results and returns their ids and names without echoing whole records', async () => {
    const { cast, state } = await setup();
    const item = { id: 'new', title: 'Deck', order: 0, createdAt: '', updatedAt: '' };
    const patch = { version: 2, upserts: { presentations: [item] }, deletes: {} };
    const result = await runAgentMutation(cast, 'item.create', null, async () => ({ itemId: 'new', patch }));
    expect(result).toEqual({ ok: true, itemId: 'new', changed: { presentations: { upserted: ['new'], deleted: [] } }, rows: [{ label: 'Deck' }] });
    expect(state().snapshot?.presentations).toEqual([item]);
  });

  it('publishes an import and undoes and redoes only what it changed', async () => {
    const { cast, api, name } = await setup();
    const result = await runAgentMutation(cast, 'project.importBundle', null, async () => (
      { snapshot: project('Imported'), patch: rename('Imported'), pending: [] }
    ));
    expect(result).toEqual({ ...projectSummary, pending: [] });
    expect(name()).toBe('Imported');
    await cast.undo();
    expect(api.applySnapshotPatch).toHaveBeenCalledWith(rename('Original'));
    expect(api.restoreFromSnapshot).not.toHaveBeenCalled();
    expect(name()).toBe('Original');
    await cast.redo();
    expect(name()).toBe('Imported');
  });

  it('preserves history on failure and clears both stacks only after successful database recovery', async () => {
    const { cast, state, name, write } = await setup();
    await write('One', null);
    await write('Two', null);
    await cast.undo();
    await expect(runAgentMutation(cast, 'project.restoreBackup', 'turn', async () => {
      throw new Error('Bad backup');
    })).rejects.toThrow('Bad backup');
    expect(state()).toMatchObject({ canUndo: true, canRedo: true });
    expect(name()).toBe('One');

    const restored = { snapshot: project('Recovered'), retainedDatabasePath: 'previous.sqlite' };
    const result = await runAgentMutation(cast, 'project.restoreBackup', 'turn', async () => restored);
    expect(result).toEqual(projectSummary);
    expect(name()).toBe('Recovered');
    expect(state()).toMatchObject({ canUndo: false, canRedo: false });
    await write('New edit');
    await cast.undo();
    expect(name()).toBe('Recovered');
    expect(state().canUndo).toBe(false);
  });

  it('does not run before load or create undo entries for cancelled and non-project actions', async () => {
    const { cast, state } = await setup(null);
    const invoke = vi.fn(async () => rename('Unavailable'));
    await expect(runAgentMutation(cast, 'playlist.rename', null, invoke)).rejects.toThrow(/not loaded/);
    expect(invoke).not.toHaveBeenCalled();
    await cast.mutate(async () => project('Loaded'));
    await runAgentMutation(cast, 'project.restoreBackup', 'turn', async () => null);
    await runAgentMutation(cast, 'clipboard.write', 'turn', async () => undefined);
    expect(state().canUndo).toBe(false);
  });
});

describe('history limited to what was edited', () => {
  const row = (id: string, name: string) => ({ ...project(name).playlists[0], id });
  const put = (id: string, name: string): SnapshotPatch => ({ version: 1, upserts: { playlists: [row(id, name)] }, deletes: {} });

  it('undoes and redoes a batch through only the rows it changed', async () => {
    const { cast, api, state } = await setup();
    const batch = { batchId: 'batch' };
    await cast.mutatePatch(async () => put('playlist', 'First'), batch);
    await cast.mutatePatch(async () => put('added', 'Added'), batch);
    await cast.mutatePatch(async () => put('playlist', 'Second'), batch);
    await cast.undo();
    expect(api.restoreFromSnapshot).not.toHaveBeenCalled();
    expect(api.applySnapshotPatch).toHaveBeenLastCalledWith(expect.objectContaining({
      upserts: { playlists: [row('playlist', 'Original')] }, deletes: { playlists: ['added'] },
    }));
    expect(state().snapshot).toMatchObject(project('Original'));
    expect(state().canUndo).toBe(false);
    await cast.redo();
    expect(state().snapshot?.playlists).toEqual([row('playlist', 'Second'), row('added', 'Added')]);
  });

  it('restores a row that a batch changed and then deleted', async () => {
    const { cast, state } = await setup();
    await cast.mutatePatch(async () => put('playlist', 'Changed'), { batchId: 'batch' });
    await cast.mutatePatch(async () => ({ version: 2, upserts: {}, deletes: { playlists: ['playlist'] } }), { batchId: 'batch' });
    await cast.undo();
    expect(state().snapshot).toMatchObject(project('Original'));
    await cast.redo();
    expect(state().snapshot?.playlists).toEqual([]);
  });

  it('drops a step the database refuses, and the one below it still works', async () => {
    const { cast, api, state, name } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await cast.mutatePatch(async () => rename('First'));
    await cast.mutatePatch(async () => rename('Second'));
    api.applySnapshotPatch.mockRejectedValueOnce(new Error("Error invoking remote method 'cast:applySnapshotPatch': Error: FOREIGN KEY constraint failed"));
    await cast.undo();
    expect(state()).toMatchObject({ canUndo: true, canRedo: false, statusText: 'Undo skipped, the project has changed since' });
    expect(name()).toBe('Second');
    await cast.undo();
    expect(name()).toBe('Original');
    vi.restoreAllMocks();
  });
});

describe('media library adoption', () => {
  function mediaRows(src: string, updatedAt: string): Pick<AppSnapshot, 'mediaAssets' | 'slides'> {
    return {
      mediaAssets: [{
        id: 'asset', type: 'image', src, name: 'Photo', width: null, height: null,
        duration: null, codec: null, order: 0, createdAt: '', updatedAt,
      }],
      slides: [{
        id: 'slide', presentationId: 'deck', kind: 'presentation', backgroundSource: 'local',
        background: { type: 'image', src, mediaAssetId: 'asset', fit: 'cover' },
        lyricId: null, presentationThemeId: null, lyricThemeId: null, overlayThemeId: null,
        overlayId: null, stageId: null, width: 1920, height: 1080, notes: '', order: 0, createdAt: '', updatedAt,
      }],
    };
  }

  const initial = { ...project('Loaded'), ...mediaRows('external', '1') };
  const adoption = { version: 1, upserts: mediaRows('adopted', '2'), deletes: {} };
  const derivative = { version: 2, upserts: { mediaAssets: initial.mediaAssets }, deletes: {} };

  function owner(src: string, updatedAt: string, name: string, x: number) {
    const image: SlideElement = {
      id: 'image', slideId: 'theme:slide', type: 'image', payload: { src }, x, y: 0,
      width: 10, height: 10, rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '1', updatedAt: '1',
    };
    const group: SlideElement = { ...image, id: 'group', type: 'group', payload: { children: [image] }, updatedAt };
    return {
      id: 'theme', slideId: 'theme:slide', name, width: 1920, height: 1080, order: 0, createdAt: '1', updatedAt,
      background: mediaRows(src, updatedAt).slides[0].background, elements: [group],
    };
  }

  it.each(['edit', 'adoption'])('preserves edits and surviving references with %s queued first', async (first) => {
    const original = owner('external', '1', 'Original', 0);
    const adopted = owner('adopted', '2', 'Original', 0);
    const { cast, state, api } = await setup({ ...initial, presentationThemes: [original] });
    const edit = () => cast.mutatePatch(async () => {
      const src = state().snapshot!.mediaAssets[0].src;
      const slides = [{ ...mediaRows(src, '3').slides[0], notes: 'New notes' }];
      const presentationThemes = [owner(src, '3', 'Edited', 50)];
      return { version: 3, upserts: { slides, presentationThemes }, deletes: {} };
    });
    const adopt = () => cast.applyPatchLocally({
      ...adoption, upserts: { ...adoption.upserts, presentationThemes: [adopted] },
    }, 'library');
    await Promise.all(first === 'edit' ? [edit(), adopt()] : [adopt(), edit()]);
    const edited = {
      slides: [{ ...mediaRows('adopted', '3').slides[0], notes: 'New notes' }],
      presentationThemes: [owner('adopted', '3', 'Edited', 50)],
    };
    expect(state().snapshot).toMatchObject(edited);
    await cast.undo();
    expect(api.applySnapshotPatch.mock.calls[0][0].upserts).toMatchObject({
      slides: [{ notes: '', background: { src: 'adopted' } }],
      presentationThemes: [{ name: 'Original', elements: [{ payload: { children: [{ payload: { src: 'adopted' } }] } }] }],
    });
    expect(state().canUndo).toBe(false);
    await cast.redo();
    expect(api.applySnapshotPatch.mock.calls[1][0].upserts).toMatchObject(edited);
    expect(state().snapshot).toMatchObject(edited);
  });

  it('never recreates deleted rows and rebases the patch that restores them', async () => {
    const { cast, state, api } = await setup({ ...initial, stages: [owner('external', '1', 'Stage', 0)] });
    const deleted = cast.mutatePatch(async () => ({
      version: 2, upserts: {}, deletes: { slides: ['slide'], stages: ['theme'] },
    }));
    const migrated = cast.applyPatchLocally({
      ...adoption, upserts: { ...adoption.upserts, stages: [owner('adopted', '2', 'Stage', 0)] },
    }, 'library');
    await Promise.all([deleted, migrated]);
    expect(state().snapshot).toMatchObject({ slides: [], stages: [], mediaAssets: adoption.upserts.mediaAssets });
    await cast.undo();
    expect(api.applySnapshotPatch.mock.calls[0][0].upserts).toMatchObject({
      slides: [{ background: { src: 'adopted' } }], stages: [{ background: { src: 'adopted' } }],
    });
  });

  it('repairs stale linked backgrounds without overwriting a later replacement', async () => {
    const stale = mediaRows('stale', '1').slides[0];
    const replacement = { ...mediaRows('chosen', '3').slides[0], id: 'second' };
    const { cast, state } = await setup({ ...initial, slides: [stale, replacement] });
    const [updated] = adoption.upserts.slides;
    await cast.applyPatchLocally({
      ...adoption, upserts: { ...adoption.upserts, slides: [updated, { ...updated, id: 'second' }] },
    }, 'library');
    expect(state().snapshot?.slides).toEqual([updated, replacement]);
  });

  it.each(['patch', 'snapshot'])('rebases %s redo entries and their inverses without changing unrelated links', async (kind) => {
    const other = { ...initial.slides[0], id: 'other', background: {
      type: 'image' as const, src: 'external', fit: 'cover' as const, mediaAssetId: 'other-asset',
    } };
    const original = { ...initial, slides: [...initial.slides, other] };
    const { cast, state, api } = await setup(original);
    const slides = [{ ...initial.slides[0], notes: 'Edited' }, other];
    if (kind === 'snapshot') await cast.mutate(async () => ({ ...original, slides }));
    else await cast.mutatePatch(async () => ({ version: 2, upserts: { slides }, deletes: {} }));
    await cast.undo();
    await cast.applyPatchLocally(adoption, 'library');
    expect(state().canRedo).toBe(true);
    await cast.redo();
    await cast.undo();
    const writes = kind === 'patch'
      ? api.applySnapshotPatch.mock.calls.slice(1).map(([patch]) => patch.upserts)
      : api.restoreFromSnapshot.mock.calls.slice(1).map(([snapshot]) => snapshot);
    for (const [index, notes] of ['Edited', ''].entries()) {
      expect(writes[index]).toMatchObject({ slides: [{ notes, background: { src: 'adopted' } }, other] });
      if (kind === 'snapshot') expect(writes[index].mediaAssets[0].src).toBe('adopted');
    }
  });

  it('rebases undo when a queued full snapshot already includes the adopted source', async () => {
    const { cast, api } = await setup(initial);
    const edit = cast.mutate(async () => ({ ...project('New'), ...adoption.upserts }));
    const migrated = cast.applyPatchLocally(adoption, 'library');
    await Promise.all([edit, migrated]);
    await cast.undo();
    expect(api.restoreFromSnapshot.mock.calls[0][0]).toMatchObject({
      mediaAssets: [{ src: 'adopted' }], slides: [{ background: { src: 'adopted' } }],
    });
  });

  it.each([
    ['replace', 'edit'], ['replace', 'adoption'], ['delete', 'edit'], ['delete', 'adoption'],
    ['replace', 'completed edit'], ['delete', 'completed edit'],
  ])('rebases undo for asset %s with %s queued first', async (operation, first) => {
    const { cast, state, api } = await setup(initial);
    const replacement = mediaRows('replacement', '3');
    const change: SnapshotPatch = operation === 'replace'
      ? { version: 3, upserts: replacement, deletes: {} }
      : { version: 3, upserts: {}, deletes: { mediaAssets: ['asset'] } };
    const edit = () => cast.mutatePatch(async () => change);
    const adopt = () => cast.applyPatchLocally(adoption, 'library');
    if (first === 'completed edit') {
      await edit();
      await cast.applyPatchLocally(adoption, 'library', 'external');
    } else {
      await Promise.all(first === 'edit' ? [edit(), adopt()] : [adopt(), edit()]);
    }

    // Deleting an asset does not remove the slide's stored source.
    const after = operation === 'replace' ? replacement : { mediaAssets: [], slides: adoption.upserts.slides };
    expect(state().snapshot).toMatchObject(after);
    await cast.undo();
    const inverse = api.applySnapshotPatch.mock.calls[0][0];
    expect(inverse.upserts.mediaAssets[0].src).toBe('adopted');
    if (operation === 'replace') expect(inverse.upserts.slides[0].background.src).toBe('adopted');
    expect(state().snapshot).toMatchObject({
      mediaAssets: [{ src: 'adopted' }], slides: [{ background: { src: 'adopted' } }],
    });
    await cast.redo();
    expect(api.applySnapshotPatch.mock.calls[1][0]).toEqual(change);
    expect(state().snapshot).toMatchObject(after);
  });

  it.each(['patch', 'snapshot'])('drops revoked thumbnails on %s undo and redo after replacement', async (kind) => {
    const first = { ...initial.mediaAssets[0], thumbnailSrc: 'first-preview' };
    const second = { ...first, src: 'replacement', thumbnailSrc: 'second-preview' };
    const { cast, state, api } = await setup({ ...initial, mediaAssets: [first] });
    if (kind === 'snapshot') await cast.mutate(async () => ({ ...initial, mediaAssets: [second] }));
    else await cast.mutatePatch(async () => ({ version: 2, upserts: { mediaAssets: [second] }, deletes: {} }));
    await cast.undo();
    expect(state().snapshot?.mediaAssets[0]).toMatchObject({ src: first.src });
    expect(state().snapshot?.mediaAssets[0]).not.toHaveProperty('thumbnailSrc');
    await cast.redo();
    expect(state().snapshot?.mediaAssets[0]).toMatchObject({ src: second.src });
    expect(state().snapshot?.mediaAssets[0]).not.toHaveProperty('thumbnailSrc');
    const writes = kind === 'patch'
      ? api.applySnapshotPatch.mock.calls.map(([patch]) => patch.upserts)
      : api.restoreFromSnapshot.mock.calls.map(([snapshot]) => snapshot);
    for (const write of writes) expect(write.mediaAssets[0]).not.toHaveProperty('thumbnailSrc');
  });

  it('uses a newer thumbnail for an unchanged source and drops it when undoing deletion', async () => {
    const original = { ...initial.mediaAssets[0], thumbnailSrc: 'obsolete' };
    const { cast, state } = await setup({ ...initial, mediaAssets: [original] });
    await cast.mutate(async () => ({ ...initial, mediaAssets: [{ ...original, name: 'Renamed' }] }));
    await cast.applyPatchLocally({
      version: 3, upserts: { mediaAssets: [{ ...original, name: 'Renamed', thumbnailSrc: 'current' }] }, deletes: {},
    });
    await cast.undo();
    expect(state().snapshot?.mediaAssets[0]).toMatchObject({ name: 'Photo', thumbnailSrc: 'current' });
    await cast.mutatePatch(async () => ({ version: 4, upserts: {}, deletes: { mediaAssets: ['asset'] } }));
    await cast.undo();
    expect(state().snapshot?.mediaAssets[0]).not.toHaveProperty('thumbnailSrc');
  });

  it.each([false, true])('accepts repointed rows and rejects stale derivative sources (deferred %s)', async (deferred) => {
    const { cast, state } = await setup(deferred ? null : initial);
    await cast.applyPatchLocally(adoption, 'library');
    await cast.applyPatchLocally(derivative);
    if (deferred) {
      vi.stubGlobal('window', { setTimeout, clearTimeout, castApi: { getSnapshot: async () => initial } });
      await cast.retrySnapshotLoad();
    }
    expect(state().snapshot).toMatchObject(adoption.upserts);
    expect(state().canUndo).toBe(false);
  });

  it('preserves deferred repoints when a Strict Mode remount starts another snapshot load', async () => {
    const { cast, state } = await setup(null);
    vi.stubGlobal('window', { setTimeout, clearTimeout, castApi: { getSnapshot: async () => initial } });
    await cast.applyPatchLocally(adoption, 'library');
    await Promise.all([cast.retrySnapshotLoad(), cast.retrySnapshotLoad()]);
    expect(state().snapshot).toMatchObject(adoption.upserts);
  });

  it('ignores delayed repoints for newer or deleted assets, including their slide changes', async () => {
    const newer = { ...initial, ...mediaRows('replacement', '3') };
    const { cast, state } = await setup(newer);
    await cast.applyPatchLocally(adoption, 'library');
    expect(state().snapshot).toBe(newer);
    await cast.mutatePatch(async () => ({ version: 3, upserts: {}, deletes: { mediaAssets: ['asset'] } }));
    await cast.applyPatchLocally(adoption, 'library');
    expect(state().snapshot).toMatchObject({ slides: newer.slides, mediaAssets: [] });
  });
});
