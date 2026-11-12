// @vitest-environment node
import { appendFile, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PhotoService } from '../../../../packages/photo-library/src/service';

async function library(count = 3) {
  const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-journal-'));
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

describe('catalog journal', () => {
  it('replays edits that were never folded into catalog.json', async () => {
    const { catalogPath, service } = await library();
    await service.checkpoint();
    const [first] = service.state().photos;
    await service.edit([{ id: first!.id, expectedRevision: 0, patch: { exposure: 1 } }]);
    await service.metadata(first!.id, { rating: 4 });
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photo(first!.id)).toMatchObject({ revision: 1, rating: 4 });
    expect(reopened.photo(first!.id).recipe.exposure).toBe(1);
    expect(reopened.state().activity.map((a) => a.action)).toEqual(
      service.state().activity.map((a) => a.action),
    );
  });

  it('ignores a torn final journal line', async () => {
    const { catalogPath, service } = await library();
    await service.checkpoint();
    const [first] = service.state().photos;
    await service.metadata(first!.id, { rating: 2 });
    await appendFile(`${catalogPath}.journal`, '{"e":"x","a":{"id":');
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photo(first!.id).rating).toBe(2);
    // The reopen folded the journal into a clean snapshot.
    await expect(readFile(`${catalogPath}.journal`)).rejects.toThrow();
    expect((await PhotoService.open(catalogPath)).photo(first!.id).rating).toBe(2);
  });

  it('never double-applies a stale journal left behind by an interrupted checkpoint', async () => {
    const { catalogPath, service } = await library();
    await service.checkpoint();
    const [first] = service.state().photos;
    await service.edit([{ id: first!.id, expectedRevision: 0, patch: { exposure: 1 } }]);
    await copyFile(`${catalogPath}.journal`, `${catalogPath}.journal.keep`);
    await service.checkpoint();
    // Crash window: snapshot already replaced, journal not yet discarded.
    await copyFile(`${catalogPath}.journal.keep`, `${catalogPath}.journal`);
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photo(first!.id).revision).toBe(1);
  });

  it('keeps the previous snapshot as .bak and restores it when catalog.json is missing', async () => {
    const { catalogPath, service } = await library(2);
    await service.checkpoint();
    await service.metadata(service.state().photos[0]!.id, { rating: 1 });
    await service.close();
    await rm(catalogPath);
    const restored = await PhotoService.open(catalogPath);
    expect(restored.state().photos).toHaveLength(2);
    expect(restored.restoredBecause).toBe('missing');
    expect(restored.restoredFrom).toBe(`${catalogPath}.bak`);
    expect(JSON.parse(await readFile(catalogPath, 'utf8')).photos).toHaveLength(2);
    expect((await PhotoService.open(catalogPath)).restoredFrom).toBeUndefined();
  });

  it('a missing catalog without a backup is a first launch that still gets a snapshot', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-journal-'));
    const service = await PhotoService.open(path.join(dir, 'catalog.json'));
    expect(service.restoredFrom).toBeUndefined();
    expect(JSON.parse(await readFile(path.join(dir, 'catalog.json'), 'utf8')).photos).toEqual([]);
  });

  it('upgrades a catalog written before journals existed', async () => {
    const { catalogPath, service } = await library(1);
    await service.close();
    const legacy = JSON.parse(await readFile(catalogPath, 'utf8'));
    delete legacy.epoch;
    await writeFile(catalogPath, JSON.stringify(legacy));
    const upgraded = await PhotoService.open(catalogPath);
    await upgraded.metadata(upgraded.state().photos[0]!.id, { favorite: true });
    expect((await PhotoService.open(catalogPath)).state().photos[0]!.favorite).toBe(true);
  });

  it('close() folds the journal into catalog.json', async () => {
    const { catalogPath, service } = await library();
    await service.metadata(service.state().photos[0]!.id, { rating: 5 });
    await service.close();
    await expect(readFile(`${catalogPath}.journal`)).rejects.toThrow();
    expect(JSON.parse(await readFile(catalogPath, 'utf8')).photos[0].rating).toBe(5);
  });

  it('does not rewrite catalog.json on an ordinary edit', async () => {
    const { catalogPath, service } = await library();
    await service.checkpoint();
    const before = await readFile(catalogPath, 'utf8');
    await service.metadata(service.state().photos[0]!.id, { rating: 3 });
    expect(await readFile(catalogPath, 'utf8')).toBe(before);
  });
});

describe('remove from library and restore', () => {
  it('restores removed photos at their old positions with recipes and history', async () => {
    const { catalogPath, service } = await library(4);
    const ids = service.photoIds();
    await service.edit([{ id: ids[1]!, expectedRevision: 0, patch: { exposure: 2 } }]);
    await service.removeFromLibrary([ids[1]!, ids[2]!]);
    expect(service.photoIds()).toEqual([ids[0], ids[3]]);
    await service.restoreToLibrary([ids[1]!, ids[2]!]);
    expect(service.photoIds()).toEqual(ids);
    expect(service.photo(ids[1]!).recipe.exposure).toBe(2);
    expect(service.photo(ids[1]!).history).toHaveLength(1);
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.photoIds()).toEqual(ids);
  });

  it('refuses to restore what was never removed or was imported again', async () => {
    const { files, service } = await library(2);
    const ids = service.photoIds();
    await expect(service.restoreToLibrary([ids[0]!])).rejects.toThrow(/NOT_FOUND/);
    await service.removeFromLibrary([ids[0]!]);
    await service.importPaths([files[0]!]);
    await expect(service.restoreToLibrary([ids[0]!])).rejects.toThrow(/ALREADY_IMPORTED/);
  });

  it('removal survives a reopen and a restored removal is not restorable twice', async () => {
    const { catalogPath, service } = await library(2);
    const ids = service.photoIds();
    await service.removeFromLibrary([ids[0]!]);
    expect((await PhotoService.open(catalogPath)).photoIds()).toEqual([ids[1]]);
    await service.restoreToLibrary([ids[0]!]);
    await expect(service.restoreToLibrary([ids[0]!])).rejects.toThrow();
  });
});
