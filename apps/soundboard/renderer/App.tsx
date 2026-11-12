import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AudioLines, CircleStop, Disc3, FolderPlus, Plus, RotateCcw, Volume2 } from "lucide-react";
import {
  Banner, ContextMenu, EmptyState, Checkbox, ListRow, Panel, Button, Sidebar, StatusBar, StatusDot,
  TextField, Toaster, WindowChrome, useConfirm, useContextMenuTrigger, useToast,
} from "@lumacast/ui";
import { useMultiSelection, useMultiSelectionKeyHandler } from "@lumacast/selection";
import type { Sound, SoundBoard, SoundboardAPI, SoundShortcut } from "../shared/desktop-api";
import { soundUrl } from "../shared/desktop-api";
import { BoardControllerContext, useBoardController, type BoardController } from "./board-controller";
import { browserDurationProbe } from "./duration-probe";
import type { AudioFactory, DurationProbe, TileControls } from "./sound-ports";
import { isEditableTarget, isTextEntryTarget } from "./sound-shortcuts";
import { SoundTile } from "./sound-tile";
import { useFocusRequest } from "./use-focus-request";
import { useLibrarySession } from "./use-library-session";

const browserAudio: AudioFactory = (sound) => {
  const audio = new Audio(soundUrl(sound.id));
  audio.preload = "metadata";
  return audio;
};

function matchesShortcut(event: KeyboardEvent, shortcut: SoundShortcut | null | undefined) {
  return Boolean(shortcut && event.code === shortcut.code && event.ctrlKey === shortcut.ctrl && event.altKey === shortcut.alt && event.shiftKey === shortcut.shift && event.metaKey === shortcut.meta);
}

