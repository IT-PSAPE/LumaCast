import './fixtures/ipc-harness';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PROJECT_BACKUP_COLUMN_SPECS, PROJECT_BACKUP_FORMAT, PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION, PROJECT_BACKUP_VERSION, SNAPSHOT_TABLE_KEYS } from '@lumacast/protocol';
import { createProjectHandlers } from '../../../apps/cast/main/ipc/project';
import { buildMediaDerivativePatchReconcilePlan } from '../../../apps/cast/main/ipc/media-reconcile';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { maskManagedMediaSource, resolveManagedMedia, revokeAllManagedMedia } from '../../../apps/cast/main/media-capability';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';

const archives = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../../apps/cast/main/deck-bundle-archive', () => ({
  readDeckBundleArchive: archives.read,
  writeDeckBundleArchive: archives.write,
}));

let directory: string;
let picture: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cast-ipc-project-'));
  picture = path.join(directory, 'picture.png');
  await writeFile(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });
afterEach(() => { revokeAllManagedMedia(); vi.resetAllMocks(); });

function emptySnapshot() {
  return Object.fromEntries(SNAPSHOT_TABLE_KEYS.map((key) => [key, []])) as unknown as Parameters<ReturnType<typeof createProjectHandlers>['restoreFromSnapshot']>[1];
}

function setup() {
  const snapshot = emptySnapshot();
  const repo = {
    getSnapshot: vi.fn(async () => snapshot),
    getMediaAsset: vi.fn(async (_id: string) => null as { id: string; src: string } | null),
    applyPatch: vi.fn(async () => {}),
    restoreFromSnapshot: vi.fn(async (value: typeof snapshot) => value),
    restoreProjectBackup: vi.fn(async () => snapshot),
    getProjectOverview: vi.fn(() => ({ count: 3 })),
    searchContent: vi.fn(() => ['result']),
    exportBundle: vi.fn(async () => ({ items: [{ id: 'item' }] })),
    inspectImportBundle: vi.fn(async () => ({ brokenReferences: [{ source: 'old', elementTypes: ['image'] }] })),
    finalizeImportBundle: vi.fn(async () => snapshot),
  };
  const mediaDerivatives = { invalidateMany: vi.fn(), scheduleBatch: vi.fn() };
  const mediaLibrary = {
    withRepository: vi.fn(async (_repo: unknown, run: (original: typeof repo) => unknown) => run(repo)),
    adopt: vi.fn(async (src: string) => `managed:${src}`),
  };
  const pathGrants = createPathGrantRegistry();
  const showSaveDialogForEvent = vi.fn();
  const showOpenDialogForEvent = vi.fn();
  const reportPersistenceProgress = vi.fn();
  const ctx = {
    repo, mediaLibrary, mediaDerivatives, pathGrants, reportPersistenceProgress, showSaveDialogForEvent, showOpenDialogForEvent,
    getSnapshotWithHeartbeat: repo.getSnapshot,
    sanitizeSuggestedFileBaseName: (name: string, fallback: string) => name.replace(/[/\\]/g, '').trim() || fallback,
    sanitizeSuggestedBundleName: (name: string) => name.trim() || 'cast-deck',
    ensureFileExtension: (file: string, ext: string) => file.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? file : `${file}.${ext}`,
    ensureBundleExtension: (file: string) => file.toLowerCase().endsWith('.cst') ? file : `${file}.cst`,
  } as unknown as IpcContext;
  return { ctx, repo, mediaDerivatives, mediaLibrary, pathGrants, showSaveDialogForEvent, showOpenDialogForEvent, reportPersistenceProgress, snapshot, handlers: createProjectHandlers(ctx) };
}

const event = {} as never;

