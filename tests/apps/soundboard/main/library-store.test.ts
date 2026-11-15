import { copyFile, mkdtemp, readFile, readdir, rm, writeFile, lstat, mkdir, rename, symlink, unlink } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryDamagedError, LibraryStore } from '../../../../apps/soundboard/main/library-store';
import { copyPortableAudio, MAX_PORTABLE_BOARD_MANIFEST_BYTES } from '../../../../apps/soundboard/main/portable-board';
import { SOUND_MUTATION_BATCH_SIZE, type SoundBoard } from '../../../../apps/soundboard/shared/desktop-api';

const roots: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-'));
  roots.push(root);
  return { root, store: new LibraryStore(root) };
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('soundboard library store', () => {
  it('initializes a versioned empty library and serializes board mutations', async () => {
    const { root, store } = await setup();
    const [first, second] = await Promise.all([store.createBoard('Effects'), store.createBoard('Music')]);
    expect(first.boards).toHaveLength(1);
    expect(second.boards.map((board) => board.name)).toEqual(['Effects', 'Music']);
    expect(JSON.parse(await readFile(path.join(root, 'library.json'), 'utf8'))).toEqual(second);
  });

  it('trims and validates names and rejects malformed manifests', async () => {
    const { root, store } = await setup();
    await expect(store.createBoard('   ')).rejects.toThrow(/name/);
    const manifest = path.join(root, 'library.json');
    // A well-formed version 2 manifest must load, not be treated as malformed.
    await writeFile(manifest, '{"version":2,"boards":[]}');
    await expect(new LibraryStore(root).load()).resolves.toEqual({ version: 2, boards: [] });
    for (const malformed of ['{"version":3,"boards":[]}', '{"version":2}', '{"version":2,"boards":{}}', '[]']) {
      await writeFile(manifest, malformed);
      await expect(new LibraryStore(root).load()).rejects.toThrow(/invalid format/);
      // The unreadable manifest is left on disk for repair rather than overwritten.
      expect(await readFile(manifest, 'utf8')).toBe(malformed);
    }
  });

  it('copies supported imports into managed storage and deletes removed audio', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0];
    const source = path.join(root, 'door.wav');
    await writeFile(source, Buffer.from([1, 2, 3]));
    const imported = await store.importSounds(board.id, [source]);
    const sound = imported.boards[0].sounds[0];
    expect(sound.name).toBe('door');
    expect(sound.fileName).toBe(`${sound.id}.wav`);
    expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
    expect((await store.removeSound(board.id, sound.id)).boards[0].sounds).toEqual([]);
    await expect(lstat(path.join(root, 'audio', sound.fileName))).rejects.toMatchObject({ code: 'ENOENT' });
    // Removal moves the audio to the trash rather than deleting it.
    const [entry] = await readdir(path.join(root, 'trash'));
    expect((await lstat(path.join(root, 'trash', entry, sound.fileName))).isFile()).toBe(true);
  });

  it('removes a board and all of its managed sounds, including the last board', async () => {
    const { root, store } = await setup();
    const first = (await store.createBoard('Effects')).boards[0];
    const second = (await store.createBoard('Music')).boards[1];
    const source = path.join(root, 'door.wav');
    await writeFile(source, 'audio');
    const sound = (await store.importSounds(first.id, [source])).boards[0].sounds[0];

    const afterFirstRemoval = await store.removeBoard(first.id);

    expect(afterFirstRemoval.boards.map((board) => board.id)).toEqual([second.id]);
    await expect(lstat(path.join(root, 'audio', sound.fileName))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await lstat(source)).toMatchObject({ size: 5 });
    await expect(store.removeBoard(second.id)).resolves.toEqual({ version: 2, boards: [] });
  });

  it('removes a board batch with one library revision and restores the original order', async () => {
    const { root, store } = await setup();
    const originalBoards: SoundBoard[] = [];
    for (let index = 0; index < 4; index += 1) {
      const created = await store.createBoard(`Board ${index + 1}`);
      const board = created.boards.at(-1)!;
      const source = path.join(root, `board-${index + 1}.wav`);
      await writeFile(source, `audio-${index + 1}`);
      const imported = await store.importSounds(board.id, [source]);
      originalBoards.push(imported.boards.find((item) => item.id === board.id)!);
    }
    const initial = await store.load();
    const selected = [originalBoards[0]!, originalBoards[2]!];

    const removed = await store.removeBoards(selected.map((board) => board.id));

    expect(removed.boards.map((board) => board.id)).toEqual([originalBoards[1]!.id, originalBoards[3]!.id]);
    expect(JSON.parse(await readFile(path.join(root, 'library.json.bak'), 'utf8'))).toEqual(initial);
    expect((await store.listRemoved()).map((item) => item.name)).toEqual(['Board 3', 'Board 1']);
    for (const board of selected) {
      for (const sound of board.sounds) {
        await expect(lstat(path.join(root, 'audio', sound.fileName))).rejects.toMatchObject({ code: 'ENOENT' });
      }
    }

    const restored = await store.undoRemovals(selected.length);
    expect(restored.boards).toEqual(initial.boards);
    expect(await store.listRemoved()).toEqual([]);
    for (const board of selected) {
      for (const sound of board.sounds) expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
    }
  });

  it('rejects invalid board removal batches before changing the library', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0]!;
    const before = await readFile(path.join(root, 'library.json'), 'utf8');
    const missing = '26a00123-1234-4234-8234-123456789099';

    await expect(store.removeBoards([])).rejects.toThrow(/between 1 and/);
    await expect(store.removeBoards([board.id, board.id])).rejects.toThrow(/unique/);
    await expect(store.removeBoards([board.id, missing])).rejects.toThrow(/Board was not found/);
    await expect(store.removeBoards(new Array(SOUND_MUTATION_BATCH_SIZE + 1).fill(board.id))).rejects.toThrow(/between 1 and/);

    expect(await readFile(path.join(root, 'library.json'), 'utf8')).toBe(before);
    expect(await readdir(path.join(root, 'trash')).catch(() => [])).toEqual([]);
    expect((await store.load()).boards.map((item) => item.id)).toEqual([board.id]);
  });

  it('leaves the library untouched if a batch import contains an unsupported file', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0];
    const good = path.join(root, 'good.mp3');
    const bad = path.join(root, 'bad.exe');
    await writeFile(good, 'audio');
    await writeFile(bad, 'nope');
    await expect(store.importSounds(board.id, [good, bad])).rejects.toThrow(/Unsupported/);
    expect((await store.load()).boards[0].sounds).toEqual([]);
    expect(await readdir(path.join(root, 'audio'))).toEqual([]);
  });

  it('normalizes empty and overlong imported names so the manifest remains loadable', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0];
    const hiddenName = path.join(root, '   .mp3');
    const longName = path.join(root, `${'a'.repeat(130)}.wav`);
    await writeFile(hiddenName, 'audio');
    await writeFile(longName, 'audio');
    const imported = await store.importSounds(board.id, [hiddenName, longName]);
    expect(imported.boards[0].sounds.map((sound) => sound.name)).toEqual(['Untitled sound', 'a'.repeat(100)]);
    expect((await new LibraryStore(root).load()).boards[0].sounds).toHaveLength(2);
  });

  it('recovers from a rejected initial load after the manifest is repaired', async () => {
    const { root } = await setup();
    await writeFile(path.join(root, 'library.json'), '{broken');
    const store = new LibraryStore(root);
    await expect(store.load()).rejects.toThrow();
    await writeFile(path.join(root, 'library.json'), '{"version":2,"boards":[]}');
    expect((await store.load()).boards).toEqual([]);
  });

  it('migrates version 1 libraries atomically and normalizes playback defaults across reloads', async () => {
    const { root } = await setup();
    const legacy = {
      version: 1,
      boards: [{
        id: '26a00123-1234-4234-8234-123456789013',
        name: 'Legacy',
        sounds: [{ id: '26a00123-1234-4234-8234-123456789012', name: 'Door', fileName: '26a00123-1234-4234-8234-123456789012.wav' }],
      }],
    };
    await writeFile(path.join(root, 'library.json'), JSON.stringify(legacy));
    const migrated = await new LibraryStore(root).load();
    expect(migrated.version).toBe(2);
    expect(migrated.boards[0].sounds[0].playback).toEqual({ startTime: 0, endTime: null, loop: false, shortcut: null });
    expect(JSON.parse(await readFile(path.join(root, 'library.json'), 'utf8'))).toEqual(migrated);
    expect(await new LibraryStore(root).load()).toEqual(migrated);
  });

  it('leaves malformed version 1 manifests unchanged when migration validation fails', async () => {
    const { root } = await setup();
    const legacy = JSON.stringify({ version: 1, boards: [{ id: 'bad', name: 'Legacy', sounds: [] }] });
    const manifest = path.join(root, 'library.json');
    await writeFile(manifest, legacy);
    await expect(new LibraryStore(root).load()).rejects.toThrow(/invalid board/);
    expect(await readFile(manifest, 'utf8')).toBe(legacy);
  });

  it('validates playback ranges, shortcut codes and strict setting fields', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0];
    const source = path.join(root, 'door.wav');
    await writeFile(source, 'audio');
    const sound = (await store.importSounds(board.id, [source])).boards[0].sounds[0];
    const settings = { startTime: 0, endTime: null, loop: false, shortcut: null };
    await expect(store.updateSound(board.id, sound.id, { ...settings, startTime: Number.NaN })).rejects.toThrow(/playback/);
    await expect(store.updateSound(board.id, sound.id, { ...settings, startTime: 4, endTime: 4 })).rejects.toThrow(/playback/);
    await expect(store.updateSound(board.id, sound.id, { ...settings, shortcut: { code: 'ControlLeft', ctrl: true, alt: false, shift: false, meta: false } })).rejects.toThrow(/playback/);
    await expect(store.updateSound(board.id, sound.id, { ...settings, extra: true } as never)).rejects.toThrow(/playback/);
    await expect(store.updateSound('26a00123-1234-4234-8234-123456789099', sound.id, settings)).rejects.toThrow(/Board was not found/);
    await expect(store.updateSound(board.id, '26a00123-1234-4234-8234-123456789098', settings)).rejects.toThrow(/Sound was not found/);
    const persisted = JSON.parse(await readFile(path.join(root, 'library.json'), 'utf8'));
    persisted.boards[0].sounds[0].playback.extra = true;
    await writeFile(path.join(root, 'library.json'), JSON.stringify(persisted));
    await rm(path.join(root, 'library.json.bak'), { force: true });
    await expect(new LibraryStore(root).load()).rejects.toThrow(/playback/);
  });

  it('rejects duplicate shortcuts per board, permits another board, and clears settings', async () => {
    const { root, store } = await setup();
    const boardA = (await store.createBoard('A')).boards[0];
    const boardB = (await store.createBoard('B')).boards[1];
    const source = path.join(root, 'door.wav');
    await writeFile(source, 'audio');
    const soundsA = (await store.importSounds(boardA.id, [source, source])).boards[0].sounds;
    const soundB = (await store.importSounds(boardB.id, [source])).boards[1].sounds[0];
    const shortcut = { code: 'KeyA', ctrl: true, alt: false, shift: false, meta: false };
    const assigned = { startTime: 1.25, endTime: 2.5, loop: true, shortcut };
    await store.updateSound(boardA.id, soundsA[0].id, assigned);
    await expect(store.updateSound(boardA.id, soundsA[1].id, assigned)).rejects.toThrow(/already assigned/);
    const otherBoardResult = await store.updateSound(boardB.id, soundB.id, assigned);
    expect(otherBoardResult.boards[1].sounds[0].playback).toEqual(assigned);
    const cleared = await store.updateSound(boardA.id, soundsA[0].id, { ...assigned, shortcut: null });
    expect(cleared.boards[0].sounds[0].playback?.shortcut).toBeNull();
    expect((await new LibraryStore(root).load()).boards[0].sounds[0].playback?.shortcut).toBeNull();
  });

  it('recovers after an atomic manifest replacement fails because the target is locked', async () => {
    const { root, store } = await setup();
    await store.load();
    const manifest = path.join(root, 'library.json');
    const backup = path.join(root, 'library.saved');
    await rename(manifest, backup);
    await mkdir(manifest);
    await expect(store.createBoard('Effects')).rejects.toThrow();
    await rm(manifest, { recursive: true });
    await rename(backup, manifest);
    expect((await store.createBoard('Effects')).boards.map((board) => board.name)).toEqual(['Effects']);
  });

  it('returns committed removal state even when managed-file cleanup fails', async () => {
    const { root } = await setup();
    const store = new LibraryStore(root, { moveFile: async () => { throw new Error('file locked'); } });
    const board = (await store.createBoard('Effects')).boards[0];
    const source = path.join(root, 'door.wav');
    await writeFile(source, 'audio');
    const sound = (await store.importSounds(board.id, [source])).boards[0].sounds[0];
    const result = await store.removeSound(board.id, sound.id);
    expect(result.boards[0].sounds).toEqual([]);
    expect((await store.load()).boards[0].sounds).toEqual([]);
    expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
  });

  describe('rolling backup and recovery', () => {
    const manifest = (root: string) => path.join(root, 'library.json');
    const backup = (root: string) => path.join(root, 'library.json.bak');

    it('writes the previous good library to library.json.bak before each save', async () => {
      const { root, store } = await setup();
      await store.createBoard('First');
      await store.createBoard('Second');
      expect(JSON.parse(await readFile(backup(root), 'utf8')).boards.map((b: { name: string }) => b.name)).toEqual(['First']);
      expect(JSON.parse(await readFile(manifest(root), 'utf8')).boards).toHaveLength(2);
    });

    it('restores from the backup, sets the damaged file aside, and reports the recovery', async () => {
      const { root, store } = await setup();
      await store.createBoard('First');
      await store.createBoard('Second');
      await writeFile(manifest(root), '{broken');
      const reopened = new LibraryStore(root, { now: () => Date.UTC(2026, 0, 2, 3, 4, 5, 6) });
      expect((await reopened.load()).boards.map((b) => b.name)).toEqual(['First']);
      expect(reopened.recoveryState()).toBe('restored');
      expect(await readFile(path.join(root, 'library.json.damaged-2026-01-02T03-04-05-006Z'), 'utf8')).toBe('{broken');
      expect(JSON.parse(await readFile(manifest(root), 'utf8')).boards).toHaveLength(1);
      expect((await new LibraryStore(root).load()).boards).toHaveLength(1);
    });

    it('restores from the backup when library.json is missing', async () => {
      const { root, store } = await setup();
      await store.createBoard('First');
      await store.createBoard('Second');
      await rm(manifest(root));
      const reopened = new LibraryStore(root);
      expect((await reopened.load()).boards).toHaveLength(1);
      expect(reopened.recoveryState()).toBe('restored');
    });

    it('does not let an invalid current file overwrite the last good backup', async () => {
      const { root, store } = await setup();
      await store.createBoard('First');
      await store.createBoard('Second');
      await writeFile(manifest(root), '{broken');
      // The store backs up its own last-written (valid) text, never the broken file on disk.
      await store.createBoard('Third');
      const savedBackup = JSON.parse(await readFile(backup(root), 'utf8')) as { boards: unknown[] };
      expect(savedBackup.boards).toHaveLength(2);
    });

    it('reports a damaged library with no usable backup and leaves the file in place', async () => {
      const { root } = await setup();
      await writeFile(manifest(root), '{broken');
      await writeFile(backup(root), '{"version":9}');
      const store = new LibraryStore(root);
      await expect(store.load()).rejects.toBeInstanceOf(LibraryDamagedError);
      await expect(store.load()).rejects.toThrow(/damaged/);
      expect(store.recoveryState()).toBe('damaged');
      expect(await readFile(manifest(root), 'utf8')).toBe('{broken');
    });

    it('starts fresh by quarantining the damaged file with a timestamp, and refuses otherwise', async () => {
      const { root } = await setup();
      await writeFile(manifest(root), '{broken');
      const store = new LibraryStore(root, { now: () => Date.UTC(2026, 5, 7, 8, 9, 10, 11) });
      await expect(store.startFresh()).rejects.toThrow(/not damaged/);
      await expect(store.load()).rejects.toThrow();
      await expect(store.startFresh()).resolves.toEqual({ version: 2, boards: [] });
      expect(store.recoveryState()).toBe('none');
      expect(await readFile(path.join(root, 'library.json.damaged-2026-06-07T08-09-10-011Z'), 'utf8')).toBe('{broken');
      expect((await store.createBoard('Fresh')).boards).toHaveLength(1);
      await expect(store.startFresh()).rejects.toThrow(/not damaged/);
    });

    it('clears the damaged state once the file is repaired and reloaded', async () => {
      const { root } = await setup();
      await writeFile(manifest(root), '{broken');
      const store = new LibraryStore(root);
      await expect(store.load()).rejects.toThrow();
      await writeFile(manifest(root), '{"version":2,"boards":[]}');
      await store.load();
      expect(store.recoveryState()).toBe('none');
    });
  });

  describe('safe deletion', () => {
    const DAY = 24 * 60 * 60 * 1000;

    async function withSound(options: ConstructorParameters<typeof LibraryStore>[1] = {}) {
      const { root } = await setup();
      const store = new LibraryStore(root, options);
      const board = (await store.createBoard('Effects')).boards[0];
      const source = path.join(root, 'door.wav');
      await writeFile(source, 'audio');
      const sound = (await store.importSounds(board.id, [source])).boards[0].sounds[0];
      return { root, store, board, sound };
    }

    it('undoes a sound removal: metadata, position, settings and audio come back', async () => {
      const { root, store, board } = await withSound();
      const second = path.join(root, 'two.wav');
      await writeFile(second, 'two');
      const imported = await store.importSounds(board.id, [second]);
      const [first, other] = imported.boards[0].sounds;
      const settings = { startTime: 1, endTime: 2, loop: true, shortcut: { code: 'KeyA', ctrl: false, alt: false, shift: false, meta: false } };
      await store.updateSound(board.id, first.id, settings);
      await store.removeSound(board.id, first.id);
      const restored = await store.undoRemoval();
      expect(restored.boards[0].sounds.map((s) => s.id)).toEqual([first.id, other.id]);
      expect(restored.boards[0].sounds[0].playback).toEqual(settings);
      expect((await lstat(path.join(root, 'audio', first.fileName))).isFile()).toBe(true);
      expect(await new LibraryStore(root).load()).toEqual(restored);
    });

    it('drops a restored shortcut that another sound claimed in the meantime', async () => {
      const { root, store, board } = await withSound();
      const second = path.join(root, 'two.wav');
      await writeFile(second, 'two');
      const [first, other] = (await store.importSounds(board.id, [second])).boards[0].sounds;
      const shortcut = { code: 'KeyA', ctrl: false, alt: false, shift: false, meta: false };
      await store.updateSound(board.id, first.id, { startTime: 0, endTime: null, loop: false, shortcut });
      await store.removeSound(board.id, first.id);
      await store.updateSound(board.id, other.id, { startTime: 0, endTime: null, loop: false, shortcut });
      const restored = await store.undoRemoval();
      expect(restored.boards[0].sounds.find((s) => s.id === first.id)?.playback?.shortcut).toBeNull();
      await expect(new LibraryStore(root).load()).resolves.toEqual(restored);
    });

    it('undoes a board removal including all of its sounds, last removal first', async () => {
      const { root, store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      await store.removeBoard(board.id);
      const boardBack = await store.undoRemoval();
      expect(boardBack.boards.map((b) => b.id)).toEqual([board.id]);
      expect(boardBack.boards[0].sounds).toEqual([]);
      const soundBack = await store.undoRemoval();
      expect(soundBack.boards[0].sounds.map((s) => s.id)).toEqual([sound.id]);
      expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
      await expect(store.undoRemoval()).rejects.toThrow(/nothing to restore/);
    });

    it('keeps the removal undoable when it cannot be applied', async () => {
      const { store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      await store.removeBoard(board.id);
      // Undo order is LIFO; removing the stack top first restores the board, then the sound.
      await store.undoRemoval();
      await store.removeBoard(board.id);
      await expect(store.undoRemoval()).resolves.toBeDefined();
    });

    it('fails clearly, and keeps the entry, when the trashed audio has been purged', async () => {
      const { root, store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      await rm(path.join(root, 'trash'), { recursive: true });
      await expect(store.undoRemoval()).rejects.toThrow(/no longer available/);
      expect((await store.load()).boards[0].sounds).toEqual([]);
    });

    it('purges trash entries older than the retention period on the next launch only', async () => {
      let clock = Date.UTC(2026, 0, 1);
      const { root, store, board, sound } = await withSound({ now: () => clock });
      await store.removeSound(board.id, sound.id);
      const [entry] = await readdir(path.join(root, 'trash'));
      clock += 29 * DAY;
      await new LibraryStore(root, { now: () => clock }).load();
      expect(await readdir(path.join(root, 'trash'))).toEqual([entry]);
      clock += 2 * DAY;
      await new LibraryStore(root, { now: () => clock }).load();
      expect(await readdir(path.join(root, 'trash'))).toEqual([]);
    });

    it('moves orphaned audio into the trash at launch and leaves referenced audio alone', async () => {
      const { root, sound } = await withSound();
      const orphan = '26a00123-1234-4234-8234-123456789099.mp3';
      await writeFile(path.join(root, 'audio', orphan), 'orphan');
      await new LibraryStore(root).load();
      expect(await readdir(path.join(root, 'audio'))).toEqual([sound.fileName]);
      const [entry] = await readdir(path.join(root, 'trash'));
      expect(await readdir(path.join(root, 'trash', entry))).toEqual([orphan]);
    });

    it('does not trash audio when the library failed to load', async () => {
      const { root, sound } = await withSound();
      await writeFile(path.join(root, 'library.json'), '{broken');
      await rm(path.join(root, 'library.json.bak'), { force: true });
      await expect(new LibraryStore(root).load()).rejects.toThrow();
      expect(await readdir(path.join(root, 'audio'))).toEqual([sound.fileName]);
    });

    it('leaves a sound it could not move in audio/ so undo still works', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { root, store, board, sound } = await withSound({ moveFile: async (_from, to) => { if (String(to).includes('trash')) throw new Error('file locked'); } });
      await store.removeSound(board.id, sound.id);
      const restored = await store.undoRemoval();
      expect(restored.boards[0].sounds.map((s) => s.id)).toEqual([sound.id]);
      expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
    });

    it('keeps audio left in audio/ recoverable after a transient move failure and restart', async () => {
      let failNextTrashMove = true;
      const { root } = await setup();
      const store = new LibraryStore(root, {
        moveFile: async (from, to) => {
          if (failNextTrashMove && String(to).includes(`${path.sep}trash${path.sep}`)) {
            failNextTrashMove = false;
            throw new Error('file locked');
          }
          await rename(from, to);
        },
      });
      const board = (await store.createBoard('Effects')).boards[0]!;
      const source = path.join(root, 'door.wav');
      await writeFile(source, 'audio');
      const sound = (await store.importSounds(board.id, [source])).boards[0]!.sounds[0]!;
      await store.removeSound(board.id, sound.id);
      expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);

      // This is also the on-disk format written by the previous version, which committed the
      // library first and could leave managed audio in audio/ when a rename was temporarily blocked.
      const reopened = new LibraryStore(root);
      await reopened.load();
      expect(await readdir(path.join(root, 'audio'))).toContain(sound.fileName);
      const [removed] = await reopened.listRemoved();
      expect(removed).toMatchObject({ kind: 'sound', name: 'door', boardName: 'Effects' });

      const restored = await reopened.undoRemoval(removed!.id);
      expect(restored.boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
      expect(await readFile(path.join(root, 'audio', sound.fileName), 'utf8')).toBe('audio');
      expect(await reopened.listRemoved()).toEqual([]);
    });

    it('ignores a durable removal intent when the active library still contains the item', async () => {
      const { root, board, sound } = await withSound();
      const entry = '1700000000000-26a00123-1234-4234-8234-123456789012';
      const entryPath = path.join(root, 'trash', entry);
      await mkdir(entryPath, { recursive: true });
      await writeFile(path.join(entryPath, 'removal.json'), JSON.stringify({
        version: 1,
        removedAt: 1_700_000_000_000,
        kind: 'sound',
        boardId: board.id,
        boardName: board.name,
        index: 0,
        sound,
      }));

      // Models a crash after the intent was written but before library.json was replaced.
      const reopened = new LibraryStore(root);
      expect((await reopened.load()).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
      expect(await reopened.listRemoved()).toEqual([]);
      expect(await readFile(path.join(root, 'audio', sound.fileName), 'utf8')).toBe('audio');
    });

    it('does not commit a removal when its durable intent cannot be created', async () => {
      const { root, store, board, sound } = await withSound();
      await writeFile(path.join(root, 'trash'), 'not a directory');
      await expect(store.removeSound(board.id, sound.id)).rejects.toThrow();
      await rm(path.join(root, 'trash'));

      expect((await store.load()).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
      expect(await readFile(path.join(root, 'audio', sound.fileName), 'utf8')).toBe('audio');
    });

    it('does not overwrite existing audio or duplicate an active sound during restore', async () => {
      const { root, store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      const target = path.join(root, 'audio', sound.fileName);
      await writeFile(target, 'keep existing audio');

      await expect(store.undoRemoval()).rejects.toThrow(/already exists/);
      expect(await readFile(target, 'utf8')).toBe('keep existing audio');
      expect((await store.load()).boards[0]!.sounds).toEqual([]);
      expect(await store.listRemoved()).toHaveLength(1);
    });

    it('keeps an undo manifest available if the restored primary later falls back to its backup', async () => {
      const { root, store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      const [removal] = await store.listRemoved();
      await store.undoRemoval(removal!.id);
      expect(await store.listRemoved()).toEqual([]);

      // Undo's rolling backup is the removed generation. A damaged primary must not lose its
      // corresponding removal record before the 30-day retention expires.
      await writeFile(path.join(root, 'library.json'), '{broken');
      const recovered = new LibraryStore(root);
      expect((await recovered.load()).boards[0]!.sounds).toEqual([]);
      expect(recovered.recoveryState()).toBe('restored');
      const [available] = await recovered.listRemoved();
      expect(available).toMatchObject({ kind: 'sound', name: 'door' });
      expect((await recovered.undoRemoval(available!.id)).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
    });

    it('shows only the newest persisted removal for a sound after interrupted trash cleanup', async () => {
      const { root, store, board, sound } = await withSound();
      await store.removeSound(board.id, sound.id);
      const [current] = await store.listRemoved();
      const olderTimestamp = current!.removedAt - 1;
      const oldEntry = `${olderTimestamp}-26a00123-1234-4234-8234-123456789012`;
      const oldEntryPath = path.join(root, 'trash', oldEntry);
      await mkdir(oldEntryPath, { recursive: true });
      await writeFile(path.join(oldEntryPath, 'removal.json'), JSON.stringify({
        version: 1,
        removedAt: olderTimestamp,
        kind: 'sound',
        boardId: board.id,
        boardName: board.name,
        index: 0,
        sound,
      }));

      const reopened = new LibraryStore(root);
      await reopened.load();
      const removed = await reopened.listRemoved();
      expect(removed).toHaveLength(1);
      expect(removed[0]!.id).toBe(current!.id);
      await expect(reopened.undoRemoval(oldEntry)).rejects.toThrow(/nothing to restore/);
      expect((await reopened.undoRemoval(current!.id)).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
    });

    it('does not list an older sound removal covered by a newer board removal', async () => {
      const { root, store, board, sound } = await withSound();
      const olderTimestamp = Date.now() - 1;
      const oldEntry = `${olderTimestamp}-26a00123-1234-4234-8234-123456789012`;
      const oldEntryPath = path.join(root, 'trash', oldEntry);
      await mkdir(oldEntryPath, { recursive: true });
      await writeFile(path.join(oldEntryPath, 'removal.json'), JSON.stringify({
        version: 1,
        removedAt: olderTimestamp,
        kind: 'sound',
        boardId: board.id,
        boardName: board.name,
        index: 0,
        sound,
      }));
      await store.removeBoard(board.id);

      const reopened = new LibraryStore(root);
      await reopened.load();
      const [removed] = await reopened.listRemoved();
      expect(await reopened.listRemoved()).toHaveLength(1);
      expect(removed).toMatchObject({ kind: 'board', name: 'Effects', soundCount: 1 });
      expect((await reopened.undoRemoval(removed!.id)).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
      expect(await reopened.listRemoved()).toEqual([]);
    });
  });

  it('keeps the sound file index in step with imports, removals, undo and failed mutations', async () => {
    const { root, store } = await setup();
    const source = path.join(root, 'a.wav');
    await writeFile(source, 'audio');
    const board = (await store.createBoard('Effects')).boards[0]!;
    expect(await store.soundFileName('26a00123-1234-4234-8234-123456789012')).toBeUndefined();
    const sound = (await store.importSounds(board.id, [source])).boards[0]!.sounds[0]!;
    expect(await store.soundFileName(sound.id)).toBe(sound.fileName);
    const load = vi.spyOn(store, 'load');
    await store.soundFileName(sound.id);
    await store.soundFileName(sound.id);
    expect(load).not.toHaveBeenCalled();
    await store.removeSound(board.id, sound.id);
    expect(await store.soundFileName(sound.id)).toBeUndefined();
    await store.undoRemoval();
    expect(await store.soundFileName(sound.id)).toBe(sound.fileName);
    await expect(store.removeSound(board.id, '26a00123-1234-4234-8234-123456789099')).rejects.toThrow();
    expect(await store.soundFileName(sound.id)).toBe(sound.fileName);
    await store.removeBoard(board.id);
    expect(await store.soundFileName(sound.id)).toBeUndefined();
    await store.undoRemoval();
    expect(await store.soundFileName(sound.id)).toBe(sound.fileName);
  });
});

describe('soundboard persisted removals and save IO', () => {
  const DAY = 24 * 60 * 60 * 1000;
  async function withSound(options: ConstructorParameters<typeof LibraryStore>[1] = {}) {
    const { root } = await setup();
    const store = new LibraryStore(root, options);
    const board = (await store.createBoard('Effects')).boards[0]!;
    const source = path.join(root, 'door.wav');
    await writeFile(source, 'audio');
    const sound = (await store.importSounds(board.id, [source])).boards[0]!.sounds[0]!;
    return { root, store, board, sound };
  }

  it('lists removals newest first and restores a chosen one after a restart', async () => {
    const { root, store, board, sound } = await withSound();
    const source = path.join(root, 'two.wav');
    await writeFile(source, 'two');
    const second = (await store.importSounds(board.id, [source])).boards[0]!.sounds[1]!;
    await store.removeSound(board.id, sound.id);
    await store.removeSound(board.id, second.id);

    const reopened = new LibraryStore(root);
    const listed = await reopened.listRemoved();
    expect(listed.map((item) => item.name)).toEqual(['two', 'door']);
    expect(listed[0]).toMatchObject({ kind: 'sound', boardName: 'Effects' });
    const restored = await reopened.undoRemoval(listed[1]!.id);
    expect(restored.boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
    expect((await reopened.listRemoved()).map((item) => item.name)).toEqual(['two']);
    // Restoring clears the trash entry, so a third launch no longer lists it.
    expect((await new LibraryStore(root).listRemoved()).map((item) => item.name)).toEqual(['two']);
  });

  it('removes and restores a sound batch with one library revision and original ordering', async () => {
    const { root, store, board } = await withSound();
    const otherSources = ['two.wav', 'three.wav', 'four.wav'].map((name) => path.join(root, name));
    await Promise.all(otherSources.map((source, index) => writeFile(source, `audio-${index}`)));
    await store.importSounds(board.id, otherSources);
    const initial = (await store.load()).boards[0]!.sounds;

    const removed = await store.removeSounds(board.id, [initial[0]!.id, initial[2]!.id]);
    expect(removed.boards[0]!.sounds.map((item) => item.id)).toEqual([initial[1]!.id, initial[3]!.id]);
    expect(JSON.parse(await readFile(path.join(root, 'library.json.bak'), 'utf8')).boards[0].sounds.map((item: { id: string }) => item.id)).toEqual(initial.map((item) => item.id));
    expect((await new LibraryStore(root).listRemoved()).map((item) => item.name)).toEqual(['three', 'door']);
    for (const sound of [initial[0]!, initial[2]!]) {
      await expect(lstat(path.join(root, 'audio', sound.fileName))).rejects.toMatchObject({ code: 'ENOENT' });
    }

    const reopened = new LibraryStore(root);
    const restored = await reopened.undoRemovals(2);
    expect(restored.boards[0]!.sounds.map((item) => item.id)).toEqual(initial.map((item) => item.id));
    expect((await reopened.listRemoved())).toEqual([]);
    for (const sound of initial) expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
  });

  it('rejects duplicate, missing, empty, and over-limit removal batches without changing the library', async () => {
    const { root, store, board, sound } = await withSound();
    const before = await readFile(path.join(root, 'library.json'), 'utf8');
    const missing = '26a00123-1234-4234-8234-123456789099';
    await expect(store.removeSounds(board.id, [])).rejects.toThrow(/between 1 and/);
    await expect(store.removeSounds(board.id, [sound.id, sound.id])).rejects.toThrow(/unique/);
    await expect(store.removeSounds(board.id, [sound.id, missing])).rejects.toThrow(/Sound was not found/);
    await expect(store.removeSounds(board.id, new Array(SOUND_MUTATION_BATCH_SIZE + 1).fill(sound.id))).rejects.toThrow(/between 1 and/);
    expect(await readFile(path.join(root, 'library.json'), 'utf8')).toBe(before);
    expect(await readdir(path.join(root, 'trash')).catch(() => [])).toEqual([]);
    expect((await store.load()).boards[0]!.sounds.map((item) => item.id)).toEqual([sound.id]);
  });

  it('restores a removed board with its sounds after a restart', async () => {
    const { root, store, board, sound } = await withSound();
    await store.removeBoard(board.id);
    const reopened = new LibraryStore(root);
    const [item] = await reopened.listRemoved();
    expect(item).toMatchObject({ kind: 'board', name: 'Effects', soundCount: 1 });
    const restored = await reopened.undoRemoval(item!.id);
    expect(restored.boards[0]!.sounds.map((entry) => entry.id)).toEqual([sound.id]);
    expect((await lstat(path.join(root, 'audio', sound.fileName))).isFile()).toBe(true);
  });

  it('ignores trash entries without a valid manifest and expired entries', async () => {
    let clock = Date.UTC(2026, 0, 1);
    const { root, store, board, sound } = await withSound({ now: () => clock });
    await store.removeSound(board.id, sound.id);
    const [entry] = await readdir(path.join(root, 'trash'));
    await writeFile(path.join(root, 'trash', entry!, 'removal.json'), '{"version":1,"kind":"sound"}');
    expect(await new LibraryStore(root, { now: () => clock }).listRemoved()).toEqual([]);
    await mkdir(path.join(root, 'trash', `${clock}-orphan`), { recursive: true });
    expect(await new LibraryStore(root, { now: () => clock }).listRemoved()).toEqual([]);
    clock += 31 * DAY;
    await new LibraryStore(root, { now: () => clock }).load();
    expect(await readdir(path.join(root, 'trash'))).toEqual([]);
  });

  it('rejects restoring an unknown removal id', async () => {
    const { store } = await withSound();
    await expect(store.undoRemoval('1-unknown')).rejects.toThrow(/nothing to restore/);
  });

  it('saves from memory (never re-reading library.json) and writes the backup only when content changed', async () => {
    const { root, store, board } = await withSound();
    const before = await readFile(path.join(root, 'library.json.bak'), 'utf8');
    await store.renameBoard(board.id, 'Renamed');
    const backupAfter = await readFile(path.join(root, 'library.json.bak'), 'utf8');
    expect(backupAfter).not.toBe(before);
    expect(JSON.parse(backupAfter).boards[0].name).toBe('Effects');

    // A no-op save (same name) writes neither file.
    const mtime = (await lstat(path.join(root, 'library.json'))).mtimeMs;
    const backupMtime = (await lstat(path.join(root, 'library.json.bak'))).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.renameBoard(board.id, 'Renamed');
    expect((await lstat(path.join(root, 'library.json'))).mtimeMs).toBe(mtime);
    expect((await lstat(path.join(root, 'library.json.bak'))).mtimeMs).toBe(backupMtime);
  });

  it('exports a movable board folder and imports it with fresh IDs and preserved settings', async () => {
    const { root, store } = await setup();
    const parent = path.join(root, 'transfer');
    await mkdir(parent);
    const originalBoard = (await store.createBoard('Studio Effects')).boards[0]!;
    const originalAudio = path.join(root, 'door.wav');
    await writeFile(originalAudio, Buffer.from('portable-audio'));
    const shortcut = { code: 'KeyD', ctrl: true, alt: false, shift: false, meta: false };
    const original = (await store.importSounds(originalBoard.id, [originalAudio])).boards[0]!;
    const originalSound = original.sounds[0]!;
    await store.updateSound(originalBoard.id, originalSound.id, { startTime: 0.25, endTime: 1.5, loop: true, shortcut });

    const existingBoard = (await store.createBoard('Other board')).boards.at(-1)!;
    const otherAudio = path.join(root, 'other.wav');
    await writeFile(otherAudio, 'other-audio');
    const otherSound = (await store.importSounds(existingBoard.id, [otherAudio])).boards.at(-1)!.sounds[0]!;
    await store.updateSound(existingBoard.id, otherSound.id, { startTime: 0, endTime: null, loop: false, shortcut });

    const exported = await store.exportBoard(originalBoard.id, parent);
    expect(path.basename(exported.directory)).toBe('Studio Effects (Portable)');
    const manifestPath = path.join(exported.directory, 'board.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { format: string; version: number; board: { id?: string; name: string; sounds: Array<{ id?: string; name: string; fileName: string; playback: unknown }> } };
    expect(manifest).toMatchObject({ format: 'lumasoundboard-board', version: 1, board: { name: 'Studio Effects' } });
    expect(manifest.board.id).toBeUndefined();
    expect(manifest.board.sounds[0]).toMatchObject({
      name: 'door',
      playback: { startTime: 0.25, endTime: 1.5, loop: true, shortcut },
    });
    expect(manifest.board.sounds[0]!.fileName).toBe('sound-001.wav');
    expect(manifest.board.sounds[0]!.fileName).not.toContain(originalSound.id);
    expect(manifest.board.sounds[0]!.id).toBeUndefined();

    const moved = path.join(root, 'Moved Studio Effects');
    await rename(exported.directory, moved);
    // Finder/Explorer metadata and extra loose files do not invalidate the package.
    await writeFile(path.join(moved, '.DS_Store'), 'metadata');
    await writeFile(path.join(moved, 'audio', '.DS_Store'), 'metadata');
    await writeFile(path.join(moved, 'audio', 'unreferenced.wav'), 'ignored');

    const destination = new LibraryStore(path.join(root, 'second-library'));
    const beforeBoard = (await destination.createBoard('Other board')).boards[0]!;
    const beforeAudio = path.join(root, 'before.wav');
    await writeFile(beforeAudio, 'before-audio');
    const sameShortcut = (await destination.importSounds(beforeBoard.id, [beforeAudio])).boards[0]!.sounds[0]!;
    await destination.updateSound(beforeBoard.id, sameShortcut.id, { startTime: 0, endTime: null, loop: false, shortcut });
    const result = await destination.importBoard(moved);

    expect(result.boardId).not.toBe(originalBoard.id);
    expect(result.boardName).toBe('Studio Effects');
    const importedBoard = result.library.boards.find((item) => item.id === result.boardId)!;
    expect(importedBoard.id).not.toBe(originalBoard.id);
    expect(importedBoard.sounds).toHaveLength(1);
    const importedSound = importedBoard.sounds[0]!;
    expect(importedSound.id).not.toBe(originalSound.id);
    expect(importedSound).toMatchObject({ name: 'door', playback: { startTime: 0.25, endTime: 1.5, loop: true, shortcut } });
    expect(importedSound.fileName).toBe(`${importedSound.id}.wav`);
    expect(await readFile(path.join(root, 'second-library', 'audio', importedSound.fileName))).toEqual(Buffer.from('portable-audio'));
    expect(importedBoard.sounds[0]!.playback?.shortcut).toEqual(result.library.boards[0]!.sounds[0]!.playback?.shortcut);
  });

  it('rejects malformed references, path traversal, symlinks, and same-board shortcut conflicts without partial import', async (context) => {
    const { root, store } = await setup();
    const sourceBoard = (await store.createBoard('Effects')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(sourceBoard.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(sourceBoard.id, exportParent);
    const packageManifest = path.join(exported.directory, 'board.json');
    const originalManifest = JSON.parse(await readFile(packageManifest, 'utf8')) as { format: string; version: number; board: { name: string; sounds: Array<{ name: string; fileName: string; playback: Record<string, unknown> }> } };
    const destinationRoot = path.join(root, 'destination');
    const destination = new LibraryStore(destinationRoot);
    const before = await destination.load();

    const emptyFolder = path.join(root, 'empty-folder');
    await mkdir(emptyFolder);
    await expect(destination.importBoard(emptyFolder)).rejects.toThrow(/No portable board manifest was found/);

    await writeFile(packageManifest, JSON.stringify({ ...originalManifest, board: { ...originalManifest.board, sounds: [{ ...originalManifest.board.sounds[0], fileName: '../outside.wav' }] } }));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/invalid sound/);
    expect(await destination.load()).toEqual(before);

    const conflictedPlayback = { ...originalManifest.board.sounds[0]!.playback, shortcut: { code: 'KeyD', ctrl: true, alt: false, shift: false, meta: false } };
    await writeFile(packageManifest, JSON.stringify({ ...originalManifest, board: { ...originalManifest.board, sounds: [
      { ...originalManifest.board.sounds[0], playback: conflictedPlayback },
      { ...originalManifest.board.sounds[0], name: 'duplicate shortcut', fileName: 'sound-002.wav', playback: conflictedPlayback },
    ] } }));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/duplicate shortcuts/);
    expect(await destination.load()).toEqual(before);

    await writeFile(packageManifest, JSON.stringify(originalManifest));
    const referencedPath = path.join(exported.directory, 'audio', originalManifest.board.sounds[0]!.fileName);
    await unlink(referencedPath);
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/A referenced sound file is missing/);
    try {
      await symlink(source, referencedPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/regular file/);
    expect(await destination.load()).toEqual(before);
    expect(await readdir(path.join(destinationRoot, 'audio'))).toEqual([]);
  });

  it('rejects oversized, malformed, and duplicate-file portable manifests before copying audio', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Manifest checks')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(board.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const manifestPath = path.join(exported.directory, 'board.json');
    const serialized = await readFile(manifestPath, 'utf8');
    const destinationRoot = path.join(root, 'destination');
    const destination = new LibraryStore(destinationRoot);
    const initial = await destination.load();

    await writeFile(manifestPath, Buffer.alloc(MAX_PORTABLE_BOARD_MANIFEST_BYTES + 1, 0x20));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/manifest exceeds/);
    await writeFile(manifestPath, '{');
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/manifest is not valid JSON/);

    const manifest = JSON.parse(serialized) as { board: { sounds: Array<{ name: string; fileName: string; playback: unknown }> } };
    await writeFile(manifestPath, JSON.stringify({
      format: 'lumasoundboard-board',
      version: 1,
      board: { name: 'Manifest checks', sounds: [manifest.board.sounds[0], { ...manifest.board.sounds[0], name: 'Duplicate reference', fileName: manifest.board.sounds[0]!.fileName.toUpperCase() }] },
    }));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/duplicate audio files/);

    await writeFile(manifestPath, JSON.stringify({
      format: 'lumasoundboard-board',
      version: 1,
      board: { name: 'Manifest checks', sounds: [{ ...manifest.board.sounds[0], fileName: 42 }] },
    }));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/invalid sound/);

    await writeFile(manifestPath, JSON.stringify({
      format: 'lumasoundboard-board',
      version: 1,
      board: { name: 'Manifest checks', sounds: [{ ...manifest.board.sounds[0], fileName: undefined }] },
    }));
    await expect(destination.importBoard(exported.directory)).rejects.toThrow(/invalid sound/);

    const validManifest = {
      format: 'lumasoundboard-board',
      version: 1,
      board: { name: 'Manifest checks', sounds: manifest.board.sounds },
    };
    const invalidManifests = [
      null,
      { ...validManifest, format: 'other-board-format' },
      { ...validManifest, extra: true },
      { ...validManifest, board: { ...validManifest.board, extra: true } },
      { ...validManifest, board: { ...validManifest.board, name: ' '.repeat(101) } },
      { ...validManifest, board: { ...validManifest.board, sounds: null } },
      { ...validManifest, board: { ...validManifest.board, sounds: [{ ...manifest.board.sounds[0], name: '   ' }] } },
    ];
    for (const invalidManifest of invalidManifests) {
      await writeFile(manifestPath, JSON.stringify(invalidManifest));
      await expect(destination.importBoard(exported.directory)).rejects.toThrow(/not a supported|invalid sound/);
    }
    expect(await destination.load()).toEqual(initial);
    expect(await readdir(path.join(destinationRoot, 'audio'))).toEqual([]);
  });

  it('gives a friendly error when the selected portable board folder no longer exists', async () => {
    const { root } = await setup();
    const missingPath = path.join(root, 'moved-or-deleted-board');

    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(missingPath)).rejects.toThrow(/selected portable board folder could not be found/);
  });

  it('rejects a symlinked manifest instead of reading outside the portable board folder', async (context) => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Manifest link')).boards[0]!;
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const manifestPath = path.join(exported.directory, 'board.json');
    const outsideManifest = path.join(root, 'outside-board.json');
    await rename(manifestPath, outsideManifest);
    try {
      await symlink(outsideManifest, manifestPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }

    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(exported.directory)).rejects.toThrow(/manifest must be a regular file/);
  });

  it('requires the selected portable board path to be a regular folder', async (context) => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Folder type')).boards[0]!;
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const filePath = path.join(root, 'not-a-folder');
    const aliasPath = path.join(root, 'folder-alias');
    await writeFile(filePath, 'ordinary file');
    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(filePath)).rejects.toThrow(/must be a regular folder/);

    try {
      await symlink(exported.directory, aliasPath, 'dir');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }
    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(aliasPath)).rejects.toThrow(/must be a regular folder/);
  });

  it('reports a missing audio folder when a portable manifest references sounds', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Missing audio')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(board.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    await rm(path.join(exported.directory, 'audio'), { recursive: true });

    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(exported.directory)).rejects.toThrow(/missing its audio folder/);
  });

  it('rejects a portable audio directory symlink instead of reading outside the selected board folder', async (context) => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Linked audio')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(board.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const audioDirectory = path.join(exported.directory, 'audio');
    const outsideAudio = path.join(root, 'outside-audio');
    await rename(audioDirectory, outsideAudio);
    try {
      await symlink(outsideAudio, audioDirectory, 'dir');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }

    await expect(new LibraryStore(path.join(root, 'destination')).importBoard(exported.directory)).rejects.toThrow(/audio folder must be a regular folder/);
  });

  it('rejects portable audio that changes after validation and cleans transfer output', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Changed source')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'before');
    await store.importSounds(board.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const portableAudio = path.join(exported.directory, 'audio', 'sound-001.wav');
    const destinationRoot = path.join(root, 'destination');

    const changingImport = new LibraryStore(destinationRoot, { copyPortableAudio: async (sourcePath, destinationPath, expected, onOwned) => {
      await writeFile(sourcePath, 'changed while importing');
      return copyPortableAudio(sourcePath, destinationPath, expected, onOwned);
    } });
    await expect(changingImport.importBoard(exported.directory)).rejects.toThrow(/Audio changed before it could be copied/);
    expect(await readdir(path.join(destinationRoot, 'audio'))).toEqual([]);

    const managedAudio = path.join(root, 'audio', (await store.load()).boards[0]!.sounds[0]!.fileName);
    const changedExport = new LibraryStore(root, { copyPortableAudio: async (sourcePath, destinationPath, expected, onOwned) => {
      await writeFile(sourcePath, 'changed while exporting');
      return copyPortableAudio(sourcePath, destinationPath, expected, onOwned);
    } });
    await expect(changedExport.exportBoard(board.id, exportParent)).rejects.toThrow(/Audio changed before it could be copied/);
    expect(await readdir(exportParent)).toEqual([path.basename(exported.directory)]);
    expect(await readFile(managedAudio, 'utf8')).toBe('changed while exporting');
    expect(await readFile(portableAudio, 'utf8')).toBe('changed while importing');
  });

  it('sanitizes reserved portable folder names and chooses a unique suffix on collision', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('CON')).boards[0]!;
    const parent = path.join(root, 'exports');
    await mkdir(parent);

    const first = await store.exportBoard(board.id, parent);
    const second = await store.exportBoard(board.id, parent);
    expect(path.basename(first.directory)).toBe('_CON (Portable)');
    expect(path.basename(second.directory)).toBe('_CON (Portable) (2)');
    expect(JSON.parse(await readFile(path.join(first.directory, 'board.json'), 'utf8')).board.name).toBe('CON');
  });

  it('rejects a file as the export parent before creating a portable folder', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Parent type')).boards[0]!;
    const parentFile = path.join(root, 'not-a-folder');
    await writeFile(parentFile, 'ordinary file');

    await expect(store.importBoard('relative-board-folder')).rejects.toThrow(/Choose a folder on disk/);
    await expect(store.exportBoard(board.id, 'relative-parent')).rejects.toThrow(/Choose a folder on disk/);
    await expect(store.exportBoard(board.id, parentFile)).rejects.toThrow(/regular destination folder/);
    expect(await readFile(parentFile, 'utf8')).toBe('ordinary file');
  });

  it('does not export a managed audio symlink that points outside the library', async (context) => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Managed link')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    const imported = await store.importSounds(board.id, [source]);
    const managedPath = path.join(root, 'audio', imported.boards[0]!.sounds[0]!.fileName);
    await unlink(managedPath);
    try {
      await symlink(source, managedPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }
    const parent = path.join(root, 'exports');
    await mkdir(parent);

    await expect(store.exportBoard(board.id, parent)).rejects.toThrow(/Managed audio must be a regular file/);
    expect(await readdir(parent)).toEqual([]);
  });

  it('uses a safe fallback for punctuation-only board names and truncates multibyte folder names', async () => {
    const { root, store } = await setup();
    const punctuation = (await store.createBoard('.')).boards[0]!;
    const longUnicode = (await store.createBoard('😀'.repeat(50))).boards.at(-1)!;
    const parent = path.join(root, 'exports');
    await mkdir(parent);

    const fallback = await store.exportBoard(punctuation.id, parent);
    const truncated = await store.exportBoard(longUnicode.id, parent);
    expect(path.basename(fallback.directory)).toBe('Board (Portable)');
    expect(path.basename(truncated.directory)).toBe(`${'😀'.repeat(45)} (Portable)`);
    expect(JSON.parse(await readFile(path.join(fallback.directory, 'board.json'), 'utf8')).board.name).toBe('.');
  });

  it('removes imported managed copies when the library save fails', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Save rollback')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(board.id, [source]);
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);

    const destinationRoot = path.join(root, 'destination');
    const destination = new LibraryStore(destinationRoot);
    const original = await destination.load();
    const libraryPath = path.join(destinationRoot, 'library.json');
    const originalSerialized = await readFile(libraryPath, 'utf8');
    await rm(libraryPath);
    await mkdir(libraryPath);
    await writeFile(path.join(libraryPath, 'keep'), 'block atomic replacement');

    await expect(destination.importBoard(exported.directory)).rejects.toThrow();
    expect(await readdir(path.join(destinationRoot, 'audio'))).toEqual([]);
    expect(await readFile(path.join(libraryPath, 'keep'), 'utf8')).toBe('block atomic replacement');
    expect(await readFile(`${libraryPath}.bak`, 'utf8')).toBe(originalSerialized);
    expect(original).toEqual({ version: 2, boards: [] });
  });

  it('cleans only its partial portable folder or managed copies when a transfer fails', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Two cues')).boards[0]!;
    const first = path.join(root, 'first.wav');
    const second = path.join(root, 'second.wav');
    await Promise.all([writeFile(first, 'first'), writeFile(second, 'second')]);
    const sounds = (await store.importSounds(board.id, [first, second])).boards[0]!.sounds;
    const exportParent = path.join(root, 'export-parent');
    await mkdir(exportParent);
    let exportCopies = 0;
    const exportFailureStore = new LibraryStore(root, { copyPortableAudio: async (sourcePath, destinationPath, expected, onOwned) => {
      exportCopies += 1;
      if (exportCopies === 2) {
        await writeFile(destinationPath, 'partial', { flag: 'wx' });
        onOwned();
        throw new Error('simulated second-copy failure');
      }
      await copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL);
      onOwned();
      return expected.size;
    } });
    await expect(exportFailureStore.exportBoard(board.id, exportParent)).rejects.toThrow(/simulated second-copy failure/);
    expect(await readdir(exportParent)).toEqual([]);

    const exported = await store.exportBoard(board.id, exportParent);
    const destinationRoot = path.join(root, 'destination');
    let importCopies = 0;
    const importFailureStore = new LibraryStore(destinationRoot, { copyPortableAudio: async (sourcePath, destinationPath, expected, onOwned) => {
      importCopies += 1;
      await mkdir(path.dirname(destinationPath), { recursive: true });
      if (importCopies === 2) {
        await writeFile(destinationPath, 'partial', { flag: 'wx' });
        onOwned();
        throw new Error('simulated second-copy failure');
      }
      await copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL);
      onOwned();
      return expected.size;
    } });
    await expect(importFailureStore.importBoard(exported.directory)).rejects.toThrow(/simulated second-copy failure/);
    expect(await importFailureStore.load()).toEqual({ version: 2, boards: [] });
    expect(await readdir(path.join(destinationRoot, 'audio'))).toEqual([]);
    expect(sounds).toHaveLength(2);
  });

  it('transfers boards with more sounds than the mutation batch size', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Large board')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    const original = (await store.importSounds(board.id, new Array(201).fill(source))).boards[0]!;
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    const manifest = JSON.parse(await readFile(path.join(exported.directory, 'board.json'), 'utf8')) as { board: { sounds: Array<{ fileName: string }> } };
    expect(manifest.board.sounds).toHaveLength(201);
    expect(manifest.board.sounds[200]?.fileName).toBe('sound-201.wav');

    const destination = new LibraryStore(path.join(root, 'destination'));
    const imported = await destination.importBoard(exported.directory);
    expect(imported.library.boards.find((item) => item.id === imported.boardId)?.sounds).toHaveLength(original.sounds.length);
  });

  it('rejects export parents inside managed audio or trash folders before creating a package', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Effects')).boards[0]!;
    const source = path.join(root, 'cue.wav');
    await writeFile(source, 'cue');
    await store.importSounds(board.id, [source]);
    const audioParent = path.join(root, 'audio', 'portable-output');
    const trashParent = path.join(root, 'trash');
    await Promise.all([mkdir(audioParent), mkdir(trashParent)]);

    await expect(store.exportBoard(board.id, audioParent)).rejects.toThrow(/outside Soundboard's managed audio and trash folders/);
    await expect(store.exportBoard(board.id, trashParent)).rejects.toThrow(/outside Soundboard's managed audio and trash folders/);
    await expect(store.exportBoard(board.id, path.join(root, 'audio'))).rejects.toThrow(/outside Soundboard's managed audio and trash folders/);
    expect(await readdir(audioParent)).toEqual([]);
    expect(await readdir(trashParent)).toEqual([]);
  });

  it('imports an empty board when a copy tool omits its empty audio directory', async () => {
    const { root, store } = await setup();
    const board = (await store.createBoard('Empty board')).boards[0]!;
    const exportParent = path.join(root, 'exports');
    await mkdir(exportParent);
    const exported = await store.exportBoard(board.id, exportParent);
    await rm(path.join(exported.directory, 'audio'), { recursive: true });

    const destination = new LibraryStore(path.join(root, 'destination'));
    const imported = await destination.importBoard(exported.directory);
    expect(imported.library.boards.find((item) => item.id === imported.boardId)?.sounds).toEqual([]);
  });
});
