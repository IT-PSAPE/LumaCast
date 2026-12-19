export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'] as const;
export const SOUND_MUTATION_BATCH_SIZE = 200;

export interface SoundShortcut {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface SoundPlaybackSettings {
  startTime: number;
  endTime: number | null;
  loop: boolean;
  shortcut: SoundShortcut | null;
}

export function defaultPlaybackSettings(): SoundPlaybackSettings {
  return { startTime: 0, endTime: null, loop: false, shortcut: null };
}

export interface Sound {
  id: string;
  name: string;
  fileName: string;
  playback?: SoundPlaybackSettings;
}

export interface SoundBoard {
  id: string;
  name: string;
  sounds: Sound[];
}

export interface SoundLibrary {
  version: 2;
  boards: SoundBoard[];
}

export interface PortableBoardImportResult {
  library: SoundLibrary;
  boardId: string;
  boardName: string;
}

/** Outcome of opening library.json: restored from the rolling backup, or unreadable with no backup. */
export type LibraryRecovery = 'none' | 'restored' | 'damaged';

/** A removal still in the trash (kept 30 days), restorable even after a restart. */
export interface RemovedItem {
  id: string;
  kind: 'sound' | 'board';
  name: string;
  /** Sounds: the board the sound was removed from. */
  boardName?: string;
  /** Boards: how many sounds went with it. */
  soundCount?: number;
  removedAt: number;
}

export interface SoundboardAPI {
  load(): Promise<SoundLibrary>;
  createBoard(name: string): Promise<SoundLibrary>;
  renameBoard(boardId: string, name: string): Promise<SoundLibrary>;
  removeBoard(boardId: string): Promise<SoundLibrary>;
  /** Removes up to SOUND_MUTATION_BATCH_SIZE boards with one library revision. */
  removeBoards(boardIds: readonly string[]): Promise<SoundLibrary>;
  importSounds(boardId: string): Promise<SoundLibrary>;
  /** Imports audio files dropped onto the window. Unsupported files are rejected as a whole. */
  importDroppedSounds(boardId: string, files: readonly File[]): Promise<SoundLibrary>;
  /** Imports one self-contained board folder; main validates and copies all referenced audio. */
  importBoard(): Promise<PortableBoardImportResult | null>;
  /** Exports one board and its managed audio into a new folder under a chosen parent. */
  exportBoard(boardId: string): Promise<{ boardName: string } | null>;
  removeSound(boardId: string, soundId: string): Promise<SoundLibrary>;
  /** Removes up to SOUND_MUTATION_BATCH_SIZE sounds with one library revision. */
  removeSounds(boardId: string, soundIds: readonly string[]): Promise<SoundLibrary>;
  updateSound(boardId: string, soundId: string, settings: SoundPlaybackSettings): Promise<SoundLibrary>;
  /** Restores the most recent sound or board removal. */
  undoRemoval(): Promise<SoundLibrary>;
  /** Restores up to SOUND_MUTATION_BATCH_SIZE recent removals with one library revision. */
  undoRemovals(count: number): Promise<SoundLibrary>;
  /** Removals still in the trash, newest first. */
  listRemoved(): Promise<RemovedItem[]>;
  /** Restores one entry of listRemoved(). */
  restoreRemoved(id: string): Promise<SoundLibrary>;
  recoveryState(): Promise<LibraryRecovery>;
  /** Only valid while the library is damaged; the damaged file is kept beside the new library. */
  startFresh(): Promise<SoundLibrary>;
}

export function soundUrl(soundId: string): string {
  return `lumasoundboard://audio/${encodeURIComponent(soundId)}`;
}
