// @vitest-environment node
import { readFile, mkdtemp, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { neutralRecipe, geometryChanged, geometryKey, type Photo } from '@lumacast/photo-model';
import { PhotoService } from '../../../../packages/photo-library/src/service';
import { Commands } from '../../../../packages/photo-library/src/commands';
import { applyPhotoPatch, diffPhoto, diffRecipes, applyRecipes } from '../../../../packages/photo-library/src/journal-delta';
import { RemovedTrash, TRASH_RETENTION_MS } from '../../../../packages/photo-library/src/removed-trash';

async function library(count = 3) {
  const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-removed-'));
  const files: string[] = [];
  for (let i = 0; i < count; i++) {
    const file = path.join(dir, `p${i}.png`);
    await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gray' } }).png().toFile(file);
    files.push(file);
  }
  const catalogPath = path.join(dir, 'catalog.json');
  const service = await PhotoService.open(catalogPath);
  await service.importPaths(files);
  return { dir, files, catalogPath, service };
}

const recipe = (exposure: number) => ({ ...neutralRecipe(), exposure });

describe('journal deltas', () => {
  it('describes history pushes, pops, the 100-deep cap and clears as slices plus appended recipes', () => {
    const base = Array.from({ length: 100 }, (_, i) => recipe(i));
    expect(diffRecipes(base, base)).toBeUndefined();
    const pushed = [...base.slice(1), recipe(500)];
    const capped = diffRecipes(base, pushed)!;
    expect(capped).toMatchObject({ drop: 1, keep: 99 });
    expect(capped.add).toHaveLength(1);
    expect(applyRecipes(base, capped)).toEqual(pushed);
    const popped = base.slice(0, 98);
    expect(applyRecipes(base, diffRecipes(base, popped)!)).toEqual(popped);
    const cleared = diffRecipes(base, [])!;
    expect(applyRecipes(base, cleared)).toEqual([]);
    expect(() => applyRecipes([], { drop: 0, keep: 3, add: [] })).toThrow(/does not fit/);
  });

  it('journals only the changed fields of a photo, and reproduces it exactly when applied', async () => {
    const { service } = await library(1);
    const before = service.photosByIds([service.photoIds()[0]!])[0]!;
    await service.edit([{ id: before.id, expectedRevision: 0, patch: { exposure: 1 } }]);
    await service.metadata(before.id, { rating: 3 });
    const after = service.photo(before.id);
    const patch = diffPhoto(before, after)!;
    expect(Object.keys(patch.set ?? {}).sort()).toEqual(['rating', 'recipe', 'revision']);
    expect(patch.h?.add).toHaveLength(1);
    expect(applyPhotoPatch(before, patch)).toEqual(after);
    expect(diffPhoto(after, after)).toBeUndefined();
    // Dropped optional fields travel as `unset`.
    const withMissing: Photo = { ...after, missing: true };
    const cleared = diffPhoto(withMissing, after)!;
    expect(cleared.unset).toEqual(['missing']);
    expect(applyPhotoPatch(withMissing, cleared)).toEqual(after);
  });

  it('an edit to a photo with a full history writes a small journal line, not the whole record', async () => {
    const { catalogPath, service } = await library(1);
    const id = service.photoIds()[0]!;
    for (let i = 0; i < 60; i++) await service.edit([{ id, expectedRevision: i, patch: { exposure: (i % 40) / 10 } }]);
    const lines = (await readFile(`${catalogPath}.journal`, 'utf8')).trim().split('\n');
    const last = lines.at(-1)!;
    // The old format wrote the photo with all 60 history recipes (tens of KB) on every edit.
    expect(last.length).toBeLessThan(6_000);
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photo(id)).toEqual(service.photo(id));
    expect(reopened.photo(id).history).toHaveLength(60);
  });

  it('still replays journal lines written before patches existed (whole photos)', async () => {
    const { catalogPath, service } = await library(1);
    await service.checkpoint();
    const snapshot = JSON.parse(await readFile(catalogPath, 'utf8')) as { epoch: string; photos: Photo[] };
    const photo = { ...snapshot.photos[0]!, rating: 5 };
    const legacy = JSON.stringify({
      e: snapshot.epoch,
      a: { id: 'a1', time: new Date().toISOString(), source: 'UI', action: 'Update photo metadata' },
      up: [photo],
      rm: [],
    });
    await writeFile(`${catalogPath}.journal`, `${legacy}\n`);
    expect((await PhotoService.open(catalogPath)).photo(photo.id).rating).toBe(5);
  });

  it('treats a patch for an unknown photo as the end of the journal', async () => {
    const { catalogPath, service } = await library(2);
    await service.checkpoint();
    const [first] = service.photoIds();
    await service.metadata(first!, { rating: 4 });
    const snapshot = JSON.parse(await readFile(catalogPath, 'utf8')) as { epoch: string };
    const bad = JSON.stringify({
      e: snapshot.epoch,
      a: { id: 'a2', time: new Date().toISOString(), source: 'UI', action: 'bad' },
      up: [{ id: 'ghost', set: { rating: 1 } }],
      rm: [],
    });
    await appendFile(`${catalogPath}.journal`, `${bad}\n`);
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photo(first!).rating).toBe(4);
    expect(reopened.photoIds()).toHaveLength(2);
  });
});

