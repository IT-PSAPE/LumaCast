// @vitest-environment jsdom
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let store: typeof import('../../../apps/cast/renderer/contexts/app-store').useAppStore;

function project(name = 'Original'): AppSnapshot {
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function bridge() {
  return {
    getSnapshot: vi.fn(async () => project()),
    applySnapshotPatch: vi.fn(async (_patch: SnapshotPatch) => {}),
    restoreFromSnapshot: vi.fn(async (_snapshot: AppSnapshot) => {}),
    setNdiOutputEnabled: vi.fn(async () => ({ audience: true, stage: false, 'aux-1': false, 'aux-2': false })),
    updateNdiOutputConfig: vi.fn(async () => store.getState().ndiOutputConfigs),
  };
}

let api: ReturnType<typeof bridge>;
const state = () => store.getState();
const name = () => state().snapshot?.playlists[0]?.name;

beforeAll(async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  ({ useAppStore: store } = await import('../../../apps/cast/renderer/contexts/app-store'));
});

beforeEach(async () => {
  api = bridge();
  vi.stubGlobal('castApi', api);
  await state().retrySnapshotLoad();
  await state().mutateWithResult(async () => ({ result: null, change: { kind: 'recovery', snapshot: project() } }), null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

describe('Cast project mutation workflow', () => {
  it('serializes writes, keeps the queue usable after rejection, and records reversible edits', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reported = vi.fn();
    const { setCastErrorReporter } = await import('../../../apps/cast/renderer/runtime/cast-gateway');
    const unregister = setCastErrorReporter(reported);
    const first = deferred<SnapshotPatch>();
    const events: string[] = [];
    const one = state().mutatePatch(async () => { events.push('first'); return first.promise; });
    const failure = state().mutate(async () => { events.push('failure'); throw new Error('write failed'); });
    const handled = expect(failure).rejects.toThrow('write failed');
    const last = state().mutateWithResult(async (current) => {
      events.push(current.playlists[0].name);
      return { result: 'saved', change: { kind: 'patch', patch: rename('Last') } };
    }, null);
    await Promise.resolve();
    expect(events).toEqual(['first']);
    first.resolve(rename('First'));
    await one;
    await handled;
    expect(await last).toBe('saved');
    expect(events).toEqual(['first', 'failure', 'First']);
    expect(name()).toBe('Last');
    expect(state()).toMatchObject({ canUndo: true, canRedo: false, statusText: 'Operation failed' });
    expect(reported).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ label: 'Save changes', message: 'write failed' }));
    const { wasErrorShown } = await import('../../../apps/cast/renderer/runtime/readable-error');
    const copy = new Error('no room');
    await expect(state().mutatePatch(async () => { throw copy; }, { action: 'Import media' })).rejects.toBe(copy);
    expect(reported).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'Import media', message: 'no room' }));
    expect(wasErrorShown(copy)).toBe(true);
    unregister();
    await state().undo();
    expect(name()).toBe('First');
    await state().undo();
    expect(name()).toBe('Original');
    await state().redo();
    expect(name()).toBe('First');
    await state().redo();
    expect(name()).toBe('Last');
    expect(api.applySnapshotPatch).toHaveBeenCalledTimes(4);
  });

  it('preserves entries on failed undo and redo, and clears redo after a fresh edit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await state().mutatePatch(async () => rename('Edited'));
    api.applySnapshotPatch.mockRejectedValueOnce(new Error('undo offline'));
    await state().undo();
    expect(state()).toMatchObject({ canUndo: true, canRedo: false, statusText: 'Undo failed' });
    expect(name()).toBe('Edited');
    await state().undo();
    api.applySnapshotPatch.mockRejectedValueOnce(new Error('redo offline'));
    await state().redo();
    expect(state()).toMatchObject({ canUndo: false, canRedo: true, statusText: 'Redo failed' });
    expect(name()).toBe('Original');
    await state().redo();
    await state().undo();
    await state().mutatePatch(async () => rename('Different'));
    expect(state()).toMatchObject({ canUndo: true, canRedo: false });
    await state().redo();
    expect(name()).toBe('Different');
  });

  it('restores full snapshots and keeps failed full-snapshot history available', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await state().mutate(async () => project('Imported'));
    api.restoreFromSnapshot.mockRejectedValueOnce(new Error('restore failed'));
    await state().undo();
    expect(name()).toBe('Imported');
    expect(state().canUndo).toBe(true);
    await state().undo();
    expect(api.restoreFromSnapshot).toHaveBeenLastCalledWith(project());
    expect(name()).toBe('Original');
    await state().redo();
    expect(api.restoreFromSnapshot).toHaveBeenLastCalledWith(project('Imported'));
    expect(name()).toBe('Imported');
  });

  it('bounds history, and groups only adjacent writes from the same batch', async () => {
    const batch = (value: string, id: string | null) =>
      state().mutateWithResult(async () => ({ result: null, change: { kind: 'patch', patch: rename(value) } }), id);
    for (let index = 1; index <= 51; index++) await batch(String(index), null);
    for (let index = 0; index < 50; index++) await state().undo();
    expect(name()).toBe('1');
    expect(state().canUndo).toBe(false);
    await batch('Agent A', 'turn');
    await batch('Agent B', 'turn');
    await batch('User', null);
    await batch('Agent C', 'turn');
    await state().undo();
    expect(name()).toBe('User');
    await state().undo();
    expect(name()).toBe('Agent B');
    await state().undo();
    expect(name()).toBe('1');
    expect(state().canUndo).toBe(false);
  });

  it('rejects a missing snapshot and does not enqueue a failed patch as history', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.getSnapshot.mockRejectedValueOnce(new Error('unavailable'));
    await state().retrySnapshotLoad();
    const action = vi.fn(async () => ({ result: 1 }));
    await expect(state().mutateWithResult(action, null)).rejects.toThrow('Project snapshot is not loaded');
    expect(action).not.toHaveBeenCalled();
    await expect(state().mutatePatch(async () => rename('Missing'))).rejects.toThrow(/Snapshot not loaded/);
    expect(state().canUndo).toBe(false);
    await state().retrySnapshotLoad();
    expect(name()).toBe('Original');
  });

  it('tracks nested operations and status priorities through success and failure', async () => {
    state().setStatusText('Saved');
    state().setStatusText('Saved');
    expect(state()).toMatchObject({ statusText: 'Saved', statusSeq: 2, statusTextSource: 'default' });
    state().setMediaDerivativeStatusText('Preparing media');
    expect(state()).toMatchObject({ statusText: 'Preparing media', statusTextSource: 'media-derivatives' });
    const outer = deferred<void>();
    const inner = deferred<void>();
    const first = state().runOperation('Outer', () => outer.promise);
    const second = state().runOperation('Inner', () => inner.promise);
    state().setMediaDerivativeStatusText('Background');
    expect(state().statusText).toBe('Preparing media');
    state().handlePersistenceProgress({ operation: 'restoreProjectBackup', phase: 'working' });
    expect(state()).toMatchObject({ statusText: 'Restoring project', statusTextSource: 'persistence' });
    state().setMediaDerivativeStatusText(null);
    expect(state().statusText).toBe('Restoring project');
    inner.reject(new Error('failed'));
    await expect(second).rejects.toThrow('failed');
    expect(state().isRunningOperation).toBe(true);
    outer.resolve();
    await first;
    expect(state()).toMatchObject({ isRunningOperation: false, operationText: null });
    state().handlePersistenceProgress({ operation: 'restoreProjectBackup', phase: 'complete' });
    expect(state()).toMatchObject({ statusText: 'Ready', statusTextSource: 'default' });
    state().setMediaDerivativeStatusText('Preparing media');
    state().setMediaDerivativeStatusText(null);
    expect(state()).toMatchObject({ statusText: 'Ready', statusTextSource: 'default' });
    state().setStatusText('Saved');
    state().handlePersistenceProgress({ operation: 'load', phase: 'complete' });
    state().handlePersistenceProgress({ operation: 'restoreProjectBackup', phase: 'complete' });
    expect(state().statusText).toBe('Saved');
  });
});

