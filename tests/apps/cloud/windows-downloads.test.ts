import { expect, it, vi } from 'vitest';
import { unlink, rm } from 'node:fs/promises';
import type { InstalledApp } from '@lumacast/suite';
import { assertInside, assertInsideAny } from '../../../apps/cloud/main/platform/safety';
import { downloadArtifact } from '../../../apps/cloud/main/suite/download';
import { sweepDownloads } from '../../../apps/cloud/main/suite/download-sweep';
import { OperationQueue } from '../../../apps/cloud/main/suite/operations';

// Exercise the Windows host's path.join and separator on every CI runner.
vi.mock('node:path', async (importOriginal) => {
  const native = await importOriginal<typeof import('node:path')>();
  return { ...native, default: native.win32 };
});
vi.mock('node:fs/promises', () => ({
  unlink: vi.fn(async () => {}),
  rm: vi.fn(async () => {}),
  readdir: async () => ['interrupted.part'],
  lstat: async () => ({ isSymbolicLink: () => false, isDirectory: () => false }),
}));
vi.mock('../../../apps/cloud/main/suite/download', () => ({ downloadArtifact: vi.fn(async () => {}), isResumablePart: () => false }));

const downloadsDir = String.raw`C:\Users\Demo User\AppData\Roaming\LumaCloud\downloads`;
const folder = downloadsDir + '\\cast';
const name = 'LumaCast-0.3.0-win.exe';
const destination = folder + '\\' + name;

it('passes the correct Windows download path and digest from a Cast update to the installer', async () => {
  const version = '0.3.0';
  const sha512 = Buffer.alloc(64).toString('base64');
  const url = 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v0.3.0/' + name;
  const installed: InstalledApp = { app: 'cast', version: '0.2.0', scope: 'user', location: 'C:\\Programs\\lumacast' };
  const install = vi.fn(async () => ({ ...installed, version }));
  const queue = new OperationQueue({
    downloadsDir, platform: 'win32', arch: 'x64',
    discover: async () => installed,
    settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [] }) },
    catalog: {
      releasesFor: () => [{
        app: 'cast', version, tag: 'cast-v0.3.0', publishedAt: null, notesUrl: '', notes: null, legacy: false,
        assets: [{ name, browser_download_url: url, size: 100 }],
      }],
      metadataFor: async () => ({ version, files: [{ url: name, sha512, size: 100 }], path: name, sha512, releaseDate: null }),
    },
    adapter: {
      platform: 'win32', install, isRunning: async () => false, discover: vi.fn(), installLocations: vi.fn(),
      systemScopeWritable: vi.fn(), uninstall: vi.fn(), launch: vi.fn(), revealPath: vi.fn(),
    },
  });
  await queue.enqueueInstall({ app: 'cast' });
  await vi.waitFor(() => expect(queue.operations()[0]?.finishedAt).toBeTruthy());
  expect(queue.operations()[0]).toMatchObject({ kind: 'update', status: 'done', error: null });
  expect(downloadArtifact).toHaveBeenCalledWith(expect.objectContaining({ destination, expectedSha512: sha512, url }));
  expect(install).toHaveBeenCalledWith(expect.objectContaining({ artifactPath: destination }));
  expect(unlink).toHaveBeenCalledWith(destination);
});

it('can sweep interrupted Windows downloads on startup', async () => {
  const file = downloadsDir + '\\interrupted.part';
  expect((await sweepDownloads(downloadsDir)).removed).toEqual([file]);
  expect(rm).toHaveBeenCalledWith(file, { recursive: true, force: true });
});

it('keeps the directory boundary for Windows and POSIX paths', () => {
  expect(() => assertInsideAny([folder], destination)).not.toThrow();
  for (const target of [folder + '-old\\file', folder + '\\..\\other', folder + '/../../other', 'D:\\other.exe']) {
    expect(() => assertInside(folder, target)).toThrow(/outside/);
  }
  expect(() => assertInside('/tmp/cast', '/tmp/cast/update.deb', 'posix')).not.toThrow();
  expect(() => assertInside('/tmp/cast', '/tmp/cast/../other', 'posix')).toThrow(/outside/);
});
