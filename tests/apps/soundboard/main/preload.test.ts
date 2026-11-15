import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../apps/soundboard/main/ipc-channels";

const exposeInMainWorld = vi.fn();
const invoke = vi.fn();
vi.mock("electron", () => ({ contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke }, webUtils: { getPathForFile: (file: { path: string }) => file.path } }));

describe("preload", () => {
  it("exposes the full SoundboardAPI as window.soundboard and routes calls over IPC", async () => {
    await import("../../../../apps/soundboard/main/preload");
    expect(exposeInMainWorld).toHaveBeenCalledWith("soundboard", expect.any(Object));
    const api = exposeInMainWorld.mock.calls[0][1];
    expect(Object.keys(api).sort()).toEqual(["createBoard", "exportBoard", "importBoard", "importDroppedSounds", "importSounds", "listRemoved", "load", "recoveryState", "removeBoard", "removeBoards", "removeSound", "removeSounds", "renameBoard", "restoreRemoved", "startFresh", "undoRemoval", "undoRemovals", "updateSound"]);
    api.load();
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.load);
    api.undoRemoval();
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.undoRemoval);
    api.undoRemovals(3);
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.undoRemovals, 3);
    api.removeBoard("board-id");
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.removeBoard, "board-id");
    api.removeBoards(["board-1", "board-2"]);
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.removeBoards, ["board-1", "board-2"]);
    api.removeSounds("board-id", ["sound-1", "sound-2"]);
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.removeSounds, "board-id", ["sound-1", "sound-2"]);
    // Dropped files cross the boundary as disk paths resolved by the preload, never as File objects.
    api.importDroppedSounds("board-id", [{ path: "/a/click.wav" }, { path: "/a/chime.mp3" }]);
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.importDroppedSounds, "board-id", ["/a/click.wav", "/a/chime.mp3"]);
    api.importBoard();
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.importBoard);
    api.exportBoard("board-id");
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.exportBoard, "board-id");
    api.restoreRemoved("entry");
    expect(invoke).toHaveBeenLastCalledWith(IPC_CHANNELS.restoreRemoved, "entry");
  });
});
