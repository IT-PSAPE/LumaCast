// @vitest-environment node
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CatalogDamagedError, PhotoService } from '../../../../packages/photo-library/src/service';

async function library() {
  const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-recover-'));
  const files = [path.join(dir, 'a.png'), path.join(dir, 'b.png')];
  for (const file of files)
    await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gray' } }).png().toFile(file);
  const catalogPath = path.join(dir, 'catalog.json');
  const service = await PhotoService.open(catalogPath);
  return { dir, files, catalogPath, service };
}
const names = async (dir: string) => (await readdir(dir)).filter((n) => n.startsWith('catalog'));

describe('catalog backup and recovery', () => {
  it('keeps the previous catalog as .bak before each save', async () => {
    const { files, catalogPath, service } = await library();
    await service.importPaths([files[0]!]);
    await service.checkpoint();
    await service.importPaths([files[1]!]);
    await service.checkpoint();
    const backup = JSON.parse(await readFile(`${catalogPath}.bak`, 'utf8'));
    expect(backup.photos).toHaveLength(1);
    expect(JSON.parse(await readFile(catalogPath, 'utf8')).photos).toHaveLength(2);
  });

  it('restores the backup when the catalog is corrupt, quarantines the damaged file, and reports it', async () => {
    const { dir, files, catalogPath, service } = await library();
    await service.importPaths([files[0]!]);
    await service.checkpoint();
    await service.importPaths([files[1]!]);
    await service.checkpoint();
    await writeFile(catalogPath, '{ not json');
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.state().photos).toHaveLength(1);
    expect(reopened.restoredFrom).toMatch(/catalog\.json\.damaged-/);
    expect(await readFile(reopened.restoredFrom!, 'utf8')).toBe('{ not json');
    expect(JSON.parse(await readFile(catalogPath, 'utf8')).photos).toHaveLength(1);
    expect((await names(dir)).some((n) => n.includes('.damaged-'))).toBe(true);
    // A clean reopen no longer reports recovery.
    expect((await PhotoService.open(catalogPath)).restoredFrom).toBeUndefined();
  });

  it('restores when the catalog parses but fails validation', async () => {
    const { files, catalogPath, service } = await library();
    await service.importPaths([files[0]!]);
    await service.checkpoint();
    await service.importPaths([files[1]!]);
    await service.checkpoint();
    await writeFile(catalogPath, JSON.stringify({ version: 1, photos: [{ id: 1 }] }));
    expect((await PhotoService.open(catalogPath)).state().photos).toHaveLength(1);
  });

  it('throws CatalogDamagedError without touching files when there is no usable backup', async () => {
    const { dir, catalogPath } = await library();
    await writeFile(catalogPath, 'garbage');
    await expect(PhotoService.open(catalogPath)).rejects.toBeInstanceOf(CatalogDamagedError);
    expect(await readFile(catalogPath, 'utf8')).toBe('garbage');
    expect((await names(dir)).some((n) => n.includes('.damaged-'))).toBe(false);
  });

  it('also fails when the backup is itself damaged', async () => {
    const { catalogPath } = await library();
    await writeFile(catalogPath, 'garbage');
    await writeFile(`${catalogPath}.bak`, 'also garbage');
    await expect(PhotoService.open(catalogPath)).rejects.toMatchObject({ code: 'CATALOG_DAMAGED' });
  });

  it('startFresh sets both files aside and opens an empty catalog', async () => {
    const { dir, files, catalogPath, service } = await library();
    await service.importPaths([files[0]!]);
    await service.checkpoint();
    await service.importPaths([files[1]!]);
    await service.checkpoint();
    await writeFile(catalogPath, 'garbage');
    await writeFile(`${catalogPath}.bak`, 'also garbage');
    const fresh = await PhotoService.startFresh(catalogPath);
    expect(fresh.state().photos).toHaveLength(0);
    const kept = (await names(dir)).filter((n) => n.includes('.damaged-'));
    expect(kept).toHaveLength(2);
    expect(fresh.restoredFrom).toBeUndefined();
  });

  it('a missing catalog is a normal first launch, not a recovery', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-recover-'));
    const service = await PhotoService.open(path.join(dir, 'catalog.json'));
    expect(service.state().photos).toHaveLength(0);
    expect(service.restoredFrom).toBeUndefined();
  });
});