describe('persisted removals ("Recently removed")', () => {
  it('survives a restart: the photo is listed and restored with its edits at its old position', async () => {
    const { catalogPath, service } = await library(3);
    const [a, b, c] = service.photoIds() as [string, string, string];
    await service.edit([{ id: b, expectedRevision: 0, patch: { exposure: 1.5 } }]);
    const edited = service.photo(b);
    await service.removeFromLibrary([b]);
    await service.close();

    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photoIds()).toEqual([a, c]);
    const [batch] = reopened.removedBatches();
    expect(batch).toMatchObject({ photoIds: [b], names: [edited.name] });
    expect(Date.parse(batch!.removedAt)).toBeGreaterThan(Date.now() - 60_000);

    await reopened.restoreToLibrary([b]);
    expect(reopened.photoIds()).toEqual([a, b, c]);
    expect(reopened.photo(b).recipe.exposure).toBe(1.5);
    expect(reopened.photo(b).history).toEqual(edited.history);
    expect(reopened.removedBatches()).toEqual([]);
    // Restoring cleared the file: a third launch lists nothing.
    expect((await PhotoService.open(catalogPath)).removedBatches()).toEqual([]);
  });

  it('keeps newest batches first and restores one batch without touching the others', async () => {
    const { catalogPath, service } = await library(3);
    const [a, b, c] = service.photoIds() as [string, string, string];
    await service.removeFromLibrary([a]);
    await service.removeFromLibrary([b, c]);
    const reopened = await PhotoService.open(catalogPath);
    const batches = reopened.removedBatches();
    expect(batches.map((batch) => batch.photoIds)).toEqual([[b, c], [a]]);
    await reopened.restoreToLibrary([a]);
    expect(reopened.removedBatches().map((batch) => batch.photoIds)).toEqual([[b, c]]);
  });

  it('marks a restored photo missing when its original moved while it was out of the library', async () => {
    const { catalogPath, service, files } = await library(1);
    const id = service.photoIds()[0]!;
    await service.removeFromLibrary([id]);
    await service.close();
    const { rm } = await import('node:fs/promises');
    await rm(files[0]!);
    const reopened = await PhotoService.open(catalogPath);
    await reopened.restoreToLibrary([id]);
    expect(reopened.photo(id).missing).toBe(true);
  });

  it('expires batches after 30 days and caps the file, without touching the catalog', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-trash-'));
    let clock = Date.UTC(2026, 0, 1);
    const trash = new RemovedTrash(path.join(dir, 'trash.json'), () => clock);
    const photo = { ...(await (async () => {
      const { service } = await library(1);
      return service.photo(service.photoIds()[0]!);
    })()) };
    trash.record([{ photo, index: 0 }]);
    await trash.save();
    clock += TRASH_RETENTION_MS - 1000;
    const stillThere = new RemovedTrash(path.join(dir, 'trash.json'), () => clock);
    await stillThere.load();
    expect(stillThere.list()).toHaveLength(1);
    clock += 2000;
    const expired = new RemovedTrash(path.join(dir, 'trash.json'), () => clock);
    await expired.load();
    expect(expired.list()).toEqual([]);
    await expired.save();
    await expect(readFile(path.join(dir, 'trash.json'))).rejects.toThrow();
  });

  it('a damaged trash file only costs recoverability: the catalog still opens', async () => {
    const { catalogPath, service } = await library(2);
    const id = service.photoIds()[0]!;
    await service.removeFromLibrary([id]);
    await service.close();
    await writeFile(`${catalogPath}.trash.json`, '{not json');
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photoIds()).toHaveLength(1);
    expect(reopened.removedBatches()).toEqual([]);
  });
});

