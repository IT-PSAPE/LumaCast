import { expect, it, vi } from 'vitest';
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

it('loads and edits shortcuts without overwriting other project fields', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-shortcuts-'));
  try {
    const store = new ProjectStore(directory);
    const workspace = await store.load();
    const scene = workspace.project.scenes[0]!;
    const register = vi.fn();
    const profile = await store.prepareShortcuts(undefined, register);
    expect(profile.scenes[0]).toEqual({ id: scene.id, name: scene.name, sources: [] });
    expect(register).toHaveBeenCalledWith(profile);

    const project = { ...workspace.project, studioMode: !workspace.project.studioMode };
    await store.save(workspace.activeCollectionId, workspace.activeProfileId, project);
    const updated = await store.prepareShortcuts({
      ...profile,
      hotkeys: { ...profile.hotkeys, toggleRecording: 'Control+Alt+F8' },
      sceneSwitchHotkeys: { [scene.id]: 'Control+Alt+F7' },
    }, register);
    expect(updated.hotkeys.toggleRecording).toBe('Control+Alt+F8');
    const reopened = await new ProjectStore(directory).load();
    expect(reopened.project.studioMode).toBe(project.studioMode);
    expect(reopened.project.hotkeys.toggleRecording).toBe('Control+Alt+F8');
    expect(reopened.project.sceneSwitchHotkeys).toEqual({ [scene.id]: 'Control+Alt+F7' });
    expect(reopened.project.scenes).toEqual(project.scenes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('rejects stale or invalid shortcut updates and preserves the saved bindings after registration fails', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-shortcuts-'));
  try {
    const store = new ProjectStore(directory);
    const profile = await store.prepareShortcuts(undefined, () => undefined);
    const next = { ...profile, hotkeys: { ...profile.hotkeys, toggleRecording: 'Control+Alt+F8' } };
    await expect(store.prepareShortcuts({ ...next, activeProfileId: 'stale' }, () => undefined)).rejects.toThrow('changed');
    await expect(store.prepareShortcuts({ ...next, sceneSwitchHotkeys: { missing: 'Control+Alt+F7' } }, () => undefined)).rejects.toThrow('scene switch');
    await expect(store.prepareShortcuts(next, () => { throw new Error('shortcut in use'); })).rejects.toThrow('shortcut in use');
    expect((await new ProjectStore(directory).load()).project.hotkeys).toEqual(profile.hotkeys);
    const read = await store.prepareShortcuts(undefined, () => { throw new Error('shortcut in use'); });
    expect(read.registrationError).toBe('shortcut in use');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