const UNDO_TOAST_ID = "soundboard-undo";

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
  const {
    library, activeBoardId, activeBoardIdRef, selectBoard, loading, loadError, busy, actionError, setActionError,
    recovery, setRecovery, load, mutate, beginBatch, updateSound, startFresh, currentLibrary,
  } = useLibrarySession(api, () => { setRenameValue(null); setNewBoardName(""); setRecordingShortcutId(null); });
  const confirm = useConfirm();
  const { toast, dismiss } = useToast();
  const requestFocus = useFocusRequest();
  const controls = useRef(new Map<string, TileControls>());
  const registerTile = useCallback((id: string, control: TileControls | null) => {
    if (control) controls.current.set(id, control);
    else controls.current.delete(id);
  }, []);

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

  // Removals move audio to the app trash; the toast undoes the most recent removals of this batch.
  const offerUndo = (title: string, count: number) => {
    if (count === 0) return;
    toast({
      id: UNDO_TOAST_ID, title, tone: "info", duration: 15_000,
      action: { label: "Undo", onClick: () => { dismiss(UNDO_TOAST_ID); void undoRemovals(count); } },
    });
  };

  const undoRemovals = async (count: number) => {
    if (!api) return;
    for (let restored = 0; restored < count; restored += 1) {
      const known = new Set(currentLibrary()?.boards.flatMap((board) => [board.id, ...board.sounds.map((sound) => sound.id)]));
      const ok = await mutate(() => api.undoRemoval(), { after: (next) => {
        const board = next.boards.find((item) => !known.has(item.id));
        const sound = board ? undefined : next.boards.flatMap((item) => item.sounds).find((item) => !known.has(item.id));
        if (board) requestFocus(boardRowSelector(board.id));
        else if (sound) requestFocus(soundTileSelector(sound.id));
      } });
      if (!ok) break;
    }
  };

  const removeBoards = async (clickedId: string) => {
    const ids = boardSelection.actionIds(clickedId);
    const boards = library?.boards ?? [];
    const targets = ids.map((id) => boards.find((board) => board.id === id)).filter((board): board is SoundBoard => Boolean(board));
    const stillLive = targets.length === 0 ? null : beginBatch();
    if (!stillLive) return;
    const confirmed = await confirm({
      title: targets.length === 1 ? `Remove “${targets[0]!.name}”?` : `Remove ${targets.length} boards?`,
      description: targets.length === 1 ? "This also removes the sounds stored in this board." : "This also removes the sounds stored in these boards.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!confirmed || !stillLive()) return;
    let removed = 0;
    for (const board of targets) {
      board.sounds.forEach((sound) => controls.current.get(sound.id)?.stop());
      if (!await mutate(() => api.removeBoard(board.id))) break;
      removed += 1;
    }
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
    const confirmed = await confirm({
      title: targets.length === 1 ? `Remove “${targets[0]!.name}”?` : `Remove ${targets.length} sounds?`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!confirmed || !stillLive()) return;
    let removed = 0;
    for (const sound of targets) {
      controls.current.get(sound.id)?.stop();
      if (!await mutate(() => api.removeSound(boardId, sound.id))) break;
      removed += 1;
    }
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

  const createBoard = () => {
    const name = newBoardName.trim();
    if (!name || busy) return;
    const before = new Set(library?.boards.map((board) => board.id) ?? []);
    void mutate(() => api.createBoard(name), { after: (next) => {
      const created = next.boards.find((board) => !before.has(board.id));
      if (created) selectBoard(created.id);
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

  const stopAll = () => activeBoard?.sounds.forEach((sound) => controls.current.get(sound.id)?.stop());

  // The window has no native title bar, so the chrome (the only drag region)
  // renders in every state: loading, load error, and the main shell.
  const chrome = <WindowChrome><WindowChrome.Start draggable><WindowChrome.Title>LumaSoundboard</WindowChrome.Title></WindowChrome.Start></WindowChrome>;

  if (loading && !library) {
    return <div className="app-frame">{chrome}<main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-tertiary"><AudioLines size={26} className="text-brand" /><p className="text-xs" role="status">Loading your sound library</p></main></div>;
  }
  if (loadError && !library) {
    const damaged = recovery === "damaged";
    return (
      <div className="app-frame">{chrome}
        <main className="flex min-h-0 flex-1 flex-col items-center justify-center">
          <div className="w-[min(440px,90vw)] rounded-surface border border-primary bg-secondary p-8 text-center">
            <h1 className="mb-2 text-xl font-bold text-primary">{damaged ? "Your library file is damaged" : "Couldn’t open your boards"}</h1>
            <p className="mb-5 text-xs leading-relaxed text-secondary">{loadError}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="primary" size="xl" label="Try again" onClick={() => void load()}><RotateCcw size={16} /> Try again</Button>
              {damaged && <Button size="xl" label="Start fresh (keeps a copy of the damaged file)" onClick={() => void startFresh()}>Start fresh (keeps a copy of the damaged file)</Button>}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const controller: BoardController = {
    state: { busy, renameValue, recordingShortcutId, selectedSoundIds: soundSelection.selectedIds, audioFactory, probeDuration },
    actions: {
      setRenameValue, rename: renameBoard, importSounds, removeSound: (item) => { void removeSounds(item.id); },
      updateSound, setRecordingShortcutId, registerTile, selectSound: handleSoundClick,
      toggleSoundSelection: handleSoundSelectionToggle, targetSoundForMenu: handleSoundContextMenuTarget,
      onCollectionKeyDown: onSoundCollectionKeyDown,
    },
  };
  const soundCount = library?.boards.reduce((total, item) => total + item.sounds.length, 0) ?? 0;
  const boardCount = library?.boards.length ?? 0;
  const createBoardForm = (className: string, fieldClassName: string, placeholder: string, label: string) => (
    <form className={className} data-empty-create="" onSubmit={(event) => { event.preventDefault(); createBoard(); }}>
      <TextField label={label} labelPlacement="hidden" value={newBoardName} onValueChange={setNewBoardName} placeholder={placeholder} maxLength={48} disabled={busy} className={fieldClassName} />
      <Button variant="primary" size="xl" label="Create board" type="submit" disabled={busy || !newBoardName.trim()}><FolderPlus size={16} /> Create board</Button>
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
                  onRemove={removeBoards}
                />
              ))}
            </Sidebar.Nav>
            <form className="mt-2" onSubmit={(event) => { event.preventDefault(); createBoard(); }}>
              <TextField
                label="New board name" labelPlacement="hidden" value={newBoardName} onValueChange={setNewBoardName}
                placeholder="Name a new board" maxLength={48} disabled={busy}
                trailing={<Button.Icon type="submit" label="Create board" variant="ghost" size="sm" disabled={busy || !newBoardName.trim()}><Plus size={17} /></Button.Icon>}
              />
            </form>
          </Sidebar.Group>
        </Sidebar>

        <Panel className="min-w-0">
          <Panel.Header>
            <Panel.HeaderTitle icon={<Volume2 size={16} />}>{activeBoard?.name ?? "Boards"}</Panel.HeaderTitle>
            {activeBoard && (
              <Panel.HeaderActions>
                <Button size="md" label="Add sounds" onClick={importSounds} disabled={busy}><Plus size={16} /><span>Add sounds</span></Button>
                {activeBoard.sounds.length > 0 && <Button variant="ghost" size="md" label="Stop all" onClick={stopAll}><CircleStop size={16} /><span>Stop all</span></Button>}
              </Panel.HeaderActions>
            )}
          </Panel.Header>
          <Panel.Body>
            <div className="content">
              {recovery === "restored" && (
                <Banner tone="warning" size="sm" className="mb-6" onDismiss={() => setRecovery("none")}>
                  Your library file was damaged, so it was restored from the last backup. Changes from your most recent edit may be missing. The damaged file was kept in the app data folder.
                </Banner>
              )}
              {actionError && <Banner tone="error" size="sm" className="mb-6" onDismiss={() => setActionError("")}>{actionError}</Banner>}
              {boardCount === 0 ? (
                <EmptyState.Root className="min-h-[calc(100vh-196px)]">
                  <EmptyState.Icon><AudioLines size={32} /></EmptyState.Icon>
                  <EmptyState.Title>Your soundboard begins here</EmptyState.Title>
                  <EmptyState.Description>Create a board to keep your sounds organized and ready to play.</EmptyState.Description>
                  <EmptyState.Action>{createBoardForm("flex items-center gap-2", "w-52", "e.g. Studio cues", "Board name")}</EmptyState.Action>
                </EmptyState.Root>
              ) : activeBoard ? (
                <BoardControllerContext value={controller}><BoardContent key={activeBoard.id} board={activeBoard} /></BoardControllerContext>
              ) : (
                <EmptyState.Root className="min-h-[calc(100vh-196px)]">
                  <EmptyState.Icon><AudioLines size={32} /></EmptyState.Icon>
                  <EmptyState.Title>No board selected</EmptyState.Title>
                </EmptyState.Root>
              )}
            </div>
          </Panel.Body>
        </Panel>
      </div>
      <StatusBar label="Library status">
        <StatusBar.Start>
          <StatusBar.Item tone={busy ? "warning" : "success"} icon={<StatusDot tone={busy ? "warning" : "success"} />}>
            {busy ? "Saving" : `${boardCount} ${boardCount === 1 ? "board" : "boards"} · ${soundCount} ${soundCount === 1 ? "sound" : "sounds"}`}
          </StatusBar.Item>
        </StatusBar.Start>
      </StatusBar>
      <Toaster position="bottom-center" />
    </div>
  );
}

type SoundBoardRowProps = {
  board: SoundBoard; busy: boolean; active: boolean; selected: boolean;
  onClick: (id: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => boolean;
  onSelectionToggle: (id: string, checked: boolean) => void;
  onContextMenuTarget: (id: string) => void; onRemove: (id: string) => void;
};

function SoundBoardRow(props: SoundBoardRowProps) {
  return <ContextMenu.Root><SoundBoardRowBody {...props} /></ContextMenu.Root>;
}

function SoundBoardRowBody({ board, busy, active, selected, onClick, onSelectionToggle, onContextMenuTarget, onRemove }: SoundBoardRowProps) {
  const { ref, ...triggerHandlers } = useContextMenuTrigger();
  const selectionModifiers = (event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => ({ shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });
  return <div {...triggerHandlers} ref={ref} data-board-id={board.id} data-multi-selected={selected ? "true" : undefined} onContextMenuCapture={() => onContextMenuTarget(board.id)} onTouchStartCapture={() => onContextMenuTarget(board.id)} onClickCapture={(event) => {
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
      <ListRow as="button" selected={active} className={selected ? "outline outline-1 outline-brand" : undefined} disabled={busy} onClick={(event) => {
        const selectionOnly = onClick(board.id, { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey });
        if (selectionOnly) { event.preventDefault(); event.stopPropagation(); }
      }} aria-label={board.name}>
        <ListRow.Leading><Disc3 size={17} /></ListRow.Leading><ListRow.Label>{board.name}</ListRow.Label>
        <ListRow.Actions><Checkbox label={`Select board ${board.name}`} hideLabel data-board-selection="" checked={selected} disabled={busy} onCheckedChange={(checked) => onSelectionToggle(board.id, checked)} /></ListRow.Actions>
      </ListRow>
    <ContextMenu.Portal><ContextMenu.Menu aria-label={`Actions for ${board.name}`}>
      <ContextMenu.Item variant="destructive" onSelect={() => onRemove(board.id)}>{selected ? "Remove selected boards" : "Remove board"}</ContextMenu.Item>
    </ContextMenu.Menu></ContextMenu.Portal>
  </div>;
}

function BoardContent({ board }: { board: SoundBoard }) {
  const { state: { busy, renameValue }, actions: { setRenameValue, rename, importSounds, onCollectionKeyDown } } = useBoardController();
  const unchanged = !renameValue?.trim() || renameValue.trim() === board.name;
  return <>
    <div className="board-heading">
      <form className="title-form" onSubmit={rename}>
        <TextField label="Board name" labelPlacement="hidden" value={renameValue ?? board.name} onValueChange={setRenameValue} maxLength={48} disabled={busy} className="w-[min(100%,360px)]" />
        <Button variant="take" size="sm" label="Save" type="submit" disabled={busy || unchanged}>Save</Button>
      </form>
    </div>
    {board.sounds.length === 0 ? (
      <EmptyState.Root className="min-h-[375px] rounded-surface border border-dashed border-primary">
        <EmptyState.Icon><Volume2 size={22} /></EmptyState.Icon>
        <EmptyState.Title>No sounds in this board</EmptyState.Title>
        <EmptyState.Description>Add audio files to start building your collection.</EmptyState.Description>
        <EmptyState.Action><Button variant="primary" size="xl" label="Add sounds" data-empty-add="" onClick={importSounds} disabled={busy}><Plus size={16} /> Add sounds</Button></EmptyState.Action>
      </EmptyState.Root>
    ) : (
      <div className="sound-grid" data-shortcuts-scope="ignore" onKeyDown={onCollectionKeyDown}>
        {board.sounds.map((sound, index) => <SoundTile key={sound.id} sound={sound} index={index} />)}
      </div>
    )}
  </>;
}