describe('project IPC', () => {
  it('reconciles changed, added, deleted and unchanged media only after a successful patch', async () => {
    const { ctx, repo, handlers, mediaDerivatives } = setup();
    repo.getMediaAsset.mockImplementation(async (id) => id === 'new' ? null : { id, src: `/${id}-old.png` });
    const patch = {
      version: 3,
      upserts: { mediaAssets: [
        { id: 'same', type: 'image', src: '/same-old.png' },
        { id: 'changed', type: 'image', src: '/changed-new.png' },
        { id: 'new', type: 'image', src: '/new.png' },
      ] },
      deletes: { mediaAssets: ['deleted'] },
    } as never;
    await expect(buildMediaDerivativePatchReconcilePlan(ctx.repo, patch)).resolves.toEqual({ invalidateIds: ['deleted', 'changed'], scheduleIds: ['changed', 'new'] });
    repo.getMediaAsset.mockClear();
    await handlers.applySnapshotPatch(event, patch);
    expect(repo.applyPatch).toHaveBeenCalledWith(patch);
    expect(repo.getMediaAsset).toHaveBeenCalledTimes(3);
    expect(mediaDerivatives.invalidateMany).toHaveBeenCalledWith(['deleted', 'changed']);
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith(['changed', 'new']);
    repo.applyPatch.mockRejectedValueOnce(new Error('write failed'));
    await expect(handlers.applySnapshotPatch(event, patch)).rejects.toThrow('write failed');
    await expect(handlers.applySnapshotPatch(event, { version: 3, upserts: { mediaAssets: [null] }, deletes: {} } as never)).rejects.toThrow();
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledTimes(1);
    await expect(buildMediaDerivativePatchReconcilePlan(ctx.repo, { version: 4, upserts: {}, deletes: {} })).resolves.toEqual({ invalidateIds: [], scheduleIds: [] });
  });

  it('compares restored snapshots and preserves derivatives for unchanged sources', async () => {
    const { handlers, repo, mediaDerivatives, snapshot } = setup();
    const before = { ...snapshot, mediaAssets: [
      { id: 'removed', src: '/removed.png' }, { id: 'changed', src: '/old.png' }, { id: 'same', src: '/same.png' },
    ] } as never;
    const after = { ...snapshot, mediaAssets: [
      { id: 'changed', src: '/new.png' }, { id: 'same', src: '/same.png' }, { id: 'added', src: '/added.png' },
    ] } as never;
    repo.getSnapshot.mockResolvedValueOnce(before);
    repo.restoreFromSnapshot.mockResolvedValueOnce(after);
    await expect(handlers.restoreFromSnapshot(event, after)).resolves.toBe(after);
    expect(mediaDerivatives.invalidateMany).toHaveBeenCalledWith(['removed', 'changed']);
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith(['changed', 'added']);
    await expect(handlers.restoreFromSnapshot(event, { mediaAssets: [] } as never)).rejects.toThrow();
    expect(repo.restoreFromSnapshot).toHaveBeenCalledOnce();
    await expect(handlers.getSnapshot(event)).resolves.toBe(snapshot);
    expect(handlers.getProjectOverview(event)).toEqual({ count: 3 });
    expect(handlers.searchContent(event, { query: 'song', limit: 5 })).toEqual(['result']);
    expect(() => handlers.searchContent(event, { query: '' })).toThrow();
  });

  it('grants paths only after a successful picker and validates export options', async () => {
    const { handlers, repo, pathGrants, showSaveDialogForEvent, showOpenDialogForEvent } = setup();
    const bundlePath = path.join(directory, 'show.cst');
    showSaveDialogForEvent.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: '' }).mockResolvedValueOnce({ canceled: false, filePath: bundlePath.slice(0, -4) });
    await expect(handlers.chooseBundleExportPath(event, 'Show')).resolves.toBeNull();
    await expect(handlers.chooseBundleExportPath(event, 'Show')).resolves.toBeNull();
    await expect(handlers.chooseBundleExportPath(event, 'Show')).resolves.toBe(bundlePath);
    expect(showSaveDialogForEvent).toHaveBeenCalledWith(event, expect.objectContaining({ defaultPath: 'Show.cst' }));
    expect(pathGrants.isGranted('bundle-export', bundlePath)).toBe(true);
    await expect(handlers.exportBundle(event, ['item'], bundlePath, { includeStages: true })).resolves.toEqual({ filePath: bundlePath, itemCount: 1 });
    expect(repo.exportBundle).toHaveBeenCalledWith(['item'], { includeStages: true });
    expect(archives.write).toHaveBeenCalledWith(bundlePath, { items: [{ id: 'item' }] });
    await expect(handlers.exportBundle(event, ['item'], path.join(directory, 'ungranted'))).rejects.toThrow(/not chosen/);
    await expect(handlers.exportBundle(event, ['item'], bundlePath, { includeStages: 1 } as never)).rejects.toThrow();
    showOpenDialogForEvent.mockResolvedValueOnce({ canceled: true, filePaths: [bundlePath] }).mockResolvedValueOnce({ canceled: false, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: [bundlePath] });
    await expect(handlers.chooseBundleImportPath(event)).resolves.toBeNull();
    await expect(handlers.chooseBundleImportPath(event)).resolves.toBeNull();
    await expect(handlers.chooseBundleImportPath(event)).resolves.toBe(bundlePath);
    expect(pathGrants.isGranted('bundle-import', bundlePath)).toBe(true);
  });

  it('writes selected text to the chosen path and handles cancellation and invalid input', async () => {
    const { handlers, showSaveDialogForEvent } = setup();
    const target = path.join(directory, 'lyrics');
    const input = { suggestedName: 'Lyrics', extension: 'txt', filterName: 'Text', text: 'Verse\nChorus' };
    showSaveDialogForEvent.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: target });
    await expect(handlers.exportTextFile(event, input)).resolves.toBeNull();
    await expect(handlers.exportTextFile(event, input)).resolves.toEqual({ path: `${target}.txt` });
    await expect(readFile(`${target}.txt`, 'utf8')).resolves.toBe(input.text);
    await expect(handlers.exportTextFile(event, { ...input, extension: '../txt' })).rejects.toThrow();
    expect(showSaveDialogForEvent).toHaveBeenCalledTimes(2);
  });

  it('validates replacement kinds and grants before importing, adopting only eligible files', async () => {
    const { handlers, repo, pathGrants, mediaLibrary, mediaDerivatives, showOpenDialogForEvent, snapshot } = setup();
    const bundlePath = path.join(directory, 'show.cst');
    showOpenDialogForEvent.mockResolvedValueOnce({ canceled: false, filePaths: [picture] });
    await expect(handlers.chooseImportReplacementMediaPath(event, 'image')).resolves.toBe(picture);
    await expect(handlers.chooseImportReplacementMediaPath(event, 'other' as never)).rejects.toThrow(/kind/);
    pathGrants.grant('bundle-import', bundlePath);
    const bundle = { items: ['item'] };
    archives.read.mockResolvedValue(bundle);
    await expect(handlers.inspectImportBundle(event, bundlePath)).resolves.toEqual({ brokenReferences: [{ source: 'old', elementTypes: ['image'] }] });
    await expect(handlers.inspectImportBundle(event, '/ungranted')).rejects.toThrow(/not chosen/);
    const replacement = { source: 'old', action: 'replace', replacementPath: picture } as const;
    await expect(handlers.finalizeImportBundle(event, bundlePath, [replacement, { source: 'other', action: 'leave' }])).resolves.toBe(snapshot);
    expect(mediaLibrary.adopt).toHaveBeenCalledWith(picture);
    expect(repo.finalizeImportBundle).toHaveBeenCalledWith(bundle, [
      { ...replacement, replacementPath: `managed:${picture}` }, { source: 'other', action: 'leave' },
    ]);
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith([]);
    await expect(handlers.finalizeImportBundle(event, bundlePath, null as never)).rejects.toThrow(/decisions/);
    await expect(handlers.finalizeImportBundle(event, bundlePath, [{ ...replacement, action: 'invalid' } as never])).rejects.toThrow();
    await expect(handlers.finalizeImportBundle(event, bundlePath, [{ ...replacement, replacementPath: '/ungranted' }])).rejects.toThrow(/not chosen/);
    await expect(handlers.finalizeImportBundle(event, bundlePath, [{ ...replacement, source: 'unknown' }])).rejects.toThrow(/one media kind/);
    repo.inspectImportBundle.mockResolvedValueOnce({ brokenReferences: [{ source: 'old', elementTypes: ['image', 'video'] }] });
    await expect(handlers.finalizeImportBundle(event, bundlePath, [replacement])).rejects.toThrow(/one media kind/);
    expect(mediaLibrary.adopt).toHaveBeenCalledOnce();
    expect(repo.finalizeImportBundle).toHaveBeenCalledOnce();
  });

  it('deduplicates media lookups and schedules imported assets', async () => {
    const { ctx, repo, handlers, mediaDerivatives, snapshot, pathGrants, showOpenDialogForEvent } = setup();
    repo.getMediaAsset.mockResolvedValue({ id: 'same', src: '/same.png' });
    const patch = {
      version: 2, upserts: { mediaAssets: [{ id: 'same', src: '/same.png' }, { id: 'same', src: '/same.png' }] }, deletes: {},
    } as never;
    await expect(buildMediaDerivativePatchReconcilePlan(ctx.repo, patch)).resolves.toEqual({ invalidateIds: [], scheduleIds: [] });
    expect(repo.getMediaAsset).toHaveBeenCalledOnce();
    showOpenDialogForEvent.mockResolvedValueOnce({ canceled: true, filePaths: ['/ignored.png'] })
      .mockResolvedValueOnce({ canceled: false, filePaths: [] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ['/picked/video.mp4'] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ['/picked/audio.mp3'] });
    await expect(handlers.chooseImportReplacementMediaPath(event, 'image')).resolves.toBeNull();
    await expect(handlers.chooseImportReplacementMediaPath(event, 'image')).resolves.toBeNull();
    await expect(handlers.chooseImportReplacementMediaPath(event, 'video')).resolves.toBe('/picked/video.mp4');
    await expect(handlers.chooseImportReplacementMediaPath(event, 'audio')).resolves.toBe('/picked/audio.mp3');
    expect(pathGrants.isGranted('replacement-media', '/picked/video.mp4')).toBe(true);
    expect(pathGrants.isGranted('replacement-media', '/picked/audio.mp3')).toBe(true);
    pathGrants.grant('bundle-import', '/picked/show.cst');
    archives.read.mockResolvedValue({ items: [] });
    repo.finalizeImportBundle.mockResolvedValueOnce({ ...snapshot, mediaAssets: [{ id: 'imported' }] } as never);
    await handlers.finalizeImportBundle(event, '/picked/show.cst', [{ source: 'old', action: 'remove' }]);
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith(['imported']);
  });

  it('validates a backup before recovery and revokes prior media capabilities after success', async () => {
    const { handlers, repo, reportPersistenceProgress, snapshot } = setup();
    const tables: Record<string, unknown[]> = Object.fromEntries(Object.keys(PROJECT_BACKUP_COLUMN_SPECS).map((key) => [key, []]));
    tables.playlists = [{ id: 'playlist', name: 'Sunday', icon: null, order_index: 0, created_at: 'now', updated_at: 'now' }];
    const backup = { format: PROJECT_BACKUP_FORMAT, version: PROJECT_BACKUP_VERSION, schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION, tables } as never;
    const media = maskManagedMediaSource('/old/project.png', 'image');
    await expect(handlers.restoreProjectBackup(event, {} as never)).rejects.toThrow(/restoreProjectBackup/);
    expect(repo.restoreProjectBackup).not.toHaveBeenCalled();
    expect(resolveManagedMedia(media).ok).toBe(true);
    await expect(handlers.restoreProjectBackup(event, backup)).resolves.toBe(snapshot);
    expect(repo.restoreProjectBackup).toHaveBeenCalledWith(backup);
    expect(reportPersistenceProgress).toHaveBeenCalledWith(expect.objectContaining({ operation: 'restoreProjectBackup', phase: 'validation', completed: 1, total: 1 }));
    expect(resolveManagedMedia(media)).toEqual({ ok: false, reason: 'revoked-id' });
  });
});
