import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AUDIO_EXTENSIONS,
  SOUND_MUTATION_BATCH_SIZE,
  defaultPlaybackSettings,
  type LibraryRecovery,
  type RemovedItem,
  type Sound,
  type SoundBoard,
  type SoundLibrary,
  type SoundPlaybackSettings,
} from '../shared/desktop-api';
import { parsePlayback, shortcutKey, validName } from './library-validation';
import { copyPortableAudio, exportPortableBoard, importPortableBoard, type CopyPortableAudio } from './portable-board';

export { AUDIO_EXTENSIONS, parsePlayback, validName };
export const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const TRASH_RETENTION_DAYS = 30;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLibrary(value: unknown): { library: SoundLibrary; migrated: boolean } {
  if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.boards)) {
    throw new Error('Sound library has an unsupported or invalid format.');
  }
  const sourceVersion = value.version;
  if (Object.keys(value).some((key) => key !== 'version' && key !== 'boards')) throw new Error('Sound library has an invalid shape.');
  const ids = new Set<string>();
  const boards: SoundBoard[] = value.boards.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !['id', 'name', 'sounds'].includes(key)) || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id) ||
        !validName(entry.name) || !Array.isArray(entry.sounds) || ids.has(entry.id)) {
      throw new Error('Sound library contains an invalid board.');
    }
    ids.add(entry.id);
    const shortcuts = new Set<string>();
    const sounds: Sound[] = entry.sounds.map((item) => {
      if (!isRecord(item) || Object.keys(item).some((key) => !['id', 'name', 'fileName', ...(sourceVersion === 2 ? ['playback'] : [])].includes(key)) || typeof item.id !== 'string' || !ID_PATTERN.test(item.id) ||
          !validName(item.name) || typeof item.fileName !== 'string' ||
          !new RegExp(`^${item.id}\\.(?:${AUDIO_EXTENSIONS.join('|')})$`, 'i').test(item.fileName) || ids.has(item.id)) {
        throw new Error('Sound library contains an invalid sound.');
      }
      ids.add(item.id);
      const playback = sourceVersion === 1 || item.playback === undefined ? defaultPlaybackSettings() : parsePlayback(item.playback);
      if (playback.shortcut) {
        const key = shortcutKey(playback.shortcut);
        if (shortcuts.has(key)) throw new Error('Sound library contains duplicate shortcuts in a board.');
        shortcuts.add(key);
      }
      return { id: item.id, name: item.name.trim(), fileName: item.fileName, playback };
    });
    return { id: entry.id, name: entry.name.trim(), sounds };
  });
  return { library: { version: 2, boards }, migrated: sourceVersion === 1 };
}

