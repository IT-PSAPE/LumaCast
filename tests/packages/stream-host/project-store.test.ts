import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore } from '../../../packages/stream-host/src/project-store';
import { decodeSource } from '../../../packages/stream-host/src/source-decoder';

it('recovers its operation queue after a rejected switch and persists collection and profile selections', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-project-'));
  try {
    const store = new ProjectStore(directory);
    const first = await store.load();
    const rejected = store.activate('missing');
    const created = store.create('Second collection', true);
    await expect(rejected).rejects.toThrow('does not exist');
    const second = await created;
    const profile = await store.createProfile('Second profile', true);
    const reopened = await new ProjectStore(directory).load();
    expect(reopened.activeCollectionId).toBe(second.activeCollectionId);
    expect(reopened.activeProfileId).toBe(profile.activeProfileId);
    expect(second.project.scenes[0]!.id).not.toBe(first.project.scenes[0]!.id);
    expect((await store.activate(first.activeCollectionId)).project.scenes).toEqual(first.project.scenes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('rejects browser credentials and invalid nested source settings with the source name', () => {
  const source = { id: 'browser', name: 'Dashboard', kind: 'browser', visible: true, muted: false,
    volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 }, url: 'https://user:pass@example.com' };
  expect(() => decodeSource(source)).toThrow(/invalid source.*Dashboard/i);
  const valid = { ...source, url: 'https://example.com' };
  expect(decodeSource(valid).url).toBe(valid.url);
  expect(() => decodeSource({ id: 'group', name: 'Group', kind: 'group', visible: true, muted: false,
    volume: 1, transform: source.transform, children: [{ ...valid, volume: 3 }] })).toThrow(/Dashboard/);
});
