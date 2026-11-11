// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INSTALLER_MAX_AGE_MS, sweepDownloads } from '../../../../apps/cloud/main/suite/download-sweep';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lumacloud-sweep-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const age = async (file: string, ms: number) => {
  const time = new Date(Date.now() - ms);
  await utimes(file, time, time);
};

describe('sweepDownloads', () => {
  it('removes .part files and staging directories, keeps fresh installers', async () => {
    await mkdir(path.join(dir, 'cast'));
    await writeFile(path.join(dir, 'cast', 'LumaCast-1.0.0-arm64-mac.zip.part'), 'x');
    await writeFile(path.join(dir, 'cast', 'LumaCast-1.0.0-arm64-mac.zip'), 'x');
    await mkdir(path.join(dir, 'staging-cast-abc'));
    await writeFile(path.join(dir, 'staging-cast-abc', 'inner'), 'x');

    const { removed } = await sweepDownloads(dir);

    expect(await readdir(dir)).toEqual(['cast']);
    expect(await readdir(path.join(dir, 'cast'))).toEqual(['LumaCast-1.0.0-arm64-mac.zip']);
    expect(removed).toHaveLength(2);
  });

  it('removes installers older than the retention window', async () => {
    await mkdir(path.join(dir, 'cast'));
    const stale = path.join(dir, 'cast', 'old.zip');
    const fresh = path.join(dir, 'cast', 'new.zip');
    await writeFile(stale, 'x');
    await writeFile(fresh, 'x');
    await age(stale, INSTALLER_MAX_AGE_MS + 60_000);

    await sweepDownloads(dir);

    expect(await readdir(path.join(dir, 'cast'))).toEqual(['new.zip']);
  });

  it('removes a symlink without following it', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'lumacloud-outside-'));
    await writeFile(path.join(outside, 'precious'), 'x');
    await symlink(outside, path.join(dir, 'linked'));

    await sweepDownloads(dir);

    expect(await readdir(dir)).toEqual([]);
    expect(await readdir(outside)).toEqual(['precious']);
    await rm(outside, { recursive: true, force: true });
  });

  it('is a no-op when the directory does not exist', async () => {
    await expect(sweepDownloads(path.join(dir, 'missing'))).resolves.toEqual({ removed: [] });
  });
});
