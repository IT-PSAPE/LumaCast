// @vitest-environment node
import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectStore } from '../../../../packages/stream-host/src/project-store';

describe('ProjectStore schema versioning', () => {
  it('rejects a scene collection saved by a newer version and leaves the file untouched', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-version-'));
    await new ProjectStore(directory).load();
    const collections = path.join(directory, 'scene-collections');
    const projectFile = (await readdir(collections)).find((name) => /^[0-9a-f-]{36}\.json$/.test(name))!;
    const full = path.join(collections, projectFile);
    const future = JSON.stringify({ ...JSON.parse(await readFile(full, 'utf8')), version: 99 });
    await writeFile(full, future);
    await expect(new ProjectStore(directory).load()).rejects.toThrow(/saved by a newer version \(format \d+\)\. Update the app to open it\./);
    expect(await readFile(full, 'utf8')).toBe(future);
  });

  it('rejects a future profile index', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-version-'));
    await new ProjectStore(directory).load();
    const profiles = path.join(directory, 'scene-collections', 'profiles.json');
    await writeFile(profiles, JSON.stringify({ ...JSON.parse(await readFile(profiles, 'utf8')), version: 2 }));
    await expect(new ProjectStore(directory).load()).rejects.toThrow(/saved by a newer version \(format \d+\)\. Update the app to open it\./);
  });

  it('rejects an unversioned index file', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-version-'));
    await mkdir(path.join(directory, 'scene-collections'), { recursive: true });
    await writeFile(path.join(directory, 'scene-collections', 'index.json'), '{}');
    await expect(new ProjectStore(directory).load()).rejects.toThrow(/not in a supported format/);
  });
});
