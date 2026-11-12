// Store + media-protocol level smoke for the full sound lifecycle:
// import -> play (stream through the media scheme) -> remove -> undo -> relaunch.
// This is the main-process half of what a UI e2e would exercise.
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LibraryStore } from '../../../../apps/soundboard/main/library-store';
import { createMediaProtocolHandler, MEDIA_SCHEME } from '../../../../apps/soundboard/main/media-scheme';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const PAYLOAD = Buffer.from('RIFF-fake-wave-data');

async function launch(root: string) {
  const store = new LibraryStore(root);
  const handle = createMediaProtocolHandler(root, (soundId) => store.soundFileName(soundId));
  const play = (id: string, range?: string) =>
    handle(new Request(`${MEDIA_SCHEME}://audio/${id}`, { headers: range ? { range } : {} }));
  return { store, play };
}

describe('soundboard sound lifecycle', () => {
  it('survives import, play, remove, undo and relaunch', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-smoke-'));
    roots.push(root);
    const source = path.join(root, 'door.wav');
    await writeFile(source, PAYLOAD);

    // Launch 1: import and play.
    const first = await launch(root);
    const board = (await first.store.createBoard('Effects')).boards[0]!;
    const imported = await first.store.importSounds(board.id, [source]);
    const sound = imported.boards[0]!.sounds[0]!;
    const played = await first.play(sound.id);
    expect(played.status).toBe(200);
    expect(Buffer.from(await played.arrayBuffer()).equals(PAYLOAD)).toBe(true);
    const ranged = await first.play(sound.id, 'bytes=0-3');
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe('RIFF');

    // Remove: the sound leaves the library and stops being playable, but is recoverable.
    const removed = await first.store.removeSound(board.id, sound.id);
    expect(removed.boards[0]!.sounds).toEqual([]);
    expect((await first.play(sound.id)).status).toBe(404);
    expect(await readdir(path.join(root, 'audio'))).not.toContain(sound.fileName);
    expect((await readdir(path.join(root, 'trash'))).length).toBeGreaterThan(0);

    // Undo: sound, settings position and audio all return.
    const restored = await first.store.undoRemoval();
    expect(restored.boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
    const replayed = await first.play(sound.id);
    expect(replayed.status).toBe(200);
    expect(Buffer.from(await replayed.arrayBuffer()).equals(PAYLOAD)).toBe(true);

    // Relaunch: a new store reads the persisted library and plays the same sound.
    const second = await launch(root);
    const reloaded = await second.store.load();
    expect(reloaded.boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
    expect(second.store.recoveryState()).toBe('none');
    const again = await second.play(sound.id);
    expect(again.status).toBe(200);
    expect(JSON.parse(await readFile(path.join(root, 'library.json'), 'utf8')).boards[0].sounds).toHaveLength(1);
  });

  it('a removal that is not undone stays removed after relaunch until restored from Recently removed', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-smoke-'));
    roots.push(root);
    const source = path.join(root, 'door.wav');
    await writeFile(source, PAYLOAD);
    const first = await launch(root);
    const board = (await first.store.createBoard('Effects')).boards[0]!;
    const sound = (await first.store.importSounds(board.id, [source])).boards[0]!.sounds[0]!;
    await first.store.removeSound(board.id, sound.id);

    const second = await launch(root);
    expect((await second.store.load()).boards[0]!.sounds).toEqual([]);
    expect((await second.play(sound.id)).status).toBe(404);
    // The removal is persisted with its trashed audio, so a fresh launch can still restore it.
    const [item] = await second.store.listRemoved();
    expect(item).toMatchObject({ kind: 'sound', name: 'door', boardName: 'Effects' });
    const restored = await second.store.undoRemoval(item!.id);
    expect(restored.boards[0]!.sounds.map((entry) => entry.id)).toEqual([sound.id]);
    expect((await second.play(sound.id)).status).toBe(200);
    expect(await second.store.listRemoved()).toEqual([]);
  });
});