describe('catalog delta', () => {
  it('answers a first request, or a version it does not know, with the full state', async () => {
    const { service } = await library(2);
    expect(service.delta().full?.photos).toHaveLength(2);
    expect(service.delta(5).full).not.toBeNull();
    const { version } = service.delta();
    expect(service.delta(version + 10).full).not.toBeNull();
  });

  it('reports only the photos an edit touched, and no order unless membership changed', async () => {
    const { service } = await library(3);
    const initial = service.delta();
    const [a, b] = service.photoIds() as [string, string];
    await service.metadata(a, { rating: 2 });
    const next = service.delta(initial.version);
    expect(next.full).toBeNull();
    expect(next.upserts.map((p) => p.id)).toEqual([a]);
    expect(next.upserts[0]!.rating).toBe(2);
    expect(next.removed).toEqual([]);
    expect(next.order).toBeNull();
    expect(next.version).toBeGreaterThan(initial.version);
    // Up to date: nothing changed.
    const idle = service.delta(next.version);
    expect(idle.upserts).toEqual([]);
    expect(idle.order).toBeNull();
    await service.removeFromLibrary([b]);
    const removal = service.delta(next.version);
    expect(removal.removed).toEqual([b]);
    expect(removal.order).toEqual(service.photoIds());
    await service.restoreToLibrary([b]);
    const restored = service.delta(next.version);
    expect(restored.removed).toEqual([]);
    expect(restored.upserts.map((p) => p.id)).toEqual([b]);
    expect(restored.order).toEqual(service.photoIds());
  });

  it('includes a missing-original flag change', async () => {
    const { service, files } = await library(1);
    const initial = service.delta();
    const { rm } = await import('node:fs/promises');
    await rm(files[0]!);
    await service.refreshMissing();
    const next = service.delta(initial.version);
    expect(next.upserts.map((p) => p.missing)).toEqual([true]);
  });
});

describe('command surface', () => {
  it('serves deltas and the removed list through Commands.run, validating arguments', async () => {
    const { service } = await library(2);
    const commands = new Commands(service, (async () => Buffer.alloc(0)) as never);
    const first = (await commands.run('get_app_delta', {})) as ReturnType<PhotoService['delta']>;
    expect(first.full?.photos).toHaveLength(2);
    const id = service.photoIds()[0]!;
    await commands.run('remove_photos_from_library', { ids: [id] });
    const next = (await commands.run('get_app_delta', { since: first.version })) as ReturnType<PhotoService['delta']>;
    expect(next.removed).toEqual([id]);
    expect(await commands.run('list_removed_photos')).toMatchObject([{ photoIds: [id] }]);
    await expect(commands.run('get_app_delta', { since: 'x' })).rejects.toThrow();
    await expect(commands.run('get_app_delta', { since: 1, extra: true })).rejects.toThrow();
  });
});

describe('idle checkpoints', () => {
  it('leaves a small journal for replay instead of rewriting the whole catalog, and folds a large one', async () => {
    const { catalogPath, service } = await library(2);
    await service.checkpoint();
    const [a] = service.photoIds() as [string];
    const snapshot = async () => readFile(catalogPath, 'utf8');
    const settled = snapshot();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await service.metadata(a, { rating: 1 });
      await vi.advanceTimersByTimeAsync(31_000);
      // One journal line: catalog.json is untouched and the journal still carries the edit.
      expect(await snapshot()).toBe(await settled);
      expect((await readFile(`${catalogPath}.journal`, 'utf8')).trim().split('\n')).toHaveLength(1);
      expect((await PhotoService.open(catalogPath)).photo(a).rating).toBe(1);

      for (let i = 0; i < 30; i++) await service.metadata(a, { rating: (i % 5) + 1 });
      await vi.advanceTimersByTimeAsync(31_000);
      await service.idle();
      // Past 25 lines the idle checkpoint folds the journal into the snapshot.
      expect(await snapshot()).not.toBe(await settled);
      await expect(readFile(`${catalogPath}.journal`, 'utf8')).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('geometry helpers', () => {
  it('reports a geometry change only when a geometry field really changes', () => {
    const base = neutralRecipe();
    expect(geometryChanged({ exposure: 1 }, base)).toBe(false);
    expect(geometryChanged({ rotation: 0 }, base)).toBe(false);
    expect(geometryChanged({ rotation: 1 }, base)).toBe(true);
    expect(geometryChanged({ flipX: true }, base)).toBe(true);
    expect(geometryKey({ ...base, rotation: 1 })).not.toBe(geometryKey(base));
    expect(geometryKey({ ...base, exposure: 3 })).toBe(geometryKey(base));
    expect(geometryKey(undefined)).toBe('');
  });
});