async function writeAtomically(filePath: string, content: string): Promise<void> {
  const temporaryPath = `${filePath}.tmp-${randomUUID()}`;
  await writeFile(temporaryPath, content, { encoding: 'utf8', flag: 'wx' });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function parseManifest(value: unknown, trashEntry: string): Removal {
  if (!isRecord(value) || value.version !== 1 || typeof value.removedAt !== 'number' || !Number.isFinite(value.removedAt)) throw new Error('Invalid removal record.');
  const removedAt = value.removedAt;
  if (!Number.isInteger(value.index) || (value.index as number) < 0) throw new Error('Invalid removal record.');
  const index = value.index as number;
  if (value.kind === 'board') {
    const [board] = parseLibrary({ version: 2, boards: [value.board] }).library.boards;
    return { kind: 'board', index, board: board!, trashEntry, removedAt };
  }
  if (value.kind === 'sound' && typeof value.boardId === 'string' && ID_PATTERN.test(value.boardId) && validName(value.boardName)) {
    const [board] = parseLibrary({ version: 2, boards: [{ id: value.boardId, name: value.boardName, sounds: [value.sound] }] }).library.boards;
    return { kind: 'sound', boardId: value.boardId, boardName: board!.name, index, sound: board!.sounds[0]!, trashEntry, removedAt };
  }
  throw new Error('Invalid removal record.');
}
const DAY_MS = 24 * 60 * 60 * 1000;

/** The library file could not be read and no usable backup exists. Recoverable through `startFresh()`. */
export class LibraryDamagedError extends Error {
  readonly code = 'LIBRARY_DAMAGED';
}

export interface LibraryStoreOptions {
  now?: () => number;
  /** Moves a managed file; defaults to rename. Injectable so tests can simulate a locked file. */
  moveFile?: (from: string, to: string) => Promise<unknown>;
  trashRetentionDays?: number;
  /** Copies a portable audio file. Injectable so tests can exercise partial-copy cleanup. */
  copyPortableAudio?: CopyPortableAudio;
}

type Removal =
  | { kind: 'sound'; boardId: string; boardName: string; index: number; sound: Sound; trashEntry: string; removedAt: number }
  | { kind: 'board'; index: number; board: SoundBoard; trashEntry: string; removedAt: number };

/** Written into each trash entry so a removal can be restored after a restart. */
const MANIFEST_NAME = 'removal.json';

export class LibraryStore {
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private initialized: Promise<SoundLibrary> | null = null;
  /** id -> managed file name, derived from one in-memory library object; rebuilt whenever that object is replaced. */
  private soundIndex: { source: SoundLibrary; files: ReadonlyMap<string, string> } | null = null;
  private recovery: LibraryRecovery = 'none';
  private maintenanceDone = false;
  /** Removals still in the trash, oldest first. Rebuilt from the trash manifests at launch. */
  private removals: Removal[] = [];
  private latestRemovalAt = 0;
  /** Exact text of library.json as last read or written here, so a save never re-reads the file to back it up. */
  private persisted: string | null = null;
  /** Text currently held by library.json.bak (null = unknown), so an unchanged backup is not rewritten. */
  private backedUp: string | null = null;
  private readonly now: () => number;
  private readonly moveFile: (from: string, to: string) => Promise<unknown>;
  private readonly copyPortableAudio: CopyPortableAudio;
  private readonly retentionMs: number;

  constructor(private readonly directory: string, options: LibraryStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.moveFile = options.moveFile ?? ((from, to) => rename(from, to));
    this.copyPortableAudio = options.copyPortableAudio ?? copyPortableAudio;
    this.retentionMs = (options.trashRetentionDays ?? TRASH_RETENTION_DAYS) * DAY_MS;
  }

  private get libraryPath(): string { return path.join(this.directory, 'library.json'); }
  private get backupPath(): string { return `${this.libraryPath}.bak`; }
  private get audioDirectory(): string { return path.join(this.directory, 'audio'); }
  private get trashDirectory(): string { return path.join(this.directory, 'trash'); }

  recoveryState(): LibraryRecovery { return this.recovery; }

  private stamp(): string { return new Date(this.now()).toISOString().replace(/[:.]/g, '-'); }

  private loadOnce(): Promise<SoundLibrary> {
    if (!this.initialized) {
      const pending = (async () => {
        await mkdir(this.audioDirectory, { recursive: true });
        if (this.recovery === 'damaged') this.recovery = 'none';
        let serialized: string;
        try {
          serialized = await readFile(this.libraryPath, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          const restored = await this.readBackup();
          if (restored) return this.finishRecovery(restored.library);
          const empty: SoundLibrary = { version: 2, boards: [] };
          await this.writeLibrary(empty);
          return this.afterLoad(empty);
        }
        let parsed: { library: SoundLibrary; migrated: boolean };
        try {
          parsed = parseLibrary(JSON.parse(serialized) as unknown);
        } catch (cause) {
          return this.recoverFromBackup(cause);
        }
        this.persisted = serialized;
        if (parsed.migrated) await this.save(parsed.library);
        return this.afterLoad(parsed.library);
      })();
      this.initialized = pending;
      void pending.catch(() => {
        if (this.initialized === pending) this.initialized = null;
      });
    }
    return this.initialized;
  }

  private async readBackup(): Promise<{ library: SoundLibrary } | null> {
    try {
      return parseLibrary(JSON.parse(await readFile(this.backupPath, 'utf8')) as unknown);
    } catch {
      return null;
    }
  }

  private async recoverFromBackup(cause: unknown): Promise<SoundLibrary> {
    const restored = await this.readBackup();
    if (!restored) {
      this.recovery = 'damaged';
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new LibraryDamagedError(`Your sound library file is damaged and no usable backup was found. ${reason}`);
    }
    await rename(this.libraryPath, `${this.libraryPath}.damaged-${this.stamp()}`);
    return this.finishRecovery(restored.library);
  }

  private async finishRecovery(library: SoundLibrary): Promise<SoundLibrary> {
    await this.writeLibrary(library);
    this.recovery = 'restored';
    return this.afterLoad(library);
  }

  /** Once per launch: purge expired trash and move audio the library no longer references into the trash. */
  private async afterLoad(library: SoundLibrary): Promise<SoundLibrary> {
    if (this.maintenanceDone) return library;
    this.maintenanceDone = true;
    try {
      await this.purgeTrash();
      await this.loadRemovals(library);
      const referenced = new Set([
        ...library.boards.flatMap((board) => board.sounds.map((sound) => sound.fileName)),
        ...this.removals.flatMap((removal) => this.removalSounds(removal).map((sound) => sound.fileName)),
      ]);
      const orphans = (await readdir(this.audioDirectory)).filter((name) => !referenced.has(name));
      if (orphans.length > 0) await this.moveToTrash(orphans);
    } catch (error) {
      console.warn('[soundboard] library maintenance failed', error);
    }
    return library;
  }

  private async purgeTrash(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.trashDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const cutoff = this.now() - this.retentionMs;
    await Promise.all(entries.map(async (entry) => {
      const removedAt = Number(/^(\d+)-/.exec(entry)?.[1]);
      if (Number.isFinite(removedAt) && removedAt < cutoff) await rm(path.join(this.trashDirectory, entry), { recursive: true, force: true });
    }));
  }

  /** Moves managed audio into a timestamped trash entry. Never throws: leftovers are collected on the next launch. */
  private async moveToTrash(fileNames: string[]): Promise<{ entry: string; removedAt: number }> {
    const removedAt = this.now();
    const entry = `${removedAt}-${randomUUID()}`;
    const entryPath = path.join(this.trashDirectory, entry);
    await mkdir(entryPath, { recursive: true });
    await Promise.all(fileNames.map((fileName) => this.moveFile(path.join(this.audioDirectory, fileName), path.join(entryPath, fileName)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') console.warn('[soundboard] could not move managed audio to the trash', error);
    })));
    return { entry, removedAt };
  }

  /** Moves audio into an already prepared removal entry; the intent exists before this step starts. */
  private async moveRemovalAudioToTrash(removal: Removal, fileNames: string[]): Promise<void> {
    const entryPath = path.join(this.trashDirectory, removal.trashEntry);
    await Promise.all(fileNames.map((fileName) => this.moveFile(path.join(this.audioDirectory, fileName), path.join(entryPath, fileName)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') console.warn('[soundboard] could not move managed audio to the trash', error);
    })));
  }

  private async commitRemoval(library: SoundLibrary, removal: Removal, fileNames: string[]): Promise<void> {
    await this.commitRemovals(library, [removal], [fileNames]);
  }

  /** Prepares every undo record, commits one library revision, then moves all managed files. */
  private async commitRemovals(library: SoundLibrary, removals: Removal[], fileNamesByRemoval: string[][]): Promise<void> {
    const prepared: Removal[] = [];
    try {
      for (const removal of removals) {
        await this.writeRemovalIntent(removal);
        prepared.push(removal);
      }
      await this.save(library);
    } catch (error) {
      // Before the library write, active sounds make these intents harmless on recovery.
      // Remove the prepared records when possible; launch reconciliation safely handles leftovers.
      await Promise.all(prepared.map((removal) => rm(path.join(this.trashDirectory, removal.trashEntry), { recursive: true, force: true }).catch(() => undefined)));
      throw error;
    }
    removals.forEach((removal) => this.rememberRemoval(removal));
    await Promise.all(removals.map((removal, index) => this.moveRemovalAudioToTrash(removal, fileNamesByRemoval[index] ?? [])));
  }

  /** Writes the durable removal intent before the library stops referencing its item. */
  private async writeRemovalIntent(removal: Removal): Promise<void> {
    const entryPath = path.join(this.trashDirectory, removal.trashEntry);
    await mkdir(this.trashDirectory, { recursive: true });
    await mkdir(entryPath, { recursive: false });
    const { trashEntry, removedAt, ...rest } = removal;
    try {
      await writeAtomically(path.join(entryPath, MANIFEST_NAME), JSON.stringify({ version: 1, removedAt, ...rest }));
    } catch (error) {
      await rm(entryPath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private rememberRemoval(removal: Removal): void {
    const identity = this.removalIdentity(removal);
    const same = this.removals.filter((item) => item.trashEntry === removal.trashEntry || this.removalIdentity(item) === identity);
    if (same.some((item) => item.trashEntry === removal.trashEntry || item.removedAt >= removal.removedAt)) return;
    if (same.length > 0) {
      const entries = new Set(same.map((item) => item.trashEntry));
      this.removals = this.removals.filter((item) => !entries.has(item.trashEntry));
    }
    this.removals.push(removal);
    this.removals.sort((a, b) => a.removedAt - b.removedAt);
  }

  private removalIdentity(removal: Removal): string {
    return removal.kind === 'board' ? `board:${removal.board.id}` : `sound:${removal.sound.id}`;
  }

  private removalClaims(removal: Removal): string[] {
    return removal.kind === 'board'
      ? [`board:${removal.board.id}`, ...removal.board.sounds.map((sound) => `sound:${sound.id}`)]
      : [`sound:${removal.sound.id}`];
  }

  private nextRemovalTimestamp(): number {
    this.latestRemovalAt = Math.max(this.now(), this.latestRemovalAt + 1);
    return this.latestRemovalAt;
  }

  private removalSounds(removal: Removal): Sound[] {
    return removal.kind === 'board' ? removal.board.sounds : [removal.sound];
  }

  private isRemovalActive(removal: Removal, library: SoundLibrary): boolean {
    return removal.kind === 'board'
      ? library.boards.some((board) => board.id === removal.board.id)
      : library.boards.some((board) => board.sounds.some((sound) => sound.id === removal.sound.id));
  }

  /**
   * A crash after restoring an item can leave its removal manifest behind. Reconcile any managed
   * audio in that stale entry back to the active library, without replacing an existing file.
   */
  private async reconcileActiveRemoval(removal: Removal, library: SoundLibrary): Promise<void> {
    const activeSounds = new Map(library.boards.flatMap((board) => board.sounds.map((sound) => [sound.id, sound] as const)));
    for (const sound of this.removalSounds(removal)) {
      const active = activeSounds.get(sound.id);
      if (!active) continue;
      const source = path.join(this.trashDirectory, removal.trashEntry, sound.fileName);
      const target = path.join(this.audioDirectory, active.fileName);
      try {
        await this.restoreManagedAudioFile(source, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'EEXIST') {
          console.warn('[soundboard] could not reconcile restored audio', error);
        }
      }
    }
  }

  /** Rebuilds the restorable removals from the trash manifests. Unreadable or invalid entries are ignored. */
  private async loadRemovals(library: SoundLibrary): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.trashDirectory);
    } catch {
      return;
    }
    const found: Removal[] = [];
    for (const entry of entries) {
      if (this.removals.some((removal) => removal.trashEntry === entry)) continue;
      try {
        const removal = parseManifest(JSON.parse(await readFile(path.join(this.trashDirectory, entry, MANIFEST_NAME), 'utf8')) as unknown, entry);
        this.latestRemovalAt = Math.max(this.latestRemovalAt, removal.removedAt);
        const missing = (removal.kind === 'board' ? removal.board.sounds : [removal.sound]).some((sound) => !sound.fileName);
        if (!missing) {
          if (this.isRemovalActive(removal, library)) await this.reconcileActiveRemoval(removal, library);
          else found.push(removal);
        }
      } catch {
        // No manifest (orphan collection) or not a valid one: not restorable from the UI.
      }
    }
    const candidates = [...this.removals, ...found].sort((a, b) => b.removedAt - a.removedAt);
    const claimed = new Set<string>();
    const selected: Removal[] = [];
    for (const removal of candidates) {
      const claims = this.removalClaims(removal);
      if (claims.some((claim) => claimed.has(claim))) continue;
      selected.push(removal);
      claims.forEach((claim) => claimed.add(claim));
    }
    this.removals = selected.sort((a, b) => a.removedAt - b.removedAt);
  }

  /** Checks the managed destination before renaming within the serialized library store. */
  private async restoreManagedAudioFile(source: string, target: string): Promise<void> {
    let sourceInfo;
    try {
      sourceInfo = await lstat(source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.assertRestoredAudio(target);
      return;
    }
    if (!sourceInfo.isFile()) throw new Error('The audio in trash must be a regular file.');

    const existingTarget = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existingTarget) throw new Error('Audio already exists at the restore location.');

    try {
      await this.moveFile(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.assertRestoredAudio(target);
    }
  }

  private async assertRestoredAudio(target: string): Promise<void> {
    let targetInfo;
    try {
      targetInfo = await lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('The audio for this item is no longer available, so it cannot be restored.', { cause: error });
      }
      throw error;
    }
    if (!targetInfo.isFile()) {
      throw new Error('The audio at the restore location must be a regular file.');
    }
  }

  private async restoreFromTrash(entry: string, fileNames: string[]): Promise<void> {
    for (const fileName of fileNames) {
      const target = path.join(this.audioDirectory, fileName);
      await this.restoreManagedAudioFile(path.join(this.trashDirectory, entry, fileName), target);
    }
  }

  async hasBoard(boardId: string): Promise<boolean> {
    return (await this.loadOnce()).boards.some((board) => board.id === boardId);
  }

  async load(): Promise<SoundLibrary> {
    return structuredClone(await this.loadOnce());
  }

  /**
   * Managed file name for a sound id, for the media protocol (hot path: every range request).
   * Reads the in-memory library without cloning it. Every mutation, undo and start-fresh
   * replaces that object, and a failed mutation drops it, so the index is rebuilt on the next lookup.
   */
  async soundFileName(soundId: string): Promise<string | undefined> {
    const library = await this.loadOnce();
    if (this.soundIndex?.source !== library) {
      const files = new Map<string, string>();
      for (const board of library.boards) for (const sound of board.sounds) files.set(sound.id, sound.fileName);
      this.soundIndex = { source: library, files };
    }
    return this.soundIndex.files.get(soundId);
  }

  private mutate<T>(operation: (library: SoundLibrary) => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(async () => {
      const library = structuredClone(await this.loadOnce());
      try {
        const value = await operation(library);
        this.initialized = Promise.resolve(library);
        return value;
      } catch (error) {
        this.initialized = null;
        throw error;
      }
    });
    this.mutationQueue = result.catch(() => undefined);
    return result;
  }

  /** Writes library.json and remembers its text; never writes the backup. */
  private async writeLibrary(library: SoundLibrary): Promise<void> {
    const next = JSON.stringify(library, null, 2);
    await writeAtomically(this.libraryPath, next);
    this.persisted = next;
  }

  /**
   * Saves the library. The previous library (known valid: this store read or wrote it) becomes the
   * backup, written only when it differs from the backup already on disk. An unchanged library writes nothing.
   */
  private async save(library: SoundLibrary): Promise<void> {
    const next = JSON.stringify(library, null, 2);
    if (next === this.persisted) return;
    if (this.persisted !== null && this.persisted !== this.backedUp) {
      try {
        await writeAtomically(this.backupPath, this.persisted);
        this.backedUp = this.persisted;
      } catch (error) {
        console.warn('[soundboard] could not write the library backup', error);
      }
    }
    await writeAtomically(this.libraryPath, next);
    this.persisted = next;
  }

  /** Removals still in the trash, newest first, for the "Recently removed" list. */
  async listRemoved(): Promise<RemovedItem[]> {
    await this.loadOnce();
    await this.mutationQueue;
    return [...this.removals].reverse().map((removal) => removal.kind === 'board'
      ? { id: removal.trashEntry, kind: 'board', name: removal.board.name, soundCount: removal.board.sounds.length, removedAt: removal.removedAt }
      : { id: removal.trashEntry, kind: 'sound', name: removal.sound.name, boardName: removal.boardName, removedAt: removal.removedAt });
  }

  /** Applies one removal record to a working library snapshot. */
  private async restoreRemovalIntoLibrary(library: SoundLibrary, removal: Removal): Promise<void> {
    if (removal.kind === 'board') {
      if (library.boards.some((board) => board.id === removal.board.id)) throw new Error('Board already exists.');
      const soundIds = new Set(library.boards.flatMap((board) => board.sounds.map((sound) => sound.id)));
      if (removal.board.sounds.some((sound) => soundIds.has(sound.id))) throw new Error('A sound from this board already exists.');
      await this.restoreFromTrash(removal.trashEntry, removal.board.sounds.map((sound) => sound.fileName));
      library.boards.splice(Math.min(removal.index, library.boards.length), 0, removal.board);
      return;
    }

    const board = library.boards.find((item) => item.id === removal.boardId);
    if (!board) throw new Error('The board this sound belonged to no longer exists.');
    if (library.boards.some((item) => item.sounds.some((sound) => sound.id === removal.sound.id))) throw new Error('Sound already exists.');
    await this.restoreFromTrash(removal.trashEntry, [removal.sound.fileName]);
    const restored = structuredClone(removal.sound);
    const taken = new Set(board.sounds.flatMap((item) => item.playback?.shortcut ? [shortcutKey(item.playback.shortcut)] : []));
    // A shortcut reassigned while the sound was gone must not make the library invalid.
    if (restored.playback?.shortcut && taken.has(shortcutKey(restored.playback.shortcut))) restored.playback = { ...restored.playback, shortcut: null };
    board.sounds.splice(Math.min(removal.index, board.sounds.length), 0, restored);
  }

  /** Restores the most recent removal (last in, first out), or the one with this id. */
  undoRemoval(entry?: string): Promise<SoundLibrary> {
    return this.mutate(async (library) => {
      const position = entry === undefined ? this.removals.length - 1 : this.removals.findIndex((item) => item.trashEntry === entry);
      const removal = position < 0 ? undefined : this.removals.splice(position, 1)[0];
      if (!removal) throw new Error('There is nothing to restore.');
      try {
        await this.restoreRemovalIntoLibrary(library, removal);
        await this.save(library);
      } catch (error) {
        this.removals.splice(position, 0, removal);
        throw error;
      }
      // Keep these manifests until the 30-day expiry. The rolling backup can still describe the
      // removed generation, so recovery may need its manifest even after this restore succeeded.
      this.removals = this.removals.filter((item) => !this.isRemovalActive(item, library));
      return structuredClone(library);
    });
  }

  /** Restores the newest removals in reverse order with one library revision. */
  undoRemovals(count: number): Promise<SoundLibrary> {
    if (!Number.isInteger(count) || count < 1 || count > SOUND_MUTATION_BATCH_SIZE) {
      return Promise.reject(new Error(`Restore between 1 and ${SOUND_MUTATION_BATCH_SIZE} removals at a time.`));
    }
    return this.mutate(async (library) => {
      const targets = this.removals.slice(-Math.min(count, this.removals.length)).reverse();
      if (targets.length === 0) throw new Error('There is nothing to restore.');
      for (const removal of targets) await this.restoreRemovalIntoLibrary(library, removal);
      await this.save(library);
      const restored = new Set(targets);
      // Keep manifests for unexpired backup generations until the usual expiry cleanup.
      this.removals = this.removals.filter((item) => !restored.has(item) && !this.isRemovalActive(item, library));
      return structuredClone(library);
    });
  }

  /**
   * After an unrecoverable load failure: sets the damaged file aside (never deleted) and starts an empty library.
   * Audio from the old library stays in audio/ for this session and is trashed, then purged, on later launches.
   */
  startFresh(): Promise<SoundLibrary> {
    const result = this.mutationQueue.then(async () => {
      if (this.recovery !== 'damaged') throw new Error('The sound library is not damaged.');
      const suffix = `.damaged-${this.stamp()}`;
      for (const file of [this.libraryPath, this.backupPath]) {
        await rename(file, `${file}${suffix}`).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      }
      const empty: SoundLibrary = { version: 2, boards: [] };
      await this.writeLibrary(empty);
      this.backedUp = null;
      this.maintenanceDone = true;
      this.recovery = 'none';
      this.initialized = Promise.resolve(empty);
      return structuredClone(empty);
    });
    this.mutationQueue = result.catch(() => undefined);
    return result;
  }

  createBoard(name: string): Promise<SoundLibrary> {
    if (!validName(name)) return Promise.reject(new Error('Board name must contain 1 to 100 characters.'));
    return this.mutate(async (library) => {
      library.boards.push({ id: randomUUID(), name: name.trim(), sounds: [] });
      await this.save(library);
      return structuredClone(library);
    });
  }

  renameBoard(boardId: string, name: string): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId) || !validName(name)) return Promise.reject(new Error('Board ID or name is invalid.'));
    return this.mutate(async (library) => {
      const board = library.boards.find((item) => item.id === boardId);
      if (!board) throw new Error('Board was not found.');
      board.name = name.trim();
      await this.save(library);
      return structuredClone(library);
    });
  }

  removeBoard(boardId: string): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId)) return Promise.reject(new Error('Board ID is invalid.'));
    return this.mutate(async (library) => {
      const index = library.boards.findIndex((item) => item.id === boardId);
      if (index < 0) throw new Error('Board was not found.');
      const [removed] = library.boards.splice(index, 1);
      const removedAt = this.nextRemovalTimestamp();
      const removal: Removal = { kind: 'board', index, board: removed, trashEntry: `${removedAt}-${randomUUID()}`, removedAt };
      await this.commitRemoval(library, removal, removed.sounds.map((sound) => sound.fileName));
      return structuredClone(library);
    });
  }

  removeBoards(boardIds: readonly string[]): Promise<SoundLibrary> {
    if (!Array.isArray(boardIds) || boardIds.length < 1 || boardIds.length > SOUND_MUTATION_BATCH_SIZE) {
      return Promise.reject(new Error(`Remove between 1 and ${SOUND_MUTATION_BATCH_SIZE} boards at a time.`));
    }
    const ids = [...boardIds];
    if (ids.some((id) => !ID_PATTERN.test(id))) return Promise.reject(new Error('Board ID is invalid.'));
    if (new Set(ids).size !== ids.length) return Promise.reject(new Error('Board IDs must be unique.'));
    return this.mutate(async (library) => {
      if (ids.some((id) => !library.boards.some((board) => board.id === id))) throw new Error('Board was not found.');
      const removals: Removal[] = [];
      const fileNamesByRemoval: string[][] = [];
      for (const id of ids) {
        const index = library.boards.findIndex((board) => board.id === id);
        const [board] = library.boards.splice(index, 1);
        if (!board) throw new Error('Board was not found.');
        const removedAt = this.nextRemovalTimestamp();
        removals.push({ kind: 'board', index, board, trashEntry: `${removedAt}-${randomUUID()}`, removedAt });
        fileNamesByRemoval.push(board.sounds.map((sound) => sound.fileName));
      }
      await this.commitRemovals(library, removals, fileNamesByRemoval);
      return structuredClone(library);
    });
  }

  importSounds(boardId: string, sourcePaths: string[]): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId)) return Promise.reject(new Error('Board ID is invalid.'));
    return this.mutate(async (library) => {
      const board = library.boards.find((item) => item.id === boardId);
      if (!board) throw new Error('Board was not found.');
      const additions: Sound[] = [];
      const copiedPaths: string[] = [];
      try {
        for (const sourcePath of sourcePaths) {
          const extension = path.extname(sourcePath).slice(1).toLowerCase();
          if (!(AUDIO_EXTENSIONS as readonly string[]).includes(extension)) throw new Error(`Unsupported audio file: ${path.basename(sourcePath)}`);
          const sourceStats = await lstat(sourcePath);
          if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) throw new Error(`Not a regular audio file: ${path.basename(sourcePath)}`);
          const id = randomUUID();
          const fileName = `${id}.${extension}`;
          const destination = path.join(this.audioDirectory, fileName);
          await copyFile(sourcePath, destination);
          copiedPaths.push(destination);
          const importedName = path.basename(sourcePath, path.extname(sourcePath)).trim();
          additions.push({ id, name: importedName.slice(0, 100).trim() || 'Untitled sound', fileName, playback: defaultPlaybackSettings() });
        }
        board.sounds.push(...additions);
        await this.save(library);
        return structuredClone(library);
      } catch (error) {
        await Promise.all(copiedPaths.map((filePath) => unlink(filePath).catch(() => undefined)));
        throw error;
      }
    });
  }

  /** Copies one board and its managed audio into a new, movable folder. */
  exportBoard(boardId: string, parentDirectory: string): Promise<{ directory: string; boardName: string }> {
    if (!ID_PATTERN.test(boardId)) return Promise.reject(new Error('Board ID is invalid.'));
    if (!path.isAbsolute(parentDirectory)) return Promise.reject(new Error('Choose a folder on disk.'));
    return this.mutate(async (library) => {
      const board = library.boards.find((item) => item.id === boardId);
      if (!board) throw new Error('Board was not found.');
      return exportPortableBoard(board, this.audioDirectory, parentDirectory, {
        forbiddenDirectories: [this.audioDirectory, this.trashDirectory],
        copyAudio: this.copyPortableAudio,
      });
    });
  }

  /** Imports one validated portable board, assigning fresh library identities to its board and sounds. */
  importBoard(directory: string): Promise<{ library: SoundLibrary; boardId: string; boardName: string }> {
    if (!path.isAbsolute(directory)) return Promise.reject(new Error('Choose a folder on disk.'));
    return this.mutate(async (library) => {
      const usedIds = new Set(library.boards.flatMap((board) => [board.id, ...board.sounds.map((sound) => sound.id)]));
      const createId = () => {
        let id = randomUUID();
        while (usedIds.has(id)) id = randomUUID();
        usedIds.add(id);
        return id;
      };
      const board = await importPortableBoard(directory, this.audioDirectory, createId, this.copyPortableAudio);
      library.boards.push(board);
      try {
        await this.save(library);
      } catch (error) {
        await Promise.all(board.sounds.map((sound) => unlink(path.join(this.audioDirectory, sound.fileName)).catch(() => undefined)));
        throw error;
      }
      return { library: structuredClone(library), boardId: board.id, boardName: board.name };
    });
  }

  removeSound(boardId: string, soundId: string): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId) || !ID_PATTERN.test(soundId)) return Promise.reject(new Error('Board or sound ID is invalid.'));
    return this.removeSounds(boardId, [soundId]);
  }

  removeSounds(boardId: string, soundIds: readonly string[]): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId)) return Promise.reject(new Error('Board ID is invalid.'));
    if (!Array.isArray(soundIds) || soundIds.length < 1 || soundIds.length > SOUND_MUTATION_BATCH_SIZE) {
      return Promise.reject(new Error(`Remove between 1 and ${SOUND_MUTATION_BATCH_SIZE} sounds at a time.`));
    }
    const ids = [...soundIds];
    if (ids.some((id) => !ID_PATTERN.test(id))) return Promise.reject(new Error('Sound ID is invalid.'));
    if (new Set(ids).size !== ids.length) return Promise.reject(new Error('Sound IDs must be unique.'));
    return this.mutate(async (library) => {
      const board = library.boards.find((item) => item.id === boardId);
      if (!board) throw new Error('Board was not found.');
      if (ids.some((id) => !board.sounds.some((sound) => sound.id === id))) throw new Error('Sound was not found.');
      const removals: Removal[] = [];
      const fileNamesByRemoval: string[][] = [];
      for (const soundId of ids) {
        const index = board.sounds.findIndex((item) => item.id === soundId);
        const [removed] = board.sounds.splice(index, 1);
        if (!removed) throw new Error('Sound was not found.');
        const removedAt = this.nextRemovalTimestamp();
        removals.push({ kind: 'sound', boardId, boardName: board.name, index, sound: removed, trashEntry: `${removedAt}-${randomUUID()}`, removedAt });
        fileNamesByRemoval.push([removed.fileName]);
      }
      await this.commitRemovals(library, removals, fileNamesByRemoval);
      return structuredClone(library);
    });
  }

  updateSound(boardId: string, soundId: string, settings: SoundPlaybackSettings): Promise<SoundLibrary> {
    if (!ID_PATTERN.test(boardId) || !ID_PATTERN.test(soundId)) return Promise.reject(new Error('Board or sound ID is invalid.'));
    let playback: SoundPlaybackSettings;
    try {
      playback = parsePlayback(settings);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.mutate(async (library) => {
      const board = library.boards.find((item) => item.id === boardId);
      if (!board) throw new Error('Board was not found.');
      const sound = board.sounds.find((item) => item.id === soundId);
      if (!sound) throw new Error('Sound was not found.');
      if (playback.shortcut) {
        const key = shortcutKey(playback.shortcut);
        if (board.sounds.some((item) => item.id !== soundId && item.playback?.shortcut && shortcutKey(item.playback.shortcut) === key)) {
          throw new Error('Shortcut is already assigned on this board.');
        }
      }
      sound.playback = playback;
      await this.save(library);
      return structuredClone(library);
    });
  }
}
