import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  RenderPool,
  inspectImage,
  renderImage,
} from '@lumacast/photo-imaging';
import { neutralRecipe } from '@lumacast/photo-model';

const raw = process.argv[2];
assert.ok(raw, 'Pass the generated synthetic DNG path');
const dir = await mkdtemp(path.join(os.tmpdir(), 'lumaflux-portable-consumer-'));
const raster = path.join(dir, 'raster.png');
const pool = new RenderPool(1);
try {
  await sharp({
    create: {
      width: 80,
      height: 60,
      channels: 3,
      background: { r: 90, g: 120, b: 180 },
    },
  })
    .png()
    .toFile(raster);

  const directRasterInfo = await inspectImage(raster);
  assert.deepEqual(
    [directRasterInfo.width, directRasterInfo.height, directRasterInfo.format],
    [80, 60, 'png'],
  );
  const directRaster = await renderImage(raster, neutralRecipe(), {
    preview: true,
    maxDimension: 40,
  });
  const directRasterOutput = await sharp(directRaster).metadata();
  assert.deepEqual(
    [directRasterOutput.width, directRasterOutput.height, directRasterOutput.format],
    [40, 30, 'png'],
  );
  const poolRasterInfo = await pool.inspect(raster);
  const poolRaster = await pool.render(raster, neutralRecipe(), {
    preview: true,
    maxDimension: 40,
  });
  assert.deepEqual([poolRasterInfo.width, poolRasterInfo.height], [80, 60]);
  const poolRasterOutput = await sharp(poolRaster).metadata();
  assert.deepEqual(
    [poolRasterOutput.width, poolRasterOutput.height, poolRasterOutput.format],
    [40, 30, 'png'],
  );

  const directRawInfo = await inspectImage(raw);
  assert.deepEqual(
    [directRawInfo.width, directRawInfo.height, directRawInfo.format],
    [64, 48, 'dng'],
  );
  assert.equal(directRawInfo.metadata?.Camera, 'Lumaflux Synthetic RAW');
  const directRaw = await renderImage(raw, neutralRecipe(), {
    preview: true,
    maxDimension: 32,
  });
  const directRawOutput = await sharp(directRaw).metadata();
  assert.deepEqual(
    [directRawOutput.width, directRawOutput.height, directRawOutput.format],
    [32, 24, 'png'],
  );
  const poolRawInfo = await pool.inspect(raw);
  const poolRaw = await pool.render(raw, neutralRecipe(), {
    preview: true,
    maxDimension: 32,
  });
  const poolRawOutput = await sharp(poolRaw).metadata();
  assert.deepEqual(
    [
      poolRawInfo.width,
      poolRawInfo.height,
      poolRawOutput.width,
      poolRawOutput.height,
    ],
    [64, 48, 32, 24],
  );
  process.stdout.write(
    'Portable Node consumer passed: direct and pooled raster + DNG inspection/render.\n',
  );
} finally {
  await pool.close();
  await rm(dir, { recursive: true, force: true });
}
