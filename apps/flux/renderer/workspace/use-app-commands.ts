import { useEffect, useRef } from "react";
import type { Photo } from "@lumacast/photo-model";
import type { AppCommand } from "../../shared/app-command";
import type { DesktopAPI } from "../../shared/desktop-api";
import { isTextEntryTarget, resolveShortcut } from "../shortcuts";
import { useUi, type UiStore } from "../store/ui-store";
import type { Safe } from "./work";
import type { LibraryView } from "./use-library-view";
import type { useSelection } from "./use-selection";
import type { EditorActions } from "./use-editor-actions";
import type { LibraryActions } from "./use-library-actions";

interface Options {
  api: DesktopAPI;
  ui: UiStore;
  safe: Safe;
  busy: boolean;
  library: LibraryView;
  selection: ReturnType<typeof useSelection>;
  editor: EditorActions;
  libraryActions: LibraryActions;
}

/** Routes native-menu commands and global keyboard shortcuts to the app's workflows. */
export function useAppCommands(options: Options) {
  const view = useUi((s) => s.view);
  const latest = useRef(options);
  latest.current = options;

  const runCommand = (command: AppCommand) => {
    const { ui, safe, busy, library, selection, editor, libraryActions } = latest.current;
    const { photo, photos } = library;
    // The ids a rating or favourite key applies to: the active photo in the
    // editor; in the gallery the visible selection, else the focused photo.
    const keyTargets = (): Photo[] => {
      if (ui.get().view === "editor") return photo ? [photo] : [];
      const chosen = photos.filter((p) => library.selected.has(p.id));
      return chosen.length ? chosen : photo ? [photo] : [];
    };
    if (command === "select-all") selection.selectAllVisible();
    else if (command === "undo" || command === "redo") {
      if (isTextEntryTarget(document.activeElement)) document.execCommand(command);
      else if (busy) return;
      // In the Library, Undo walks back removals, ratings and favourites first; with none left, and
      // always in the editor, it undoes the active photo's last edit.
      else if (command === "undo" && ui.get().view === "gallery" && libraryActions.canUndoLibrary()) void libraryActions.undoLibraryAction();
      else void safe(() => editor.action(command));
    } else if (command === "next") editor.navigate(1);
    else if (command === "previous") editor.navigate(-1);
    else if (command === "toggle-clipping")
      ui.set((s) => {
        const both = s.clipping.shadows && s.clipping.highlights;
        return { clipping: { shadows: !both, highlights: !both } };
      });
    else if (command === "library") ui.set({ view: "gallery" });
    else if (command === "edit") {
      if (!photo) return;
      ui.set({ view: "editor" });
      if (ui.get().section === "jobs") ui.set({ section: "all" });
    } else if (command === "favorite") {
      const targets = keyTargets();
      const favorite = !targets.every((p) => p.favorite);
      void safe(() => libraryActions.updateMetadata(targets, { favorite }));
    } else if (command.startsWith("rate-")) {
      const rating = Number(command.slice(5));
      void safe(() => libraryActions.updateMetadata(keyTargets(), { rating }));
    } else if (command === "import-photos") {
      if (!busy) void safe(() => libraryActions.requestImport());
    } else if (command === "import-folder") {
      if (!busy) void safe(() => libraryActions.requestImport(true));
    } else if (command === "export") {
      const current = ui.get().selection;
      if (current.length) ui.set({ exportIds: [...current] });
    }
  };
  const commandRef = useRef(runCommand);
  commandRef.current = runCommand;

  useEffect(() => options.api.onMenuCommand((command) => commandRef.current(command)), [options.api]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const command = resolveShortcut(event, view);
      if (!command) return;
      if (command === "select-all") event.preventDefault();
      commandRef.current(command);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [view]);
}