describe('Cast startup and settings', () => {
  it('times out an inactive load, resets the watchdog on progress, and retries successfully', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    const pending = deferred<AppSnapshot>();
    api.getSnapshot.mockReturnValueOnce(pending.promise);
    const load = state().retrySnapshotLoad();
    expect(state().isLoadingSnapshot).toBe(true);
    await vi.advanceTimersByTimeAsync(14_000);
    state().handlePersistenceProgress({ operation: 'load', phase: 'working' });
    expect(state()).toMatchObject({ statusText: 'Loading project data', statusTextSource: 'persistence' });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(state().isLoadingSnapshot).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await load;
    expect(state()).toMatchObject({
      snapshot: null, isLoadingSnapshot: false, snapshotLoadError: 'Timed out while loading project data.',
    });
    pending.resolve(project('Too late'));
    await state().retrySnapshotLoad();
    expect(state()).toMatchObject({ isLoadingSnapshot: false, snapshotLoadError: null, statusText: 'Ready' });
    expect(name()).toBe('Original');
  });

  it('ignores superseded load failures after the current load succeeds', async () => {
    const first = deferred<AppSnapshot>();
    const second = deferred<AppSnapshot>();
    api.getSnapshot.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const stale = state().retrySnapshotLoad();
    const current = state().retrySnapshotLoad();
    second.resolve(project('Current'));
    await current;
    first.reject(new Error('old request'));
    await stale;
    expect(name()).toBe('Current');
    expect(state().snapshotLoadError).toBeNull();
  });

  it('handles non-Error load failures and clears them on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.getSnapshot.mockRejectedValueOnce('database unavailable');
    await state().retrySnapshotLoad();
    expect(state()).toMatchObject({ snapshot: null, snapshotLoadError: 'database unavailable', statusText: 'Failed to load data' });
    await state().retrySnapshotLoad();
    expect(state()).toMatchObject({ snapshotLoadError: null, isLoadingSnapshot: false });
  });

  it('persists theme choices and resolves system changes only in system mode', () => {
    state().setThemeMode('system');
    state().setSystemPref('light');
    expect(state()).toMatchObject({ themeMode: 'system', resolvedTheme: 'light' });
    expect(window.localStorage.getItem('cast-theme-mode')).toBe('system');
    state().setThemeMode('dark');
    state().setSystemPref('light');
    expect(state().resolvedTheme).toBe('dark');
    state().setThemeMode('light');
    state().setSystemPref('dark');
    expect(state().resolvedTheme).toBe('light');
    window.localStorage.removeItem('cast-theme-mode');
  });

  it('updates NDI state and config after success and preserves them on failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await state().setNdiOutputEnabled('audience', true);
    expect(state().ndiOutputState.audience).toBe(true);
    api.setNdiOutputEnabled.mockRejectedValueOnce(new Error('unavailable'));
    await expect(state().setNdiOutputEnabled('stage', true)).rejects.toThrow('unavailable');
    expect(state()).toMatchObject({ statusText: 'Failed to toggle stage output', ndiOutputState: { audience: true, stage: false } });
    const configs = { ...state().ndiOutputConfigs, stage: { senderName: 'Stage', withAlpha: true } };
    api.updateNdiOutputConfig.mockResolvedValueOnce(configs);
    state().updateNdiOutputConfig('stage', { senderName: 'Stage', withAlpha: true });
    await Promise.resolve();
    expect(state().ndiOutputConfigs.stage).toEqual(configs.stage);
    api.updateNdiOutputConfig.mockRejectedValueOnce(new Error('offline'));
    state().updateNdiOutputConfig('stage', { senderName: 'Other' });
    await vi.waitFor(() => expect(state().statusText).toBe('Failed to update stage config'));
    expect(state().ndiOutputConfigs.stage).toEqual(configs.stage);
  });
});

