import { createContext, use, type FormEvent, type KeyboardEvent } from "react";
import type { Sound } from "../shared/desktop-api";
import type { AudioFactory, DurationProbe, RegisterTile, SaveSoundSettings } from "./sound-ports";

export type SelectionModifiers = { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };

/**
 * What the active board's UI reads and calls. App owns the state (library,
 * selection, in-flight mutation); board and tile components read only the
 * fields they use, so adding behaviour does not widen any component's props.
 */
export type BoardController = {
  state: {
    busy: boolean;
    renameValue: string | null;
    recordingShortcutId: string | null;
    selectedSoundIds: ReadonlySet<string>;
    audioFactory: AudioFactory;
    probeDuration: DurationProbe;
  };
  actions: {
    setRenameValue: (value: string | null) => void;
    rename: (event: FormEvent) => void;
    importSounds: () => void;
    removeSound: (sound: Sound) => void;
    updateSound: SaveSoundSettings;
    setRecordingShortcutId: (soundId: string | null) => void;
    registerTile: RegisterTile;
    selectSound: (id: string, modifiers: SelectionModifiers) => void;
    toggleSoundSelection: (id: string, checked: boolean) => void;
    targetSoundForMenu: (id: string) => void;
    onCollectionKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
};

export const BoardControllerContext = createContext<BoardController | null>(null);

export function useBoardController(): BoardController {
  const value = use(BoardControllerContext);
  if (!value) throw new Error("Board parts require a board controller.");
  return value;
}
