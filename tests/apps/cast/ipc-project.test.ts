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
import { listDeckBundleMediaEntries } from '../../../apps/cast/main/deck-bundle-archive';
import { createTestRepository } from '@lumacast/persistence-sqlite';

const archives = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../../apps/cast/main/deck-bundle-archive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../apps/cast/main/deck-bundle-archive')>()),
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
    exportBundle: vi.fn(async (_selection: unknown) => ({ items: [{ id: 'item' }], themes: [{ id: 'theme' }] }) as Record<string, unknown>),
    estimateBundleExport: vi.fn(async (_selection: unknown) => ({ contentCount: 2, byteSize: 1000, sources: [] as string[] })),
    inspectImportBundle: vi.fn(async (_bundle: unknown) => ({ exportedAt: 'now', contentCount: 1, conflicts: [], connections: [{ key: 'media:old', kind: 'media', name: 'old.png', usedIn: ['Song'], mediaType: 'image' }] }) as unknown),
    finalizeImportBundle: vi.fn(async (_bundle: unknown, _input: unknown) => ({ snapshot, pending: [] }) as unknown),
  };
  const mediaDerivatives = {
    invalidateMany: vi.fn(), scheduleBatch: vi.fn(),
    unfinished: vi.fn(async (assets: ReadonlyArray<{ id: string }>) => assets.map((asset) => asset.id)),
  };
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
    const selection = { itemIds: ['item'], stageIds: ['stage'] };
    await expect(handlers.exportBundle(event, bundlePath, selection)).resolves.toEqual({ filePath: bundlePath, contentCount: 2 });
    expect(repo.exportBundle).toHaveBeenCalledWith(selection);
    expect(archives.write).toHaveBeenCalledWith(bundlePath, { items: [{ id: 'item' }], themes: [{ id: 'theme' }] }, []);
    await expect(handlers.exportBundle(event, path.join(directory, 'ungranted'), selection)).rejects.toThrow(/not chosen/);
    await expect(handlers.exportBundle(event, bundlePath, { itemIds: ['item'], includeMedia: 1 } as never)).rejects.toThrow();
    await expect(handlers.exportBundle(event, bundlePath, ['item'] as never)).rejects.toThrow();
    await expect(handlers.exportBundle(event, bundlePath, { itemIds: 'item' } as never)).rejects.toThrow();
    await expect(handlers.exportBundle(event, bundlePath, null as never)).rejects.toThrow();
    expect(repo.exportBundle).toHaveBeenCalledOnce();
    expect(archives.write).toHaveBeenCalledOnce();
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
    pathGrants.grant('replacement-media', picture);
    const bundle = { items: [{ slides: [] }], themes: [] };
    archives.read.mockResolvedValue(bundle);
    const inspection = await repo.inspectImportBundle(bundle);
    await expect(handlers.inspectImportBundle(event, bundlePath)).resolves.toEqual(inspection);
    expect(repo.inspectImportBundle).toHaveBeenLastCalledWith(bundle);
    await expect(handlers.inspectImportBundle(event, '/ungranted')).rejects.toThrow(/not chosen/);
    await expect(handlers.inspectImportBundle(event, 5 as never)).rejects.toThrow();
    const replacement = { key: 'media:old', replacementPath: picture } as const;
    const decisions = [{ key: 'item:a', action: 'replace' }, { key: 'item:b', action: 'skip' }] as const;
    const input = { decisions: [...decisions], connections: [replacement, { key: 'overlay:x', targetId: 'overlay-1' }] };
    await expect(handlers.finalizeImportBundle(event, bundlePath, input)).resolves.toEqual({ snapshot, pending: [] });
    expect(mediaLibrary.adopt).toHaveBeenCalledWith(picture);
    expect(repo.finalizeImportBundle).toHaveBeenCalledWith(bundle, {
      decisions: input.decisions,
      connections: [{ ...replacement, replacementPath: `managed:${picture}` }, { key: 'overlay:x', targetId: 'overlay-1' }],
    });
    expect(mediaLibrary.withRepository).toHaveBeenCalledOnce();
    expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith([]);
    const finalize = (value: unknown, file = bundlePath) => handlers.finalizeImportBundle(event, file, value as never);
    await expect(finalize(null)).rejects.toThrow(/decisions|input/);
    await expect(finalize([{ source: 'old', action: 'leave' }])).rejects.toThrow();
    await expect(finalize({ decisions: [{ key: 'item:a', action: 'invalid' }], connections: [] })).rejects.toThrow();
    await expect(finalize({ decisions: [], connections: [{ ...replacement, replacementPath: '/ungranted' }] })).rejects.toThrow(/not chosen/);
    await expect(finalize({ decisions: [], connections: [replacement] }, '/ungranted.cst')).rejects.toThrow(/not chosen/);
    // The key has to be a media connection in the file.
    await expect(finalize({ decisions: [], connections: [{ ...replacement, key: 'media:unknown' }] })).rejects.toThrow('Nothing to replace for media:unknown');
    repo.inspectImportBundle.mockResolvedValueOnce({ exportedAt: 'now', contentCount: 1, conflicts: [], connections: [{ key: 'media:old', kind: 'media', name: 'old', usedIn: [] }] });
    await expect(finalize({ decisions: [], connections: [replacement] })).rejects.toThrow('Nothing to replace for media:old');
    repo.inspectImportBundle.mockResolvedValueOnce({ exportedAt: 'now', contentCount: 1, conflicts: [], connections: [{ key: 'media:old', kind: 'overlay', name: 'old', usedIn: [], mediaType: 'image' }] });
    await expect(finalize({ decisions: [], connections: [replacement] })).rejects.toThrow('Nothing to replace for media:old');
    expect(mediaLibrary.adopt).toHaveBeenCalledOnce();
    expect(repo.finalizeImportBundle).toHaveBeenCalledOnce();
  });

  it('rejects a replacement of the wrong media kind before copying any file', async () => {
    const { handlers, repo, pathGrants, mediaLibrary } = setup();
    const bundlePath = path.join(directory, 'show.cst');
    pathGrants.grant('bundle-import', bundlePath);
    pathGrants.grant('replacement-media', picture);
    archives.read.mockResolvedValue({ items: [], themes: [] });
    repo.inspectImportBundle.mockResolvedValue({ exportedAt: 'now', contentCount: 1, conflicts: [], connections: [
      { key: 'media:image', kind: 'media', name: 'a.png', usedIn: [], mediaType: 'image' },
      { key: 'media:video', kind: 'media', name: 'b.mp4', usedIn: [], mediaType: 'video' },
    ] });
    await expect(handlers.finalizeImportBundle(event, bundlePath, {
      decisions: [], connections: [{ key: 'media:image', replacementPath: picture }, { key: 'media:video', replacementPath: picture }],
    })).rejects.toThrow('Expected video media');
    expect(mediaLibrary.adopt).not.toHaveBeenCalled();
    expect(repo.finalizeImportBundle).not.toHaveBeenCalled();
  });

  it('exports media files only when asked and records them in the manifest', async () => {
    const { handlers, repo, pathGrants } = setup();
    const bundlePath = path.join(directory, 'with-media.cst');
    pathGrants.grant('bundle-export', bundlePath);
    const project = createTestRepository({ seed: false });
    try {
      const { itemId } = await project.repository.createItem({ type: 'presentation', title: 'Evening' });
      const manifest = await project.repository.exportBundle({ itemIds: [itemId] });
      manifest.mediaAssets = [
        { id: 'pic', type: 'image', name: 'pic', src: picture, width: null, height: null, duration: null },
        { id: 'gone', type: 'image', name: 'gone', src: path.join(directory, 'gone.png'), width: null, height: null, duration: null },
        { id: 'web', type: 'image', name: 'web', src: 'https://example.com/a.png', width: null, height: null, duration: null },
      ];
      const actual = await vi.importActual<typeof import('../../../apps/cast/main/deck-bundle-archive')>('../../../apps/cast/main/deck-bundle-archive');
      archives.write.mockImplementation(actual.writeDeckBundleArchive);
      repo.exportBundle.mockImplementation(async () => structuredClone(manifest) as never);

      await handlers.exportBundle(event, bundlePath, { itemIds: [itemId] });
      expect(await listDeckBundleMediaEntries(bundlePath)).toEqual([]);
      expect((await actual.readDeckBundleArchive(bundlePath)).mediaFiles).toBeUndefined();

      await expect(handlers.exportBundle(event, bundlePath, { itemIds: [itemId], includeMedia: true })).resolves.toEqual({ filePath: bundlePath, contentCount: 1 });
      const size = (await readFile(picture)).length;
      expect(await listDeckBundleMediaEntries(bundlePath)).toEqual([{ entry: 'media/picture.png', size }]);
      expect((await actual.readDeckBundleArchive(bundlePath)).mediaFiles).toEqual([{ source: picture, entry: 'media/picture.png', size }]);

      // Nothing readable to include: no media rows and no media entries.
      repo.exportBundle.mockImplementation(async () => ({ ...structuredClone(manifest), mediaAssets: [] }) as never);
      await handlers.exportBundle(event, bundlePath, { itemIds: [itemId], includeMedia: true });
      expect(await listDeckBundleMediaEntries(bundlePath)).toEqual([]);
      expect((await actual.readDeckBundleArchive(bundlePath)).mediaFiles).toBeUndefined();
    } finally {
      project.close();
      project.cleanup();
    }
  });

  it('takes bundled media out of the archive, checks its kind and imports the library copies', async () => {
    const { handlers, repo, pathGrants, mediaLibrary, mediaDerivatives, snapshot } = setup();
    const bundlePath = path.join(directory, 'media-import.cst');
    pathGrants.grant('bundle-import', bundlePath);
    const text = path.join(directory, 'not-an-image.png');
    await writeFile(text, 'plain text');
    const project = createTestRepository({ seed: false });
    try {
      const { itemId } = await project.repository.createItem({ type: 'presentation', title: 'Evening' });
      const manifest = await project.repository.exportBundle({ itemIds: [itemId] });
      manifest.mediaAssets = [
        { id: 'good', type: 'image', name: 'good', src: picture, width: null, height: null, duration: null },
        { id: 'bad', type: 'image', name: 'bad', src: text, width: null, height: null, duration: null },
      ];
      const actual = await vi.importActual<typeof import('../../../apps/cast/main/deck-bundle-archive')>('../../../apps/cast/main/deck-bundle-archive');
      manifest.mediaFiles = [
        { source: picture, entry: 'media/picture.png', size: (await readFile(picture)).length },
        { source: text, entry: 'media/not-an-image.png', size: 10 },
      ];
      await actual.writeDeckBundleArchive(bundlePath, manifest, [
        { entry: 'media/picture.png', path: picture },
        { entry: 'media/not-an-image.png', path: text },
      ]);
      archives.read.mockResolvedValue(manifest);
      repo.finalizeImportBundle.mockResolvedValue({ snapshot: { ...snapshot, mediaAssets: [{ id: 'imported' }] }, pending: [] });
      await handlers.finalizeImportBundle(event, bundlePath, { decisions: [], connections: [] });
      // Only the file that is really an image is adopted; the other stays missing.
      expect(mediaLibrary.adopt).toHaveBeenCalledOnce();
      const [imported] = repo.finalizeImportBundle.mock.calls[0] as [typeof manifest, unknown];
      expect(imported.mediaAssets!.map((asset) => asset.src)).toEqual([expect.stringMatching(/^managed:.*\.png$/), expect.stringMatching(/^cast-media:\/\/library\/[0-9a-f]{64}\.png$/)]);
      expect(imported.mediaFiles).toEqual([]);
      expect(mediaDerivatives.scheduleBatch).toHaveBeenCalledWith(['imported']);
    } finally {
      project.close();
      project.cleanup();
    }
  });

  it('estimates the export size, adding media bytes only when media is included', async () => {
    const { handlers, repo } = setup();
    const size = (await readFile(picture)).length;
    repo.estimateBundleExport.mockResolvedValue({ contentCount: 2, byteSize: 1000, sources: [picture, picture, path.join(directory, 'gone.png'), 'https://example.com/a.png'] });
    await expect(handlers.estimateBundleExport(event, { itemIds: ['item'] })).resolves.toEqual({ contentCount: 2, byteSize: 1000 });
    await expect(handlers.estimateBundleExport(event, { itemIds: ['item'], includeMedia: false })).resolves.toEqual({ contentCount: 2, byteSize: 1000 });
    await expect(handlers.estimateBundleExport(event, { itemIds: ['item'], includeMedia: true })).resolves.toEqual({ contentCount: 2, byteSize: 1000 + 2 * size });
    expect(repo.estimateBundleExport).toHaveBeenLastCalledWith({ itemIds: ['item'], includeMedia: true });
    await expect(handlers.estimateBundleExport(event, { itemIds: 'item' } as never)).rejects.toThrow();
    await expect(handlers.estimateBundleExport(event, null as never)).rejects.toThrow();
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
    archives.read.mockResolvedValue({ items: [], themes: [] });
    repo.finalizeImportBundle.mockResolvedValueOnce({ snapshot: { ...snapshot, mediaAssets: [{ id: 'imported' }] }, pending: [] });
    await handlers.finalizeImportBundle(event, '/picked/show.cst', { decisions: [{ key: 'item:a', action: 'keep-both' }], connections: [] });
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
