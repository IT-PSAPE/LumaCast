import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfirmProvider } from "@lumacast/ui";
import { App } from "../../../../apps/soundboard/renderer/App";
import type { LibraryRecovery, Sound, SoundLibrary, SoundboardAPI } from "../../../../apps/soundboard/shared/desktop-api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const sound = (id: string, name: string): Sound => ({ id, name, fileName: `${id}.wav` });
const withBoard = (...sounds: Sound[]): SoundLibrary => ({ version: 2, boards: [{ id: "b1", name: "Cues", sounds }] });

class FakeAudio {
  currentTime = 0; duration = 10; paused = true; loop = false; src = "";
  listeners = new Map<string, Set<EventListener>>();
  load = vi.fn();
  play = vi.fn(() => { this.paused = false; this.dispatch("play"); return Promise.resolve(); });
  pause = vi.fn(() => { this.paused = true; this.dispatch("pause"); });
  addEventListener = (type: string, listener: EventListener) => { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(listener); };
  removeEventListener = (type: string, listener: EventListener) => { this.listeners.get(type)?.delete(listener); };
  dispatch(type: string) { for (const listener of this.listeners.get(type) ?? []) listener(new Event(type)); }
}

function makeApi(overrides: Partial<SoundboardAPI> & { recovery?: LibraryRecovery } = {}) {
  const library = withBoard(sound("s1", "Door"));
  const { recovery = "none", ...rest } = overrides;
  return {
    load: vi.fn(async () => structuredClone(library)),
    createBoard: vi.fn(), renameBoard: vi.fn(), removeBoard: vi.fn(), importSounds: vi.fn(), updateSound: vi.fn(),
    removeSound: vi.fn(async () => withBoard()),
    undoRemoval: vi.fn(async () => structuredClone(library)),
    recoveryState: vi.fn(async () => recovery),
    startFresh: vi.fn(async () => ({ version: 2 as const, boards: [] })),
    ...rest,
  } satisfies SoundboardAPI;
}

const renderApp = (api: SoundboardAPI, elements: FakeAudio[] = []) => render(
  <ConfirmProvider><App api={api} probeDuration={async () => 10} audioFactory={() => { const element = new FakeAudio(); elements.push(element); return element; }} /></ConfirmProvider>,
);

describe("library recovery UI", () => {
  it("tells the user when the library was restored from the backup", async () => {
    renderApp(makeApi({ recovery: "restored" }));
    expect(await screen.findByText(/restored from the last backup/)).toBeInTheDocument();
  });

  it("offers Try again and Start fresh for a damaged library, and opens the fresh library", async () => {
    const api = makeApi({ recovery: "damaged", load: vi.fn(async () => { throw new Error("Your sound library file is damaged"); }) });
    renderApp(api);
    expect(await screen.findByRole("heading", { name: "Your library file is damaged" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh (keeps a copy of the damaged file)" }));
    expect(await screen.findByText("Your soundboard begins here")).toBeInTheDocument();
    expect(api.startFresh).toHaveBeenCalledOnce();
  });

  it("does not offer Start fresh for an ordinary load failure", async () => {
    renderApp(makeApi({ load: vi.fn(async () => { throw new Error("disk busy"); }) }));
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start fresh/ })).toBeNull();
  });
});

describe("undoable removal", () => {
  it("offers Undo after removing a sound and restores it", async () => {
    const api = makeApi();
    renderApp(api);
    await screen.findByRole("group", { name: "Sound Door" });
    fireEvent.click(screen.getByRole("button", { name: "More actions for Door" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove sound" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(api.undoRemoval).toHaveBeenCalledOnce());
    expect(await screen.findByRole("group", { name: "Sound Door" })).toBeInTheDocument();
  });
});

describe("tile keyboard and status", () => {
  it("plays and stops a focused tile with the keyboard and shows a visible playing state", async () => {
    const elements: FakeAudio[] = [];
    renderApp(makeApi(), elements);
    const tile = await screen.findByRole("group", { name: "Sound Door" });
    expect(tile).toHaveAttribute("tabindex", "0");
    act(() => { tile.focus(); });
    fireEvent.keyDown(tile, { code: "Space", key: " " });
    await waitFor(() => expect(elements[0]!.play).toHaveBeenCalled());
    expect(await screen.findByText("Playing")).toBeInTheDocument();
    fireEvent.keyDown(tile, { code: "Escape", key: "Escape" });
    await waitFor(() => expect(elements[0]!.pause).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Playing")).toBeNull());
  });

  it("announces a playback error through an alert", async () => {
    const elements: FakeAudio[] = [];
    renderApp(makeApi(), elements);
    const tile = await screen.findByRole("group", { name: "Sound Door" });
    act(() => { tile.focus(); });
    act(() => { elements[0]!.dispatch("error"); });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("reports real library counts in the status bar", async () => {
    renderApp(makeApi());
    expect(await screen.findByText("1 board · 1 sound")).toBeInTheDocument();
  });
});

describe("first-render duration without hover", () => {
  it("shows the duration and enables the range slider and playback with no hover, focus or play, and creates no playback element", async () => {
    const elements: FakeAudio[] = [];
    const probeDuration = vi.fn(async () => 125);
    render(<ConfirmProvider><App api={makeApi()} probeDuration={probeDuration} audioFactory={() => { const element = new FakeAudio(); elements.push(element); return element; }} /></ConfirmProvider>);
    await screen.findByRole("group", { name: "Sound Door" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Play Door" })).toBeEnabled());
    expect(screen.getByRole("slider", { name: "Start of Door" })).toBeEnabled();
    expect(screen.getByRole("slider", { name: "End of Door" })).toBeEnabled();
    expect(screen.getByText("2:05")).toBeInTheDocument();
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(elements).toHaveLength(0);
  });

  it("keeps playback disabled and shows the error when the file cannot be probed", async () => {
    render(<ConfirmProvider><App api={makeApi()} probeDuration={async () => { throw new Error("nope"); }} audioFactory={() => new FakeAudio()} /></ConfirmProvider>);
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t be loaded");
    expect(screen.getByRole("button", { name: "Play Door" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Start of Door" })).toBeDisabled();
  });

  it("names the selection checkboxes after their sound and board without showing the label", async () => {
    render(<ConfirmProvider><App api={makeApi()} probeDuration={async () => 10} audioFactory={() => new FakeAudio()} /></ConfirmProvider>);
    await screen.findByRole("group", { name: "Sound Door" });
    expect(screen.getByRole("checkbox", { name: "Select sound Door" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select board Cues" })).toBeInTheDocument();
  });
});

describe("unreadable audio file", () => {
  it("shows a placeholder duration instead of a fake 0:01, with playback disabled", async () => {
    render(<ConfirmProvider><App api={makeApi()} probeDuration={async () => { throw new Error("unreadable"); }} audioFactory={() => new FakeAudio()} /></ConfirmProvider>);
    await screen.findByRole("group", { name: "Sound Door" });
    expect(await screen.findByText("--:--")).toBeInTheDocument();
    expect(screen.queryByText("0:01")).toBeNull();
    expect(screen.getByRole("button", { name: "Play Door" })).toBeDisabled();
  });
});