describe('Cast background media updates', () => {
  const asset = {
    id: 'asset', type: 'image' as const, src: 'original', name: 'Photo', width: null, height: null,
    duration: null, codec: null, order: 0, createdAt: '1', updatedAt: '1',
  };

  it('applies only derivative rows whose source is still current and ignores background deletions', async () => {
    await state().mutate(async () => ({ ...project(), mediaAssets: [asset] }));
    const initial = state().snapshot;
    const stale = { ...asset, src: 'old' };
    const result = await state().applyPatchLocally({
      version: 2, upserts: { mediaAssets: [stale] }, deletes: { mediaAssets: ['asset'] },
    });
    expect(result).toBe(initial);
    expect(state().snapshot?.mediaAssets).toEqual([asset]);
    const deletion = await state().applyPatchLocally({ version: 2, upserts: {}, deletes: { mediaAssets: ['asset'] } });
    expect(deletion).toBe(initial);

    await state().applyPatchLocally({
      version: 3, upserts: { mediaAssets: [{ ...asset, thumbnailSrc: 'preview' }, stale], playlists: project('Updated').playlists },
      deletes: { mediaAssets: ['asset'] },
    });
    expect(state().snapshot?.mediaAssets).toEqual([{ ...asset, thumbnailSrc: 'preview' }]);
    expect(name()).toBe('Updated');
    await state().applyPatchLocally({ version: 4, upserts: { playlists: project('Other').playlists }, deletes: {} });
    expect(name()).toBe('Other');
  });

  it('ignores already adopted and missing assets without changing current links', async () => {
    await state().mutate(async () => ({ ...project(), mediaAssets: [asset] }));
    const before = state().snapshot;
    await state().applyPatchLocally({ version: 2, upserts: { mediaAssets: [asset] }, deletes: {} }, 'library');
    await state().applyPatchLocally({ version: 3, upserts: { mediaAssets: [{ ...asset, id: 'deleted' }] }, deletes: {} }, 'library');
    await state().applyPatchLocally({ version: 4, upserts: {}, deletes: {} }, 'library');
    expect(state().snapshot).toBe(before);
  });

  it('discards deferred patches when startup fails and a later retry loads clean data', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.getSnapshot.mockRejectedValueOnce(new Error('unavailable'));
    await state().retrySnapshotLoad();
    await state().applyPatchLocally({ version: 1, upserts: { playlists: project('Stale').playlists }, deletes: {} });
    api.getSnapshot.mockRejectedValueOnce(new Error('still unavailable'));
    await state().retrySnapshotLoad();
    await state().retrySnapshotLoad();
    expect(name()).toBe('Original');
  });
});
