import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LibraryStore } from '../../../apps/soundboard/main/library-store';

const directories: string[] = [];
async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'soundboard-test-'));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('sound library', () => {
  it('rolls back imported audio when a later file is unsupported', async () => {
    const root = await temporaryDirectory();
    const store = new LibraryStore(path.join(root, 'library'));
    const board = (await store.createBoard('Effects')).boards[0];
    const audio = path.join(root, 'bell.wav');
    await writeFile(audio, 'audio');
    await expect(store.importSounds(board.id, [audio, path.join(root, 'bad.txt')])).rejects.toThrow('Unsupported audio file');
    expect((await store.load()).boards[0].sounds).toEqual([]);
    expect(await readdir(path.join(root, 'library', 'audio'))).toEqual([]);
  });

  it('restores a removed sound and its audio after reopening the library', async () => {
    const root = await temporaryDirectory();
    const directory = path.join(root, 'library');
    const store = new LibraryStore(directory);
    const board = (await store.createBoard('Effects')).boards[0];
    const audio = path.join(root, 'bell.wav');
    await writeFile(audio, 'audio');
    const sound = (await store.importSounds(board.id, [audio])).boards[0].sounds[0];
    await store.removeSound(board.id, sound.id);
    const reopened = new LibraryStore(directory);
    expect((await reopened.listRemoved())[0]).toMatchObject({ kind: 'sound', name: 'bell' });
    expect((await reopened.undoRemoval()).boards[0].sounds[0].id).toBe(sound.id);
    expect(await readFile(path.join(directory, 'audio', sound.fileName), 'utf8')).toBe('audio');
    expect(await reopened.listRemoved()).toEqual([]);
  });
});
