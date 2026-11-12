// @vitest-environment node
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { renderImage } from '../../../../packages/photo-imaging/src/render';
import { ExportManager } from '../../../../packages/photo-library/src/export';
import { PhotoService } from '../../../../packages/photo-library/src/service';

const volume = vi.hoisted(() => ({ code: 'EPERM' as string | undefined }));

// A volume without hard links (exFAT, many network shares).
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      if (volume.code) throw Object.assign(new Error('link not supported'), { code: volume.code });
      return actual.link(...args);
    },
  };
});

async function exportOnce(suffix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-nolink-'));
  const source = path.join(dir, 'photo.png');
  await sharp({ create: { width: 16, height: 16, channels: 3, background: '#808080' } }).png().toFile(source);
  const service = await PhotoService.open(path.join(dir, 'catalog.json'));
  await service.importPaths([source]);
  const exports = new ExportManager(service, renderImage);
  const out = path.join(dir, 'out');
  await import('node:fs/promises').then((fs) => fs.mkdir(out));
  const options = { ids: service.photoIds(), directory: out, format: 'png' as const, quality: 90, suffix };
  const run = async () => {
    const job = await exports.start(options);
    await exports.idle();
    return exports.get(job.id);
  };
  return { out, run };
}

describe('export on volumes without hard links', () => {
  for (const code of ['EPERM', 'ENOTSUP', 'EXDEV']) {
    it(`falls back to an exclusive copy when link fails with ${code}`, async () => {
      volume.code = code;
      const { out, run } = await exportOnce('');
      const job = await run();
      expect(job.status).toBe('completed');
      expect(job.errors).toEqual([]);
      expect((await sharp(job.outputs[0]!).metadata()).width).toBe(16);
      expect((await readdir(out)).filter((n) => n.startsWith('.lumaflux-'))).toEqual([]);
    });
  }

  it('never overwrites an existing file when copying', async () => {
    volume.code = 'EPERM';
    const { out, run } = await exportOnce('');
    await writeFile(path.join(out, 'photo.png'), 'precious');
    const job = await run();
    expect(path.basename(job.outputs[0]!)).toBe('photo-1.png');
    expect(await readFile(path.join(out, 'photo.png'), 'utf8')).toBe('precious');
  });

  it('does not mask other link failures', async () => {
    volume.code = 'EACCES';
    const { run } = await exportOnce('');
    const job = await run();
    expect(job.errors).toHaveLength(1);
  });
});
