// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PhotoService } from '../../../../packages/photo-library/src/service';

async function library(count = 2) {
  const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-sel-'));
  const files = Array.from({ length: count }, (_, i) => path.join(dir, `p${i}.png`));
  for (const file of files)
    await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gray' } }).png().toFile(file);
  const catalogPath = path.join(dir, 'catalog.json');
  const service = await PhotoService.open(catalogPath);
  const { imported } = await service.importPaths(files);
  return { dir, files, catalogPath, service, ids: imported };
}

describe('selection persistence', () => {
  it('does not rewrite the catalog or add activity, and persists to its own file on idle', async () => {
    const { catalogPath, service, ids } = await library();
    const before = await stat(catalogPath);
    const activity = service.state().activity.length;
    const changes: unknown[] = [];
    service.on('change', (c) => changes.push(c));
    await service.select([ids[0]!], 'UI');
    await service.select(ids, 'UI');
    expect(service.state().activity.length).toBe(activity);
    expect((await stat(catalogPath)).mtimeMs).toBe(before.mtimeMs);
    expect(changes).toEqual([
      { kind: 'selection', source: 'UI' },
      { kind: 'selection', source: 'UI' },
    ]);
    await service.idle();
    expect(JSON.parse(await readFile(service.selectionPath, 'utf8'))).toEqual(ids);
    const reopened = await PhotoService.open(catalogPath);
    expect(reopened.state().selection).toEqual(ids);
  });

  it('keeps a selection made while a catalog mutation is running', async () => {
    const { service, ids } = await library();
    const edit = service.metadataMany([ids[0]!], { rating: 3 });
    await service.select([ids[1]!]);
    await edit;
    expect(service.state().selection).toEqual([ids[1]]);
  });
});

describe('missing originals', () => {
  it('re-checks lazily, in memory, and emits only when a flag moves', async () => {
    const { files, service, ids, catalogPath } = await library();
    const changes: unknown[] = [];
    service.on('change', (c) => changes.push(c));
    expect(await service.refreshMissing()).toEqual([]);
    await rm(files[0]!);
    const mtime = (await stat(catalogPath)).mtimeMs;
    expect(await service.refreshMissing([ids[0]!])).toEqual([ids[0]]);
    expect(service.photo(ids[0]!).missing).toBe(true);
    expect(service.photo(ids[1]!).missing).toBeFalsy();
    expect(changes).toEqual([{ kind: 'missing' }]);
    expect(await service.refreshMissing()).toEqual([]);
    expect((await stat(catalogPath)).mtimeMs).toBe(mtime);
  });
});
