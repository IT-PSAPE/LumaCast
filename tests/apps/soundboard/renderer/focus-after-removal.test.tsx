import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmProvider } from "@lumacast/ui";
import { App } from "../../../../apps/soundboard/renderer/App";
import type { RemovedItem, Sound, SoundBoard, SoundLibrary, SoundboardAPI } from "../../../../apps/soundboard/shared/desktop-api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const sound = (id: string): Sound => ({ id, name: id.toUpperCase(), fileName: `${id}.wav` });
const board = (id: string, ...sounds: Sound[]): SoundBoard => ({ id, name: id.toUpperCase(), sounds });

// An in-memory API whose removals and undo behave like the main-process store.
function statefulApi(initial: SoundBoard[]) {
  const boards = structuredClone(initial);
  const removed: Array<{ boardIndex: number; soundIndex: number; sound?: Sound; board?: SoundBoard }> = [];
  const snapshot = (): SoundLibrary => structuredClone({ version: 2 as const, boards });
  return {
    load: vi.fn(async () => snapshot()),
    createBoard: vi.fn(), renameBoard: vi.fn(), importSounds: vi.fn(), updateSound: vi.fn(),
    removeSound: vi.fn(async (boardId: string, soundId: string) => {
      const boardIndex = boards.findIndex((item) => item.id === boardId);
      const soundIndex = boards[boardIndex]!.sounds.findIndex((item) => item.id === soundId);
      removed.push({ boardIndex, soundIndex, sound: boards[boardIndex]!.sounds.splice(soundIndex, 1)[0] });
      return snapshot();
    }),
    removeSounds: vi.fn(async (boardId: string, soundIds: readonly string[]) => {
      const boardIndex = boards.findIndex((item) => item.id === boardId);
      const target = boards[boardIndex]!;
      for (const soundId of soundIds) {
        const soundIndex = target.sounds.findIndex((item) => item.id === soundId);
        removed.push({ boardIndex, soundIndex, sound: target.sounds.splice(soundIndex, 1)[0] });
      }
      return snapshot();
    }),
    removeBoard: vi.fn(async (boardId: string) => {
      const boardIndex = boards.findIndex((item) => item.id === boardId);
      removed.push({ boardIndex, soundIndex: -1, board: boards.splice(boardIndex, 1)[0] });
      return snapshot();
    }),
    removeBoards: vi.fn(async (boardIds: readonly string[]) => {
      for (const boardId of boardIds) {
        const boardIndex = boards.findIndex((item) => item.id === boardId);
        removed.push({ boardIndex, soundIndex: -1, board: boards.splice(boardIndex, 1)[0] });
      }
      return snapshot();
    }),
    undoRemoval: vi.fn(async () => {
      const last = removed.pop()!;
      if (last.board) boards.splice(last.boardIndex, 0, last.board);
      else boards[last.boardIndex]!.sounds.splice(last.soundIndex, 0, last.sound!);
      return snapshot();
    }),
    undoRemovals: vi.fn(async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        const last = removed.pop()!;
        if (last.board) boards.splice(last.boardIndex, 0, last.board);
        else boards[last.boardIndex]!.sounds.splice(last.soundIndex, 0, last.sound!);
      }
      return snapshot();
    }),
    listRemoved: vi.fn(async () => [] as RemovedItem[]),
    restoreRemoved: vi.fn(),
    importDroppedSounds: vi.fn(),
    importBoard: vi.fn(async () => null),
    exportBoard: vi.fn(async () => null),
    recoveryState: vi.fn(async () => "none" as const),
    startFresh: vi.fn(),
  } satisfies SoundboardAPI;
}

// Focusing a tile warms its playback element; this one never plays.
class IdleAudio {
  currentTime = 0; duration = 10; paused = true; loop = false; src = "";
  load = vi.fn(); play = vi.fn(async () => undefined); pause = vi.fn();
  addEventListener = vi.fn(); removeEventListener = vi.fn();
}

const renderApp = (api: SoundboardAPI) => render(
  <ConfirmProvider><App api={api} probeDuration={async () => 10} audioFactory={() => new IdleAudio()} /></ConfirmProvider>,
);

async function removeSoundViaMenu(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `More actions for ${name}` }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove sound" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
}

describe("focus after removing a sound", () => {
  it("moves to the next tile, then back to the restored tile on Undo", async () => {
    renderApp(statefulApi([board("b1", sound("a"), sound("b"), sound("c"))]));
    await screen.findByRole("group", { name: "Sound B" });
    await removeSoundViaMenu("B");
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound C" })).toHaveFocus());
    expect(screen.queryByRole("group", { name: "Sound B" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound B" })).toHaveFocus());
  });

  it("moves to the previous tile when the last tile was removed", async () => {
    renderApp(statefulApi([board("b1", sound("a"), sound("b"))]));
    await screen.findByRole("group", { name: "Sound B" });
    await removeSoundViaMenu("B");
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound A" })).toHaveFocus());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound B" })).toHaveFocus());
  });

  it("lands on the empty board's Add sounds action when the board becomes empty", async () => {
    renderApp(statefulApi([board("b1", sound("a"))]));
    await screen.findByRole("group", { name: "Sound A" });
    await removeSoundViaMenu("A");
    const empty = await screen.findByText("No sounds in this board");
    await waitFor(() => expect(within(empty.closest("div")!.parentElement!).getByRole("button", { name: "Add sounds" })).toHaveFocus());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound A" })).toHaveFocus());
  });

  it("removes and undoes a selected sound group in two batch requests", async () => {
    const api = statefulApi([board("b1", sound("a"), sound("b"), sound("c"), sound("d"))]);
    renderApp(api);
    await screen.findByRole("group", { name: "Sound A" });
    fireEvent.click(screen.getByRole("group", { name: "Sound A" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("group", { name: "Sound C" }), { shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "More actions for C" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove selected sounds" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(screen.queryByRole("group", { name: "Sound A" })).toBeNull());
    expect(api.removeSounds).toHaveBeenCalledOnce();
    expect(api.removeSounds).toHaveBeenCalledWith("b1", ["a", "b", "c"]);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(api.undoRemovals).toHaveBeenCalledWith(3));
    await waitFor(() => expect(screen.getByRole("group", { name: "Sound A" })).toHaveFocus());
  });

  it("does not move focus when the removal is cancelled", async () => {
    renderApp(statefulApi([board("b1", sound("a"), sound("b"))]));
    await screen.findByRole("group", { name: "Sound A" });
    fireEvent.click(screen.getByRole("button", { name: "More actions for A" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove sound" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("group", { name: "Sound B" })).not.toHaveFocus();
  });
});

describe("focus after removing a board", () => {
  const removeBoardWithKeyboard = async (name: string) => {
    const row = screen.getByRole("button", { name });
    row.focus();
    fireEvent.keyDown(row, { key: "Delete" });
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  };

  it("moves to the next board, then to the restored board on Undo", async () => {
    renderApp(statefulApi([board("b1"), board("b2"), board("b3")]));
    await screen.findByRole("button", { name: "B2" });
    await removeBoardWithKeyboard("B2");
    await waitFor(() => expect(screen.getByRole("button", { name: "B3" })).toHaveFocus());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "B2" })).toHaveFocus());
  });

  it("lands on the create-board field when the last board is removed", async () => {
    renderApp(statefulApi([board("b1")]));
    await screen.findByRole("button", { name: "B1" });
    await removeBoardWithKeyboard("B1");
    await screen.findByText("Your soundboard begins here");
    await waitFor(() => expect(document.querySelector("[data-empty-create] input")).toHaveFocus());
  });
});
