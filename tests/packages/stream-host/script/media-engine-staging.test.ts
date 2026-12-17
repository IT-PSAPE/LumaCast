import { afterEach, describe, expect, it } from 'vitest';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  acquireStagingLock,
  createStagingDirectory,
  fileMatchesSha256,
  previousDirectoryPath,
  publishStagedDirectory,
  recoverStagedDirectory,
  sha256File,
} from '../../../../packages/stream-host/script/media-engine-staging.mjs';

const repoDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../');
const scratchDirectories: string[] = [];

async function createScratchDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-media-engine-test-'));
  scratchDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(scratchDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Stream media engine staging helpers', () => {
  it('hashes files and rejects missing, malformed, or mismatched checksums', async () => {
    const scratch = await createScratchDirectory();
    const filePath = path.join(scratch, 'ffmpeg');
    const contents = Buffer.from('fixture executable');
    const sha256 = createHash('sha256').update(contents).digest('hex');
    await writeFile(filePath, contents);

    expect(await sha256File(filePath)).toBe(sha256);
    expect(await fileMatchesSha256(filePath, sha256)).toBe(true);
    expect(await fileMatchesSha256(filePath, 'bad-checksum')).toBe(false);
    expect(await fileMatchesSha256(filePath, '0'.repeat(64))).toBe(false);
    expect(await fileMatchesSha256(path.join(scratch, 'missing'), sha256)).toBe(false);
  });

  it('replaces a published directory and restores it when promotion fails', async () => {
    const scratch = await createScratchDirectory();
    const destination = path.join(scratch, 'ffmpeg');
    await mkdir(destination);
    await writeFile(path.join(destination, 'provenance.json'), 'old engine');

    const staging = await createStagingDirectory(destination);
    await writeFile(path.join(staging, 'provenance.json'), 'new engine');
    await publishStagedDirectory(staging, destination);
    expect(await readFile(path.join(destination, 'provenance.json'), 'utf8')).toBe('new engine');

    await expect(publishStagedDirectory(path.join(scratch, 'missing-staging'), destination)).rejects.toThrow();
    expect(await readFile(path.join(destination, 'provenance.json'), 'utf8')).toBe('new engine');
    await expect(lstat(previousDirectoryPath(destination))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('recovers interrupted promotion and removes stale staging for the target', async () => {
    const scratch = await createScratchDirectory();
    const destination = path.join(scratch, 'ffmpeg');
    const previous = previousDirectoryPath(destination);
    const staleStaging = await createStagingDirectory(destination);
    await mkdir(previous);
    await writeFile(path.join(previous, 'provenance.json'), 'last usable engine');

    await recoverStagedDirectory(destination);
    expect(await readFile(path.join(destination, 'provenance.json'), 'utf8')).toBe('last usable engine');
    await expect(lstat(previous)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(staleStaging)).rejects.toMatchObject({ code: 'ENOENT' });

    await mkdir(previous);
    await writeFile(path.join(previous, 'provenance.json'), 'old engine');
    await writeFile(path.join(destination, 'provenance.json'), 'promoted engine');
    await recoverStagedDirectory(destination);
    expect(await readFile(path.join(destination, 'provenance.json'), 'utf8')).toBe('promoted engine');
    await expect(lstat(previous)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fails fast on an existing preparation lock and leaves stale locks for explicit recovery', async () => {
    const scratch = await createScratchDirectory();
    const destination = path.join(scratch, 'ffmpeg');
    const release = await acquireStagingLock(destination);
    await expect(acquireStagingLock(destination)).rejects.toThrow(/Another Stream media-engine preparation may be active/);
    await release();

    const lockPath = path.join(scratch, '.ffmpeg-prepare.lock');
    await writeFile(lockPath, 'interrupted before metadata');
    await expect(acquireStagingLock(destination)).rejects.toThrow(/confirm no preparation process is running and remove/);
    expect(await readFile(lockPath, 'utf8')).toBe('interrupted before metadata');
  });
});

describe('Stream explicit media engine preparation', () => {
  it.skipIf(process.platform === 'win32')('checks source and staged checksums and preserves the previous engine when preparation fails', async () => {
    const scratch = await createScratchDirectory();
    const appDirectory = path.join(scratch, 'apps', 'stream');
    const scriptDirectory = path.join(appDirectory, 'script');
    const vendorDirectory = path.join(appDirectory, 'vendor', 'ffmpeg');
    const developmentVendorDirectory = path.join(appDirectory, 'vendor', 'ffmpeg-development');
    const sourceExecutable = path.join(scratch, 'fixture-ffmpeg');
    const toolsDirectory = path.join(scratch, 'tools');
    const repositoryScriptDirectory = path.join(repoDirectory, 'packages', 'stream-host', 'script');
    await mkdir(scriptDirectory, { recursive: true });
    for (const file of ['prepare-media-engine.mjs', 'media-engine-platform.mjs', 'media-engine-staging.mjs']) {
      await copyFile(path.join(repositoryScriptDirectory, file), path.join(scriptDirectory, file));
    }
    if (process.platform === 'darwin') {
      await mkdir(toolsDirectory);
      const otool = path.join(toolsDirectory, 'otool');
      await writeFile(otool, '#!/bin/sh\nprintf "fixture:\\n\\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\\n"\n');
      await chmod(otool, 0o755);
    }

    const writeFixtureEngine = async (version: string, sourceRevision: string) => {
      await writeFile(sourceExecutable, `#!/usr/bin/env node\n// ${sourceRevision}\nconst flag = process.argv.at(-1);\nif (flag === '-version') console.log('ffmpeg version ${version} --disable-shared --enable-static');\nelse if (flag === '-L') console.log('GNU Lesser General Public License version 2 or later');\nelse if (flag === '-protocols') console.log('Input:\\n file\\nOutput:\\n file\\n rist\\n srt');\nelse if (flag === '-encoders') console.log('libopenh264\\nh264_videotoolbox\\naac');\n`);
      await chmod(sourceExecutable, 0o755);
    };
    const prepare = (args: string[] = []) => execFileSync(process.execPath, [path.join(scriptDirectory, 'prepare-media-engine.mjs'), ...args], {
      cwd: appDirectory,
      env: { ...process.env, LUMASTREAM_MEDIA_ENGINE: sourceExecutable, PATH: `${toolsDirectory}${path.delimiter}${process.env.PATH}` },
      encoding: 'utf8',
    });
    const readVendorExecutable = () => readFile(path.join(vendorDirectory, 'bin', 'ffmpeg'));
    const readDevelopmentExecutable = () => readFile(path.join(developmentVendorDirectory, 'bin', 'ffmpeg'));
    const readProvenance = async () => JSON.parse(await readFile(path.join(vendorDirectory, 'provenance.json'), 'utf8')) as { sha256: string };

    await writeFixtureEngine('fixture-1', 'revision-one');
    const sourceOne = await readFile(sourceExecutable);
    const sourceOneSha256 = createHash('sha256').update(sourceOne).digest('hex');
    prepare();
    expect(await readVendorExecutable()).toEqual(sourceOne);
    expect(await readProvenance()).toMatchObject({ sha256: sourceOneSha256 });

    await writeFile(path.join(vendorDirectory, 'bin', 'ffmpeg'), 'accidental corruption');
    prepare();
    expect(await readVendorExecutable()).toEqual(sourceOne);
    expect(await readProvenance()).toMatchObject({ sha256: sourceOneSha256 });

    await writeFixtureEngine('fixture-invalid --enable-gpl', 'invalid revision');
    expect(prepare).toThrow(/GPL or nonfree/);
    expect(await readVendorExecutable()).toEqual(sourceOne);
    expect(await readProvenance()).toMatchObject({ sha256: sourceOneSha256 });

    await writeFixtureEngine('fixture-2', 'revision-two');
    const sourceTwo = await readFile(sourceExecutable);
    const sourceTwoSha256 = createHash('sha256').update(sourceTwo).digest('hex');
    prepare();
    expect(await readVendorExecutable()).toEqual(sourceTwo);
    expect(await readProvenance()).toMatchObject({ sha256: sourceTwoSha256 });

    await writeFixtureEngine('fixture-development', 'development revision');
    const developmentSource = await readFile(sourceExecutable);
    prepare(['--development']);
    expect(await readDevelopmentExecutable()).toEqual(developmentSource);
    expect(await readVendorExecutable()).toEqual(sourceTwo);
  });
});
