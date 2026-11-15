import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import path from 'node:path';
import { SOUND_MUTATION_BATCH_SIZE } from '../shared/desktop-api';
import { LibraryStore, AUDIO_EXTENSIONS, ID_PATTERN, parsePlayback, validName } from './library-store';
import { IPC_CHANNELS } from './ipc-channels';

export interface IpcDialogs {
  chooseAudioFiles(): Promise<string[] | null>;
  choosePortableBoardImportDirectory(): Promise<string | null>;
  choosePortableBoardExportParent(): Promise<string | null>;
  revealPortableBoardDirectory(directory: string): void;
}

const MAX_DROPPED_FILES = 200;

// Renderer arguments are untrusted: each handler parses its own before the store sees them.
function idArg(value: unknown, what: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new Error(`${what} ID is invalid.`);
  return value;
}

function boardIdsArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > SOUND_MUTATION_BATCH_SIZE) {
    throw new Error(`Remove between 1 and ${SOUND_MUTATION_BATCH_SIZE} boards at a time.`);
  }
  const ids = value.map((item) => idArg(item, 'Board'));
  if (new Set(ids).size !== ids.length) throw new Error('Board IDs must be unique.');
  return ids;
}

function soundIdsArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > SOUND_MUTATION_BATCH_SIZE) {
    throw new Error(`Remove between 1 and ${SOUND_MUTATION_BATCH_SIZE} sounds at a time.`);
  }
  const ids = value.map((item) => idArg(item, 'Sound'));
  if (new Set(ids).size !== ids.length) throw new Error('Sound IDs must be unique.');
  return ids;
}

function countArg(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > SOUND_MUTATION_BATCH_SIZE) {
    throw new Error(`Restore between 1 and ${SOUND_MUTATION_BATCH_SIZE} removals at a time.`);
  }
  return value;
}

function nameArg(value: unknown): string {
  if (!validName(value)) throw new Error('Board name must contain 1 to 100 characters.');
  return value;
}

function pathsArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DROPPED_FILES) throw new Error(`Drop between 1 and ${MAX_DROPPED_FILES} audio files.`);
  return value.map((item) => {
    if (typeof item !== 'string' || !path.isAbsolute(item)) throw new Error('A dropped item is not a file on disk.');
    return item;
  });
}

export function isTrustedInvocation(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, contents: WebContents, isTrustedUrl: (url: string) => boolean): boolean {
  return event.sender === contents && event.senderFrame !== null && event.senderFrame === contents.mainFrame && isTrustedUrl(event.senderFrame.url);
}

export function registerSoundboardIpc(store: LibraryStore, dialogs: IpcDialogs, getContents: () => WebContents | null, isTrustedUrl: (url: string) => boolean): () => void {
  // Handlers are async so a refused invocation is always a rejected promise, never a synchronous throw,
  // and the check runs before any store or dialog access.
  const assertTrusted = (event: IpcMainInvokeEvent): void => {
    const contents = getContents();
    if (!contents || !isTrustedInvocation(event, contents, isTrustedUrl)) throw new Error('Untrusted renderer invocation.');
  };
  const handlers: Array<[string, (_event: IpcMainInvokeEvent, ...args: unknown[]) => unknown]> = [
    [IPC_CHANNELS.load, async (event) => {
      assertTrusted(event);
      return store.load();
    }],
    [IPC_CHANNELS.createBoard, async (event, name) => {
      assertTrusted(event);
      return store.createBoard(nameArg(name));
    }],
    [IPC_CHANNELS.renameBoard, async (event, boardId, name) => {
      assertTrusted(event);
      return store.renameBoard(idArg(boardId, 'Board'), nameArg(name));
    }],
    [IPC_CHANNELS.removeBoard, async (event, boardId) => {
      assertTrusted(event);
      return store.removeBoard(idArg(boardId, 'Board'));
    }],
    [IPC_CHANNELS.removeBoards, async (event, boardIds) => {
      assertTrusted(event);
      return store.removeBoards(boardIdsArg(boardIds));
    }],
    [IPC_CHANNELS.importSounds, async (event, boardId) => {
      assertTrusted(event);
      const board = idArg(boardId, 'Board');
      if (!await store.hasBoard(board)) throw new Error('Board was not found.');
      const paths = await dialogs.chooseAudioFiles();
      return paths === null || paths.length === 0 ? store.load() : store.importSounds(board, paths);
    }],
    [IPC_CHANNELS.importDroppedSounds, async (event, boardId, paths) => {
      assertTrusted(event);
      return store.importSounds(idArg(boardId, 'Board'), pathsArg(paths));
    }],
    [IPC_CHANNELS.importBoard, async (event) => {
      assertTrusted(event);
      const directory = await dialogs.choosePortableBoardImportDirectory();
      return directory === null ? null : store.importBoard(directory);
    }],
    [IPC_CHANNELS.exportBoard, async (event, boardId) => {
      assertTrusted(event);
      const board = idArg(boardId, 'Board');
      if (!await store.hasBoard(board)) throw new Error('Board was not found.');
      const parent = await dialogs.choosePortableBoardExportParent();
      if (parent === null) return null;
      const result = await store.exportBoard(board, parent);
      dialogs.revealPortableBoardDirectory(result.directory);
      return { boardName: result.boardName };
    }],
    [IPC_CHANNELS.listRemoved, async (event) => {
      assertTrusted(event);
      return store.listRemoved();
    }],
    [IPC_CHANNELS.restoreRemoved, async (event, id) => {
      assertTrusted(event);
      if (typeof id !== 'string' || !/^\d+-[0-9a-f-]{36}$/i.test(id)) throw new Error('Removed item ID is invalid.');
      return store.undoRemoval(id);
    }],
    [IPC_CHANNELS.removeSound, async (event, boardId, soundId) => {
      assertTrusted(event);
      return store.removeSound(idArg(boardId, 'Board'), idArg(soundId, 'Sound'));
    }],
    [IPC_CHANNELS.removeSounds, async (event, boardId, soundIds) => {
      assertTrusted(event);
      return store.removeSounds(idArg(boardId, 'Board'), soundIdsArg(soundIds));
    }],
    [IPC_CHANNELS.updateSound, async (event, boardId, soundId, settings) => {
      assertTrusted(event);
      return store.updateSound(idArg(boardId, 'Board'), idArg(soundId, 'Sound'), parsePlayback(settings));
    }],
    [IPC_CHANNELS.undoRemoval, async (event) => {
      assertTrusted(event);
      return store.undoRemoval();
    }],
    [IPC_CHANNELS.undoRemovals, async (event, count) => {
      assertTrusted(event);
      return store.undoRemovals(countArg(count));
    }],
    [IPC_CHANNELS.recoveryState, async (event) => {
      assertTrusted(event);
      return store.recoveryState();
    }],
    [IPC_CHANNELS.startFresh, async (event) => {
      assertTrusted(event);
      return store.startFresh();
    }],
  ];
  for (const [channel, handler] of handlers) ipcMain.handle(channel, handler);
  return () => { for (const [channel] of handlers) ipcMain.removeHandler(channel); };
}

export function audioDialogExtensions(): string[] { return [...AUDIO_EXTENSIONS]; }
