import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron';
import type { SoundLibrary } from '../../../../apps/soundboard/shared/desktop-api';
import { SOUND_MUTATION_BATCH_SIZE } from '../../../../apps/soundboard/shared/desktop-api';
import { isTrustedInvocation, registerSoundboardIpc } from '../../../../apps/soundboard/main/ipc';
import { IPC_CHANNELS } from '../../../../apps/soundboard/main/ipc-channels';

const electronMock = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: electronMock }));

const BOARD_ID = '26a00123-1234-4234-8234-123456789013';
const SOUND_ID = '26a00123-1234-4234-8234-123456789012';
const library: SoundLibrary = { version: 2, boards: [{ id: BOARD_ID, name: 'Board', sounds: [] }] };

function makeHarness(boards: SoundLibrary = library) {
  const frame = { url: 'file:///app/renderer/index.html' } as WebFrameMain;
  const contents = { mainFrame: frame } as WebContents;
  const store = {
    load: vi.fn().mockResolvedValue(boards),
    hasBoard: vi.fn(async (id: string) => boards.boards.some((board) => board.id === id)),
    listRemoved: vi.fn().mockResolvedValue([]),
    createBoard: vi.fn().mockResolvedValue(boards),
    renameBoard: vi.fn().mockResolvedValue(boards),
    removeBoard: vi.fn().mockResolvedValue(boards),
    removeBoards: vi.fn().mockResolvedValue(boards),
    importSounds: vi.fn().mockResolvedValue(boards),
    importBoard: vi.fn().mockResolvedValue(null),
    exportBoard: vi.fn().mockResolvedValue({ directory: '/portable/Board', boardName: 'Board' }),
    removeSound: vi.fn().mockResolvedValue(boards),
    removeSounds: vi.fn().mockResolvedValue(boards),
    updateSound: vi.fn().mockResolvedValue(boards),
    undoRemoval: vi.fn().mockResolvedValue(boards),
    undoRemovals: vi.fn().mockResolvedValue(boards),
    recoveryState: vi.fn().mockReturnValue('none'),
    startFresh: vi.fn().mockResolvedValue(boards),
  };
  const dialogs = {
    chooseAudioFiles: vi.fn().mockResolvedValue(null),
    choosePortableBoardImportDirectory: vi.fn().mockResolvedValue(null),
    choosePortableBoardExportParent: vi.fn().mockResolvedValue(null),
    revealPortableBoardDirectory: vi.fn(),
  };
  electronMock.handle.mockClear();
  electronMock.removeHandler.mockClear();
  registerSoundboardIpc(store as never, dialogs, () => contents, (url) => url === frame.url);
  const handlers = new Map(electronMock.handle.mock.calls.map(([channel, handler]) => [channel, handler]));
  const event = { sender: contents, senderFrame: frame } as IpcMainInvokeEvent;
  const untrustedEvent = { sender: contents, senderFrame: { url: 'https://attacker.invalid' } as WebFrameMain } as IpcMainInvokeEvent;
  return { store, dialogs, handlers, event, untrustedEvent };
}

