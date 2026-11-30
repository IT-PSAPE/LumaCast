import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Waveform, StopCircle, VinylRecord, FolderOpen, FolderSimplePlus, ClockCounterClockwise, Plus, ArrowCounterClockwise, SpeakerHigh } from '@phosphor-icons/react';
import {
  Banner, ContextMenu, EmptyState, Checkbox, Label, ListRow, Panel, Paragraph, Title, Button, Sidebar, StatusBar, StatusDot,
  TextField, Toaster, WindowChrome, ScrollArea, useConfirm, useContextMenuTrigger, useToast, Field,
} from "@lumacast/ui";
import { useMultiSelection, useMultiSelectionKeyHandler } from "@lumacast/selection";
import type { RemovedItem, Sound, SoundBoard, SoundboardAPI, SoundShortcut } from "../shared/desktop-api";
import { AUDIO_EXTENSIONS, SOUND_MUTATION_BATCH_SIZE, soundUrl } from "../shared/desktop-api";
import { BoardControllerContext, useBoardController, type BoardController } from "./board-controller";
import { browserDurationProbe } from "./duration-probe";
import type { AudioFactory, DurationProbe, SoundRemovalSuspension, TileControls } from "./sound-ports";
import { isEditableTarget, isTextEntryTarget } from "./sound-shortcuts";
import { RecentlyRemoved } from "./recently-removed";
import { SoundTile } from "./sound-tile";
import { useFileDrop } from "./use-file-drop";
import { useFocusRequest } from "./use-focus-request";
import { friendlyError, useLibrarySession } from "./use-library-session";
import { runSequentialBatches } from "./mutation-batches";

const browserAudio: AudioFactory = (sound) => {
  const audio = new Audio(soundUrl(sound.id));
  audio.preload = "metadata";
  return audio;
};

function matchesShortcut(event: KeyboardEvent, shortcut: SoundShortcut | null | undefined) {
  return Boolean(shortcut && event.code === shortcut.code && event.ctrlKey === shortcut.ctrl && event.altKey === shortcut.alt && event.shiftKey === shortcut.shift && event.metaKey === shortcut.meta);
}

const UNDO_TOAST_ID = "soundboard-undo";
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const undoKeyLabel = isMac ? "⌘Z" : "Ctrl+Z";

// Where focus goes after items leave a list: the item now in their place, else the one before.
function successorOf<T extends { id: string }>(items: readonly T[], removedIds: ReadonlySet<string>): T | undefined {
  const remaining = items.filter((item) => !removedIds.has(item.id));
  return remaining[Math.min(items.findIndex((item) => removedIds.has(item.id)), remaining.length - 1)];
}

const soundTileSelector = (id: string) => `[data-sound-id="${id}"]`;
const boardRowSelector = (id: string) => `[data-board-id="${id}"] button`;

