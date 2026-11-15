// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { RenderPool } from '../../../../packages/photo-imaging/src/pool';
import { inspectImage, renderImage } from '../../../../packages/photo-imaging/src/render';
import { neutralRecipe } from '../../../../packages/photo-model/src/model';
import { Commands } from '../../../../packages/photo-library/src/commands';
import { PhotoService } from '../../../../packages/photo-library/src/service';
import { dng } from './synthetic-dng.mjs';

describe('RAW pipeline', () => {
  it('RAW sensor data imports, edits, orients, exports and survives catalog reopen without changing original', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-raw-'));
    const pool = new RenderPool(1);
    try {
      const file = path.join(dir, 'sensor.DNG');
      const original = dng(6);
      await writeFile(file, original);
      const info = await inspectImage(file);
      expect(info.format).toBe('dng');
      expect([info.width, info.height]).toEqual([48, 64]);
      expect(info.metadata).toMatchObject({
        Camera: 'Lumaflux Synthetic RAW',
        'Camera make': 'Lumaflux',
        'Camera model': 'Synthetic RAW',
      });
      const catalog = path.join(dir, 'catalog.json');
      const service = await PhotoService.open(catalog, (filePath) =>
        pool.inspect(filePath),
      );
      const listing = (await new Commands(service, renderImage).run(
        'browse_folder',
        { path: dir },
      )) as { files: { name: string }[] };
      expect(listing.files.some((f) => f.name === 'sensor.DNG')).toBe(true);
      const imported = await service.importPaths([dir]);
      expect(imported.errors).toEqual([]);
      expect(imported.imported.length).toBe(1);
      const id = imported.imported[0];
      const sharedBase = await pool.render(file, neutralRecipe(), {
        preview: true,
        maxDimension: 32,
        format: 'png',
      });
      const directBase = await renderImage(file, neutralRecipe(), {
        preview: true,
        maxDimension: 32,
        format: 'png',
      });
      expect(sharedBase).toEqual(directBase);
      await service.edit([
        { id, expectedRevision: 0, patch: { exposure: 1, rotation: 1 } },
      ]);
      const recipe = service.photo(id).recipe;
      const base = await renderImage(file, neutralRecipe());
      const edited = await pool.render(file, recipe, { format: 'jpeg' });
      expect([
        (await sharp(edited).metadata()).width,
        (await sharp(edited).metadata()).height,
      ]).toEqual([64, 48]);
      expect(
        (await sharp(edited).stats()).channels[0].mean,
      ).toBeGreaterThan((await sharp(base).stats()).channels[0].mean);
      const preview = await pool.render(file, recipe, {
        preview: true,
        maxDimension: 32,
      });
      expect((await sharp(preview).metadata()).width).toBe(32);
      await service.history(id, 1, 'undo');
      expect(service.photo(id).recipe.exposure).toBe(0);
      const reopened = (await PhotoService.open(catalog)).photo(id);
      expect(reopened.format).toBe('dng');
      expect(reopened.metadata).toEqual(info.metadata);
      expect(await readFile(file)).toEqual(original);
      // A replacement at the same path must invalidate the decoded-source cache.
      await writeFile(file, dng(1));
      expect((await pool.inspect(file)).width).toBe(64);
    } finally {
      await pool.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it('invalid RAW files report per-file errors and do not prevent valid imports', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-bad-raw-'));
    const pool = new RenderPool(1);
    try {
      const bad = path.join(dir, 'broken.cr3');
      await writeFile(bad, 'not a RAW image');
      await writeFile(path.join(dir, 'valid.dng'), dng());
      const service = await PhotoService.open(
        path.join(dir, 'catalog.json'),
        (filePath) => pool.inspect(filePath),
      );
      const result = await service.importPaths([dir]);
      expect(result.imported.length).toBe(1);
      expect(result.errors.length).toBe(1);
      expect(result.errors[0].message).toMatch(/Cannot decode RAW/);
      await expect(renderImage(bad, neutralRecipe())).rejects.toThrow(
        /Cannot decode RAW/,
      );
    } finally {
      await pool.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