describe('soundboard IPC trust boundary', () => {
  it('requires the owning webContents and its trusted main frame', () => {
    const frame = { url: 'file:///app/renderer/index.html' } as WebFrameMain;
    const otherFrame = { url: 'file:///app/renderer/index.html' } as WebFrameMain;
    const contents = { mainFrame: frame } as WebContents;
    const event = { sender: contents, senderFrame: frame } as IpcMainInvokeEvent;
    const trusted = (url: string) => url === frame.url;

    expect(isTrustedInvocation(event, contents, trusted)).toBe(true);
    expect(isTrustedInvocation({ ...event, senderFrame: otherFrame }, contents, trusted)).toBe(false);
    expect(isTrustedInvocation({ ...event, senderFrame: { url: 'https://attacker.invalid' } as WebFrameMain }, contents, trusted)).toBe(false);
    expect(isTrustedInvocation({ ...event, sender: {} as WebContents }, contents, trusted)).toBe(false);
  });

  it('rejects every untrusted invocation before calling storage or dialogs', async () => {
    const { store, dialogs, handlers, untrustedEvent } = makeHarness();
    for (const handler of handlers.values()) {
      await expect(handler(untrustedEvent)).rejects.toThrow(/Untrusted renderer/);
    }
    expect(store.load).not.toHaveBeenCalled();
    expect(store.createBoard).not.toHaveBeenCalled();
    expect(store.renameBoard).not.toHaveBeenCalled();
    expect(store.removeBoard).not.toHaveBeenCalled();
    expect(store.removeBoards).not.toHaveBeenCalled();
    expect(store.importSounds).not.toHaveBeenCalled();
    expect(store.importBoard).not.toHaveBeenCalled();
    expect(store.exportBoard).not.toHaveBeenCalled();
    expect(store.removeSound).not.toHaveBeenCalled();
    expect(store.removeSounds).not.toHaveBeenCalled();
    expect(store.updateSound).not.toHaveBeenCalled();
    expect(store.undoRemoval).not.toHaveBeenCalled();
    expect(store.recoveryState).not.toHaveBeenCalled();
    expect(store.startFresh).not.toHaveBeenCalled();
    expect(dialogs.chooseAudioFiles).not.toHaveBeenCalled();
    expect(dialogs.choosePortableBoardImportDirectory).not.toHaveBeenCalled();
    expect(dialogs.choosePortableBoardExportParent).not.toHaveBeenCalled();
  });

  it('delegates trusted load, create, rename, and remove calls', async () => {
    const { store, handlers, event } = makeHarness();
    await handlers.get(IPC_CHANNELS.load)!(event);
    await handlers.get(IPC_CHANNELS.createBoard)!(event, 'New board');
    await handlers.get(IPC_CHANNELS.renameBoard)!(event, BOARD_ID, 'Renamed');
    await handlers.get(IPC_CHANNELS.removeBoard)!(event, BOARD_ID);
    await handlers.get(IPC_CHANNELS.removeBoards)!(event, [BOARD_ID]);
    await handlers.get(IPC_CHANNELS.removeSound)!(event, BOARD_ID, SOUND_ID);
    await handlers.get(IPC_CHANNELS.removeSounds)!(event, BOARD_ID, [SOUND_ID]);
    const playback = { startTime: 1, endTime: 3, loop: true, shortcut: null };
    await handlers.get(IPC_CHANNELS.updateSound)!(event, BOARD_ID, SOUND_ID, playback);
    await handlers.get(IPC_CHANNELS.undoRemoval)!(event);
    await handlers.get(IPC_CHANNELS.undoRemovals)!(event, 1);
    await expect(handlers.get(IPC_CHANNELS.recoveryState)!(event)).resolves.toBe('none');
    await handlers.get(IPC_CHANNELS.startFresh)!(event);
    expect(store.undoRemoval).toHaveBeenCalledOnce();
    expect(store.startFresh).toHaveBeenCalledOnce();
    expect(store.load).toHaveBeenCalledOnce();
    expect(store.createBoard).toHaveBeenCalledWith('New board');
    expect(store.renameBoard).toHaveBeenCalledWith(BOARD_ID, 'Renamed');
    expect(store.removeBoard).toHaveBeenCalledWith(BOARD_ID);
    expect(store.removeBoards).toHaveBeenCalledWith([BOARD_ID]);
    expect(store.removeSound).toHaveBeenCalledWith(BOARD_ID, SOUND_ID);
    expect(store.removeSounds).toHaveBeenCalledWith(BOARD_ID, [SOUND_ID]);
    expect(store.undoRemovals).toHaveBeenCalledWith(1);
    expect(store.updateSound).toHaveBeenCalledWith(BOARD_ID, SOUND_ID, playback);
  });

  it('returns the unchanged library when audio import is cancelled', async () => {
    const { store, dialogs, handlers, event } = makeHarness();
    dialogs.chooseAudioFiles.mockResolvedValueOnce(null);
    await expect(handlers.get(IPC_CHANNELS.importSounds)!(event, BOARD_ID)).resolves.toBe(library);
    expect(store.load).toHaveBeenCalledOnce();
    expect(dialogs.chooseAudioFiles).toHaveBeenCalledOnce();
    expect(store.importSounds).not.toHaveBeenCalled();
  });

  it('does not open the chooser for a missing board and delegates selected paths', async () => {
    const emptyLibrary: SoundLibrary = { version: 2, boards: [] };
    const missing = makeHarness(emptyLibrary);
    await expect(missing.handlers.get(IPC_CHANNELS.importSounds)!(missing.event, BOARD_ID)).rejects.toThrow(/Board was not found/);
    expect(missing.dialogs.chooseAudioFiles).not.toHaveBeenCalled();

    const valid = makeHarness();
    valid.dialogs.chooseAudioFiles.mockResolvedValueOnce(['/audio/click.wav', '/audio/chime.mp3']);
    await valid.handlers.get(IPC_CHANNELS.importSounds)!(valid.event, BOARD_ID);
    expect(valid.store.importSounds).toHaveBeenCalledWith(BOARD_ID, ['/audio/click.wav', '/audio/chime.mp3']);
  });

  it('imports a board only after a folder is chosen and exports to a chosen parent', async () => {
    const imported = { library, boardId: BOARD_ID, boardName: 'Board' };
    const { store, dialogs, handlers, event } = makeHarness();
    store.importBoard.mockResolvedValueOnce(imported);
    dialogs.choosePortableBoardImportDirectory.mockResolvedValueOnce('/portable/Board');
    await expect(handlers.get(IPC_CHANNELS.importBoard)!(event)).resolves.toEqual(imported);
    expect(store.importBoard).toHaveBeenCalledWith('/portable/Board');

    dialogs.choosePortableBoardExportParent.mockResolvedValueOnce('/portable');
    await expect(handlers.get(IPC_CHANNELS.exportBoard)!(event, BOARD_ID)).resolves.toEqual({ boardName: 'Board' });
    expect(store.exportBoard).toHaveBeenCalledWith(BOARD_ID, '/portable');
    expect(dialogs.revealPortableBoardDirectory).toHaveBeenCalledWith('/portable/Board');
  });

  it('does not mutate when portable board pickers are cancelled and validates export IDs first', async () => {
    const { store, dialogs, handlers, event } = makeHarness();
    await expect(handlers.get(IPC_CHANNELS.importBoard)!(event)).resolves.toBeNull();
    await expect(handlers.get(IPC_CHANNELS.exportBoard)!(event, 'invalid')).rejects.toThrow(/Board ID is invalid/);
    dialogs.choosePortableBoardExportParent.mockResolvedValueOnce(null);
    await expect(handlers.get(IPC_CHANNELS.exportBoard)!(event, BOARD_ID)).resolves.toBeNull();
    expect(store.importBoard).not.toHaveBeenCalled();
    expect(store.exportBoard).not.toHaveBeenCalled();
  });

  it('validates every renderer argument before the store sees it', async () => {
    const { store, handlers, event } = makeHarness();
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
    await expect(call(IPC_CHANNELS.createBoard, 42)).rejects.toThrow(/1 to 100/);
    await expect(call(IPC_CHANNELS.createBoard, '  ')).rejects.toThrow(/1 to 100/);
    await expect(call(IPC_CHANNELS.renameBoard, '../etc', 'x')).rejects.toThrow(/Board ID is invalid/);
    await expect(call(IPC_CHANNELS.removeBoard, undefined)).rejects.toThrow(/Board ID is invalid/);
    await expect(call(IPC_CHANNELS.removeBoards, [])).rejects.toThrow(/Remove between/);
    await expect(call(IPC_CHANNELS.removeBoards, new Array(SOUND_MUTATION_BATCH_SIZE + 1).fill(BOARD_ID))).rejects.toThrow(/Remove between/);
    await expect(call(IPC_CHANNELS.removeBoards, [BOARD_ID, BOARD_ID])).rejects.toThrow(/unique/);
    await expect(call(IPC_CHANNELS.removeBoards, [BOARD_ID, 'nope'])).rejects.toThrow(/Board ID is invalid/);
    await expect(call(IPC_CHANNELS.removeSound, BOARD_ID, 'nope')).rejects.toThrow(/Sound ID is invalid/);
    await expect(call(IPC_CHANNELS.removeSounds, BOARD_ID, [])).rejects.toThrow(/Remove between/);
    await expect(call(IPC_CHANNELS.removeSounds, BOARD_ID, new Array(SOUND_MUTATION_BATCH_SIZE + 1).fill(SOUND_ID))).rejects.toThrow(/Remove between/);
    await expect(call(IPC_CHANNELS.removeSounds, BOARD_ID, [SOUND_ID, SOUND_ID])).rejects.toThrow(/unique/);
    await expect(call(IPC_CHANNELS.removeSounds, BOARD_ID, [SOUND_ID, 'nope'])).rejects.toThrow(/Sound ID is invalid/);
    await expect(call(IPC_CHANNELS.undoRemovals, 0)).rejects.toThrow(/Restore between/);
    await expect(call(IPC_CHANNELS.undoRemovals, SOUND_MUTATION_BATCH_SIZE + 1)).rejects.toThrow(/Restore between/);
    await expect(call(IPC_CHANNELS.updateSound, BOARD_ID, SOUND_ID, { startTime: -1 })).rejects.toThrow(/playback/);
    await expect(call(IPC_CHANNELS.importSounds, 'x')).rejects.toThrow(/Board ID is invalid/);
    await expect(call(IPC_CHANNELS.restoreRemoved, '../../escape')).rejects.toThrow(/Removed item ID is invalid/);
    for (const mock of [store.createBoard, store.renameBoard, store.removeBoard, store.removeBoards, store.removeSound, store.removeSounds, store.updateSound, store.importSounds, store.undoRemoval, store.undoRemovals]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it('imports dropped files only as absolute path strings, in bounded numbers', async () => {
    const { store, handlers, event } = makeHarness();
    const drop = handlers.get(IPC_CHANNELS.importDroppedSounds)!;
    await expect(drop(event, BOARD_ID, [])).rejects.toThrow(/Drop between/);
    await expect(drop(event, BOARD_ID, new Array(201).fill('/a.wav'))).rejects.toThrow(/Drop between/);
    await expect(drop(event, BOARD_ID, [''])).rejects.toThrow(/not a file on disk/);
    await expect(drop(event, BOARD_ID, ['relative.wav'])).rejects.toThrow(/not a file on disk/);
    await expect(drop(event, BOARD_ID, [{ path: '/a.wav' }])).rejects.toThrow(/not a file on disk/);
    expect(store.importSounds).not.toHaveBeenCalled();
    await drop(event, BOARD_ID, ['/audio/click.wav']);
    expect(store.importSounds).toHaveBeenCalledWith(BOARD_ID, ['/audio/click.wav']);
  });

  it('lists and restores recently removed items by trash entry id', async () => {
    const { store, handlers, event } = makeHarness();
    await handlers.get(IPC_CHANNELS.listRemoved)!(event);
    expect(store.listRemoved).toHaveBeenCalledOnce();
    const entry = '1700000000000-26a00123-1234-4234-8234-123456789012';
    await handlers.get(IPC_CHANNELS.restoreRemoved)!(event, entry);
    expect(store.undoRemoval).toHaveBeenCalledWith(entry);
  });
});