export function App({ api = window.soundboard, audioFactory = browserAudio, probeDuration = browserDurationProbe }: { api?: SoundboardAPI; audioFactory?: AudioFactory; probeDuration?: DurationProbe }) {
  const [newBoardName, setNewBoardName] = useState("");
  const [renameValue, setRenameValue] = useState<string | null>(null);
  const [recordingShortcutId, setRecordingShortcutId] = useState<string | null>(null);
  const [transferState, setTransferState] = useState<"importing" | "exporting" | null>(null);
  const transferOwner = useRef<symbol | null>(null);
  const {
    library, activeBoardId, activeBoardIdRef, selectBoard, acceptLibrary, loading, loadError, busy, actionError, setActionError,
    recovery, setRecovery, load, mutate, beginBatch, updateSound, startFresh, currentLibrary,
  } = useLibrarySession(api, () => {
    setRenameValue(null);
    setNewBoardName("");
    setRecordingShortcutId(null);
    transferOwner.current = null;
    setTransferState(null);
  });
  const [removed, setRemoved] = useState<RemovedItem[]>([]);
  const [removedOpen, setRemovedOpen] = useState(false);
  const [removingBoardIds, setRemovingBoardIds] = useState<ReadonlySet<string>>(() => new Set());
  // How many removals the latest Undo toast covers; Mod+Z undoes the same batch.
  const lastBatch = useRef(0);
  const confirm = useConfirm();
  const { toast, dismiss } = useToast();
  const requestFocus = useFocusRequest();
  const controls = useRef(new Map<string, TileControls>());
  const registerTile = useCallback((id: string, control: TileControls | null) => {
    if (control) controls.current.set(id, control);
    else controls.current.delete(id);
  }, []);
  const suspendSounds = (sounds: readonly Sound[]) => sounds.flatMap((sound) => {
    const suspension = controls.current.get(sound.id)?.suspendForRemoval();
    return suspension ? [{ id: sound.id, suspension }] : [];
  });
  const releaseSuspendedSounds = (suspensions: readonly { id: string; suspension: SoundRemovalSuspension }[]) => {
    suspensions.forEach(({ suspension }) => suspension.release());
  };
  const restoreSuspendedSounds = (suspensions: readonly { id: string; suspension: SoundRemovalSuspension }[]) => {
    const liveIds = new Set(currentLibrary()?.boards.flatMap((board) => board.sounds.map((sound) => sound.id)) ?? []);
    suspensions.filter(({ id }) => liveIds.has(id)).forEach(({ suspension }) => suspension.restore());
  };

  const stopBoardSounds = useCallback((boardId: string | null) => {
    if (!boardId) return;
    library?.boards.find((board) => board.id === boardId)?.sounds.forEach((sound) => {
      controls.current.get(sound.id)?.stop();
    });
  }, [library]);

  useEffect(() => () => {
    controls.current.forEach((control) => control.stop());
    controls.current.clear();
  }, []);

  const activeBoard = library?.boards.find((board) => board.id === activeBoardId) ?? null;
  const boardSelection = useMultiSelection(library?.boards.map((board) => board.id) ?? [], "soundboard:boards");
  const soundSelection = useMultiSelection(activeBoard?.sounds.map((sound) => sound.id) ?? [], activeBoard ? `soundboard:sounds:${activeBoard.id}` : null);
  const boardSelectionKeys = useMultiSelectionKeyHandler({ selectedCount: boardSelection.selectedIds.size, selectAll: boardSelection.selectAll, clearSelection: boardSelection.clearSelection });
  const soundSelectionKeys = useMultiSelectionKeyHandler({ selectedCount: soundSelection.selectedIds.size, selectAll: soundSelection.selectAll, clearSelection: soundSelection.clearSelection });

  const handleBoardClick = (boardId: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => {
    const selectionOnly = Boolean(modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey);
    if (selectionOnly) {
      boardSelection.select(boardId, modifiers);
      return true;
    }
    boardSelection.clearSelection();
    switchBoard(boardId);
    return false;
  };

  const handleBoardSelectionToggle = (boardId: string, checked: boolean) => {
    if (boardSelection.selectedIds.has(boardId) !== checked) boardSelection.select(boardId, { ctrlKey: true });
  };

  const handleSoundClick = (soundId: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => {
    soundSelection.select(soundId, modifiers);
  };

  const handleSoundSelectionToggle = (soundId: string, checked: boolean) => {
    if (soundSelection.selectedIds.has(soundId) !== checked) soundSelection.select(soundId, { ctrlKey: true });
  };

  const handleBoardContextMenuTarget = (boardId: string) => {
    if (!boardSelection.selectedIds.has(boardId)) boardSelection.select(boardId);
  };

  const handleSoundContextMenuTarget = (soundId: string) => {
    if (!soundSelection.selectedIds.has(soundId)) soundSelection.select(soundId);
  };

  const refreshRemoved = useCallback(() => {
    void api?.listRemoved().then(setRemoved, () => undefined);
  }, [api]);

  // Removals move audio to the app trash; the toast undoes the most recent removals of this batch.
  const offerUndo = (title: string, count: number) => {
    if (count === 0) return;
    lastBatch.current = count;
    toast({
      id: UNDO_TOAST_ID, title, tone: "info", duration: 15_000,
      action: { label: "Undo", onClick: () => { dismiss(UNDO_TOAST_ID); void undoRemovals(count); } },
    });
  };

  const undoRemovals = async (count: number) => {
    if (!api) return;
    lastBatch.current = 0;
    await runSequentialBatches(count, SOUND_MUTATION_BATCH_SIZE, async (_offset, batchCount) => {
      const known = new Set(currentLibrary()?.boards.flatMap((board) => [board.id, ...board.sounds.map((sound) => sound.id)]));
      const operation = batchCount === 1 ? () => api.undoRemoval() : () => api.undoRemovals(batchCount);
      return mutate(operation, { after: (next) => {
        const board = next.boards.find((item) => !known.has(item.id));
        const sound = board ? undefined : next.boards.flatMap((item) => item.sounds).find((item) => !known.has(item.id));
        if (board) requestFocus(boardRowSelector(board.id));
        else if (sound) requestFocus(soundTileSelector(sound.id));
      } });
    });
  };

  const removeBoards = async (clickedId: string) => {
    const ids = boardSelection.actionIds(clickedId);
    const boards = library?.boards ?? [];
    const targets = ids.map((id) => boards.find((board) => board.id === id)).filter((board): board is SoundBoard => Boolean(board));
    const stillLive = targets.length === 0 ? null : beginBatch();
    if (!stillLive) return;
    const suspensions = suspendSounds(targets.flatMap((board) => board.sounds));
    const confirmed = await confirm({
      title: targets.length === 1 ? `Remove “${targets[0]!.name}”?` : `Remove ${targets.length} boards?`,
      description: `${targets.length === 1 ? "This also removes the sounds stored in this board." : "This also removes the sounds stored in these boards."} They are kept for 30 days: undo with ${undoKeyLabel} or restore from Recently removed.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!confirmed || !stillLive()) {
      restoreSuspendedSounds(suspensions);
      return;
    }
    releaseSuspendedSounds(suspensions);
    const batchingBoards = targets.length > SOUND_MUTATION_BATCH_SIZE;
    if (batchingBoards) setRemovingBoardIds(new Set(targets.map((board) => board.id)));
    let removed: number;
    try {
      removed = await runSequentialBatches(targets.length, SOUND_MUTATION_BATCH_SIZE, async (offset, count) => {
        const batch = targets.slice(offset, offset + count);
        const operation = batch.length === 1
          ? () => api.removeBoard(batch[0]!.id)
          : () => api.removeBoards(batch.map((board) => board.id));
        return mutate(operation);
      });
    } finally {
      if (batchingBoards) setRemovingBoardIds(new Set());
    }
    if (removed < targets.length) restoreSuspendedSounds(suspensions);
    const next = successorOf(boards, new Set(targets.slice(0, removed).map((board) => board.id)));
    if (removed > 0) requestFocus(next ? boardRowSelector(next.id) : "[data-empty-create] input");
    offerUndo(removed === 1 ? `Removed “${targets[0]!.name}”` : `Removed ${removed} boards`, removed);
  };

  const removeSounds = async (clickedId: string) => {
    const boardId = activeBoard?.id;
    if (!boardId) return;
    const sounds = activeBoard.sounds;
    const ids = soundSelection.actionIds(clickedId);
    const targets = ids.map((id) => sounds.find((sound) => sound.id === id)).filter((sound): sound is Sound => Boolean(sound));
    const stillLive = targets.length === 0 ? null : beginBatch();
    if (!stillLive) return;
    const suspensions = suspendSounds(targets);
    const confirmed = await confirm({
      title: targets.length === 1 ? `Remove “${targets[0]!.name}”?` : `Remove ${targets.length} sounds?`,
      description: `${targets.length === 1 ? "This sound is" : "These sounds are"} removed from “${activeBoard.name}”, along with ${targets.length === 1 ? "its" : "their"} trim range and shortcut. The audio is kept for 30 days: undo with ${undoKeyLabel} or restore from Recently removed.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!confirmed || !stillLive()) {
      restoreSuspendedSounds(suspensions);
      return;
    }
    releaseSuspendedSounds(suspensions);
    const removed = await runSequentialBatches(targets.length, SOUND_MUTATION_BATCH_SIZE, async (offset, count) => {
      const batch = targets.slice(offset, offset + count);
      const operation = batch.length === 1
        ? () => api.removeSound(boardId, batch[0]!.id)
        : () => api.removeSounds(boardId, batch.map((sound) => sound.id));
      const succeeded = await mutate(operation);
      return succeeded;
    });
    if (removed < targets.length) restoreSuspendedSounds(suspensions);
    const next = successorOf(sounds, new Set(targets.slice(0, removed).map((sound) => sound.id)));
    if (removed > 0) requestFocus(next ? soundTileSelector(next.id) : "[data-empty-add]");
    offerUndo(removed === 1 ? `Removed “${targets[0]!.name}”` : `Removed ${removed} sounds`, removed);
  };

  const onBoardCollectionKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    boardSelectionKeys(event);
    if (event.defaultPrevented || event.repeat || isTextEntryTarget(event.target) || (event.key !== "Delete" && event.key !== "Backspace")) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-board-id]") : null;
    if (!target?.dataset.boardId) return;
    event.preventDefault();
    event.stopPropagation();
    void removeBoards(target.dataset.boardId);
  };

  const onSoundCollectionKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    soundSelectionKeys(event);
    if (event.defaultPrevented || event.repeat || isTextEntryTarget(event.target) || (event.key !== "Delete" && event.key !== "Backspace")) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-sound-id]") : null;
    if (!target?.dataset.soundId) return;
    event.preventDefault();
    event.stopPropagation();
    void removeSounds(target.dataset.soundId);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (recordingShortcutId || event.repeat || event.isComposing || isEditableTarget(event.target) || !document.hasFocus()) return;
      const sound = activeBoard?.sounds.find((item) => matchesShortcut(event, item.playback?.shortcut));
      if (!sound) return;
      const playback = controls.current.get(sound.id);
      if (!playback) return;
      event.preventDefault();
      playback.toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBoard, recordingShortcutId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "KeyZ" || event.shiftKey || event.altKey || !(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      if (event.repeat || event.isComposing || isEditableTarget(event.target) || busy || removed.length === 0) return;
      // A dialog (confirm, Recently removed) owns the keyboard while it is open.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      dismiss(UNDO_TOAST_ID);
      void undoRemovals(Math.min(lastBatch.current || 1, removed.length));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const restoreRemoved = (item: RemovedItem) => {
    if (!api) return;
    const known = new Set(currentLibrary()?.boards.map((board) => board.id));
    void mutate(() => api.restoreRemoved(item.id), { after: (next) => {
      setRemovedOpen(false);
      const created = next.boards.find((board) => !known.has(board.id));
      if (created) selectBoard(created.id);
    } });
  };

  const createBoard = () => {
    const name = newBoardName.trim();
    if (!name || busy) return;
    const before = new Set(library?.boards.map((board) => board.id) ?? []);
    void mutate(() => api.createBoard(name), { after: (next) => {
      const created = next.boards.find((board) => !before.has(board.id));
      if (created) {
        selectBoard(created.id);
        requestFocus(boardRowSelector(created.id));
      }
      setNewBoardName("");
      setRenameValue(null);
    } });
  };

  const renameBoard = (event: FormEvent) => {
    event.preventDefault();
    const name = renameValue?.trim() ?? "";
    if (!activeBoard || !name || busy) return;
    void mutate(() => api.renameBoard(activeBoard.id, name), { after: () => setRenameValue(null) });
  };

  const switchBoard = (boardId: string) => {
    if (busy || boardId === activeBoardIdRef.current) return;
    stopBoardSounds(activeBoardIdRef.current);
    selectBoard(boardId);
    setRenameValue(null);
    setRecordingShortcutId(null);
    setActionError("");
  };

  const importSounds = () => {
    if (!activeBoard || busy) return;
    void mutate(() => api.importSounds(activeBoard.id));
  };

  const beginTransfer = (kind: "importing" | "exporting") => {
    if (transferOwner.current !== null) return null;
    const isCurrentSession = beginBatch();
    if (!isCurrentSession) return null;
    const owner = Symbol();
    transferOwner.current = owner;
    setTransferState(kind);
    setActionError("");
    const isCurrent = () => transferOwner.current === owner && isCurrentSession();
    return {
      isCurrent,
      finish() {
        if (!isCurrent()) return;
        transferOwner.current = null;
        setTransferState(null);
      },
    };
  };

  const importBoard = async () => {
    if (!api) return;
    const transfer = beginTransfer("importing");
    if (!transfer) return;
    try {
      const result = await api.importBoard();
      if (!result || !transfer.isCurrent()) return;
      acceptLibrary(result.library);
      selectBoard(result.boardId);
      setRenameValue(null);
      boardSelection.clearSelection();
      toast({ title: "Board imported", description: `${result.boardName} is ready to play.`, tone: "success" });
    } catch (error) {
      if (transfer.isCurrent()) setActionError(friendlyError(error));
    } finally {
      transfer.finish();
    }
  };

  const exportBoard = async (boardId: string) => {
    if (!api) return;
    const transfer = beginTransfer("exporting");
    if (!transfer) return;
    try {
      const result = await api.exportBoard(boardId);
      if (!result || !transfer.isCurrent()) return;
      toast({ title: "Board exported", description: `Move the ${result.boardName} portable folder to another computer.`, tone: "success" });
    } catch (error) {
      if (transfer.isCurrent()) setActionError(friendlyError(error));
    } finally {
      transfer.finish();
    }
  };

  const importDropped = (files: File[]) => {
    if (!api || !activeBoard || busy) return;
    const supported = files.filter((file) => (AUDIO_EXTENSIONS as readonly string[]).includes(file.name.split(".").pop()?.toLowerCase() ?? ""));
    if (supported.length === 0) {
      setActionError(`Drop audio files (${AUDIO_EXTENSIONS.join(", ")}).`);
      return;
    }
    void mutate(() => api.importDroppedSounds(activeBoard.id, supported));
  };
  const dropping = useFileDrop(Boolean(activeBoard) && !busy, importDropped);

  // The controller identity changes only with the state tiles actually read, so typing in the
  // new-board field or any other App state does not re-render every tile. Actions are stable
  // wrappers around the latest closures.
  const liveActions = useRef<BoardController["actions"] | null>(null);
  liveActions.current = {
    setRenameValue, rename: renameBoard, importSounds, removeSound: (item) => { void removeSounds(item.id); },
    updateSound, setRecordingShortcutId, registerTile, selectSound: handleSoundClick,
    toggleSoundSelection: handleSoundSelectionToggle, targetSoundForMenu: handleSoundContextMenuTarget,
    onCollectionKeyDown: onSoundCollectionKeyDown,
  };
  const controller = useMemo<BoardController>(() => {
    const latest = (): BoardController["actions"] => {
      if (!liveActions.current) throw new Error("Board actions are not ready.");
      return liveActions.current;
    };
    return {
      state: { busy, renameValue, recordingShortcutId, selectedSoundIds: soundSelection.selectedIds, audioFactory, probeDuration },
      actions: {
        setRenameValue, setRecordingShortcutId, registerTile,
        rename: (event) => latest().rename(event),
        importSounds: () => latest().importSounds(),
        removeSound: (item) => latest().removeSound(item),
        updateSound: (soundId, intent, options) => latest().updateSound(soundId, intent, options),
        selectSound: (id, modifiers) => latest().selectSound(id, modifiers),
        toggleSoundSelection: (id, checked) => latest().toggleSoundSelection(id, checked),
        targetSoundForMenu: (id) => latest().targetSoundForMenu(id),
        onCollectionKeyDown: (event) => latest().onCollectionKeyDown(event),
      },
    };
  }, [busy, renameValue, recordingShortcutId, soundSelection.selectedIds, audioFactory, probeDuration, setRenameValue, setRecordingShortcutId, registerTile]);
  const boardCount = library?.boards.length ?? 0;
  const soundCount = library?.boards.reduce((total, item) => total + item.sounds.length, 0) ?? 0;
  const libraryReady = library !== null;
  useEffect(() => { if (libraryReady) refreshRemoved(); }, [libraryReady, boardCount, soundCount, refreshRemoved]);

  const stopAll = () => activeBoard?.sounds.forEach((sound) => controls.current.get(sound.id)?.stop());

  // The window has no native title bar, so the chrome (the only drag region)
  // renders in every state: loading, load error, and the main shell.
  const chrome = <WindowChrome><WindowChrome.Start draggable><WindowChrome.Title>LumaSoundboard</WindowChrome.Title></WindowChrome.Start></WindowChrome>;

  if (loading && !library) {
    return <div className="app-frame">{chrome}<main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-tertiary"><Waveform size={26} className="text-brand" /><p className="text-xs" role="status">Loading your sound library</p></main></div>;
  }
  if (loadError && !library) {
    const damaged = recovery === "damaged";
    return (
      <div className="app-frame">{chrome}
        <main className="flex min-h-0 flex-1 flex-col items-center justify-center">
          <div className="w-[min(var(--spacing-overlay-sm),90vw)] rounded-surface border border-primary bg-secondary p-8 text-center">
            <Title.h6 className="mb-2">{damaged ? "Your library file is damaged" : "Couldn’t open your boards"}</Title.h6>
            <Paragraph.xs tone="secondary" className="mb-5">{loadError}</Paragraph.xs>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="primary" size="xl" label="Try again" onClick={() => void load()}><ArrowCounterClockwise size={16} /> Try again</Button>
              {damaged && <Button size="xl" label="Start fresh (keeps a copy of the damaged file)" onClick={() => void startFresh()}>Start fresh (keeps a copy of the damaged file)</Button>}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const createBoardForm = (className: string, fieldClassName: string, placeholder: string, label: string) => (
    <form className={className} data-empty-create="" onSubmit={(event) => { event.preventDefault(); createBoard(); }}>
      <Field labelPlacement="hidden">
        <Field.Label>{label}</Field.Label>
        <TextField
          value={newBoardName}
          onValueChange={setNewBoardName}
          placeholder={placeholder}
          maxLength={48}
          disabled={busy}
          className={fieldClassName}
        />
      </Field>
      <Button variant="primary" size="xl" label="Create board" type="submit" disabled={busy || !newBoardName.trim()}><FolderSimplePlus size={16} /> Create board</Button>
    </form>
  );

  return (
    <div className="app-frame">
      {chrome}
      <div className="app-shell">
        <Sidebar width={258} className="board-rail">
          <Sidebar.Group label="Your boards">
            <Sidebar.Nav aria-label="Sound boards" data-shortcuts-scope="ignore" onKeyDown={onBoardCollectionKeyDown}>
              {library?.boards.map((item) => (
                <SoundBoardRow
                  key={item.id} board={item} busy={busy} active={item.id === activeBoardId}
                  selected={boardSelection.selectedIds.has(item.id)} onClick={handleBoardClick}
                  onSelectionToggle={handleBoardSelectionToggle} onContextMenuTarget={handleBoardContextMenuTarget}
                  onRemove={removeBoards} onExport={exportBoard} transferBusy={transferState !== null}
                />
              ))}
            </Sidebar.Nav>
            {boardCount > 0 && (
              <form className="mt-2" onSubmit={(event) => { event.preventDefault(); createBoard(); }}>
                <Field labelPlacement="hidden">
                  <Field.Label>New board name</Field.Label>
                  <TextField
                    value={newBoardName}
                    onValueChange={setNewBoardName}
                    placeholder="Name a new board"
                    maxLength={48}
                    disabled={busy}
                  >
                    <Button.Icon type="submit" label="Create board" variant="ghost" size="sm" disabled={busy || !newBoardName.trim()}><Plus size={17} /></Button.Icon>
                  </TextField>
                </Field>
              </form>
            )}
          </Sidebar.Group>
          <Sidebar.Footer>
            <ListRow as="button" aria-label="Import board…" onClick={() => void importBoard()} disabled={busy || transferState !== null}>
              <ListRow.Leading><FolderOpen size={16} /></ListRow.Leading>
              <ListRow.Content><Label.sm tone="primary">Import board…</Label.sm></ListRow.Content>
            </ListRow>
            <ListRow as="button" aria-label={`Recently removed (${removed.length})`} onClick={() => setRemovedOpen(true)}>
              <ListRow.Leading><ClockCounterClockwise size={16} /></ListRow.Leading>
              <ListRow.Content><Label.sm tone="primary">Recently removed</Label.sm></ListRow.Content>
              {removed.length > 0 ? <ListRow.Trailing>{removed.length}</ListRow.Trailing> : null}
            </ListRow>
          </Sidebar.Footer>
        </Sidebar>

        <Panel className="min-w-0">
          <Panel.Header>
            <Panel.HeaderContent>
              <span aria-hidden="true" className="inline-flex shrink-0 text-tertiary"><SpeakerHigh size={16} /></span>
              <Label.sm tone="primary" className="min-w-0 flex-1">{activeBoard?.name ?? "Boards"}</Label.sm>
            </Panel.HeaderContent>
            {activeBoard && (
              <Panel.HeaderActions>
                <Button size="md" label="Add sounds" onClick={importSounds} disabled={busy}><Plus size={16} /><span>Add sounds</span></Button>
                {activeBoard.sounds.length > 0 && <Button variant="ghost" size="md" label="Stop all" onClick={stopAll}><StopCircle size={16} /><span>Stop all</span></Button>}
              </Panel.HeaderActions>
            )}
          </Panel.Header>
          <Panel.Body>
            <ScrollArea className="size-full">
            <div className="content">
              {recovery === "restored" && (
                <Banner tone="warning" size="sm" className="mb-6">
                  <Banner.Icon />
                  <Banner.Content>Your library file was damaged, so it was restored from the last backup. Changes from your most recent edit may be missing. The damaged file was kept in the app data folder.</Banner.Content>
                  <Banner.Dismiss onClick={() => setRecovery("none")} />
                </Banner>
              )}
              {actionError && <Banner tone="error" size="sm" className="mb-6"><Banner.Icon /><Banner.Content>{actionError}</Banner.Content><Banner.Dismiss onClick={() => setActionError("")} /></Banner>}
              {boardCount === 0 ? (
                <EmptyState.Root className="content-fill">
                  <EmptyState.Icon><Waveform size={32} /></EmptyState.Icon>
                  <EmptyState.Title>Your soundboard begins here</EmptyState.Title>
                  <EmptyState.Description>Create a board to keep your sounds organized and ready to play.</EmptyState.Description>
                  <EmptyState.Action>{createBoardForm("flex items-center gap-2", "w-52", "e.g. Studio cues", "Board name")}</EmptyState.Action>
                </EmptyState.Root>
              ) : activeBoard && removingBoardIds.has(activeBoard.id) ? (
                <div className="content-fill grid place-items-center" role="status"><Label.sm tone="secondary">Removing boards…</Label.sm></div>
              ) : activeBoard ? (
                <BoardControllerContext value={controller}><BoardContent key={activeBoard.id} board={activeBoard} /></BoardControllerContext>
              ) : (
                <EmptyState.Root className="content-fill">
                  <EmptyState.Icon><Waveform size={32} /></EmptyState.Icon>
                  <EmptyState.Title>No board selected</EmptyState.Title>
                </EmptyState.Root>
              )}
            </div>
            </ScrollArea>
          </Panel.Body>
        </Panel>
      </div>
      <StatusBar label="Library status">
        <StatusBar.Start>
          <StatusBar.Item tone={busy || transferState ? "warning" : "success"}>
            <StatusDot tone={busy || transferState ? "warning" : "success"} />
            {busy ? "Saving" : transferState === "exporting" ? "Exporting board" : transferState === "importing" ? "Importing board" : `${boardCount} ${boardCount === 1 ? "board" : "boards"} · ${soundCount} ${soundCount === 1 ? "sound" : "sounds"}`}
          </StatusBar.Item>
        </StatusBar.Start>
      </StatusBar>
      <RecentlyRemoved open={removedOpen} items={removed} busy={busy} now={Date.now()} onClose={() => setRemovedOpen(false)} onRestore={restoreRemoved} />
      {dropping && activeBoard && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-surface border-2 border-dashed border-brand bg-surface-floating">
          <p className="flex items-center gap-2 text-base font-semibold text-primary"><Plus size={20} className="text-brand" />Drop audio files to add them to “{activeBoard.name}”</p>
        </div>
      )}
      <Toaster position="bottom-center" />
    </div>
  );
}

type SoundBoardRowProps = {
  board: SoundBoard; busy: boolean; active: boolean; selected: boolean;
  transferBusy: boolean;
  onClick: (id: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => boolean;
  onSelectionToggle: (id: string, checked: boolean) => void;
  onContextMenuTarget: (id: string) => void; onRemove: (id: string) => void; onExport: (id: string) => void;
};

function SoundBoardRow(props: SoundBoardRowProps) {
  return <ContextMenu.Root><SoundBoardRowBody {...props} /></ContextMenu.Root>;
}

function SoundBoardRowBody({ board, busy, active, selected, transferBusy, onClick, onSelectionToggle, onContextMenuTarget, onRemove, onExport }: SoundBoardRowProps) {
  const { ref, ...triggerHandlers } = useContextMenuTrigger();
  const selectionModifiers = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => ({ shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });
  // role="presentation": this wrapper only delegates modifier-click and context-menu-key handling for the
  // controls inside it (the row button and its checkbox), which are the keyboard-operable elements.
  return <div {...triggerHandlers} role="presentation" ref={ref} data-board-id={board.id} data-multi-selected={selected ? "true" : undefined} onContextMenuCapture={() => onContextMenuTarget(board.id)} onTouchStartCapture={() => onContextMenuTarget(board.id)} onClickCapture={(event) => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-board-selection]")) return;
    if (!event.shiftKey && !event.metaKey && !event.ctrlKey) return;
    onClick(board.id, selectionModifiers(event));
    event.preventDefault();
    event.stopPropagation();
  }} onKeyDownCapture={(event) => {
      if (event.target instanceof Element && event.target.closest("[data-board-selection]") && (event.key === " " || event.key === "Enter") && (event.shiftKey || event.metaKey || event.ctrlKey)) {
        onClick(board.id, selectionModifiers(event));
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) onContextMenuTarget(board.id);
    }}>
      <ListRow as="button" selected={active} actions={selected ? "always" : "hover"} disabled={busy} onClick={(event) => {
        const selectionOnly = onClick(board.id, { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });
        if (selectionOnly) { event.preventDefault(); event.stopPropagation(); }
      }} aria-label={board.name}>
        <ListRow.Leading><VinylRecord size={17} /></ListRow.Leading><ListRow.Content><Label.sm tone="primary">{board.name}</Label.sm></ListRow.Content>
        <ListRow.Actions><Checkbox label={`Select board ${board.name}`} hideLabel data-board-selection="" checked={selected} disabled={busy} onCheckedChange={(checked) => onSelectionToggle(board.id, checked)} /></ListRow.Actions>
      </ListRow>
    <ContextMenu.Portal><ContextMenu.Menu aria-label={`Actions for ${board.name}`}>
      <ContextMenu.Item onSelect={() => onExport(board.id)} disabled={transferBusy}>Export board…</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item variant="destructive" onSelect={() => onRemove(board.id)}>{selected ? "Remove selected boards" : "Remove board"}</ContextMenu.Item>
    </ContextMenu.Menu></ContextMenu.Portal>
  </div>;
}

const BoardContent = memo(function BoardContent({ board }: { board: SoundBoard }) {
  const { state: { busy, renameValue }, actions: { setRenameValue, rename, importSounds, onCollectionKeyDown } } = useBoardController();
  const unchanged = !renameValue?.trim() || renameValue.trim() === board.name;
  return <>
    <div className="board-heading">
      <form className="title-form" onSubmit={rename}>
        <Field labelPlacement="hidden">
          <Field.Label>Board name</Field.Label>
          <TextField
            value={renameValue ?? board.name}
            onValueChange={setRenameValue}
            maxLength={48}
            disabled={busy}
            className="w-[min(100%,var(--spacing-width-md))]"
          />
        </Field>
        <Button variant="success" size="sm" label="Save" type="submit" disabled={busy || unchanged}>Save</Button>
      </form>
    </div>
    {board.sounds.length === 0 ? (
      <EmptyState.Root variant="dropzone" className="min-h-width-md">
        <EmptyState.Icon><SpeakerHigh size={22} /></EmptyState.Icon>
        <EmptyState.Title>No sounds in this board</EmptyState.Title>
        <EmptyState.Description>Add audio files, or drop them here, to start building your collection.</EmptyState.Description>
        <EmptyState.Action><Button variant="primary" size="xl" label="Add sounds" data-empty-add="" onClick={importSounds} disabled={busy}><Plus size={16} /> Add sounds</Button></EmptyState.Action>
      </EmptyState.Root>
    ) : (
      // role="presentation": key delegation only (Delete, select-all) for the focusable tiles inside; the tiles carry the semantics.
      <div className="sound-grid" role="presentation" data-shortcuts-scope="ignore" onKeyDown={onCollectionKeyDown}>
        {board.sounds.map((sound, index) => <SoundTile key={sound.id} sound={sound} index={index} />)}
      </div>
    )}
  </>;
});
