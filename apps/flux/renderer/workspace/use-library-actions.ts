import { useCallback, useRef, type KeyboardEvent } from "react";
import { resolveActionIds } from "@lumacast/selection";
import type { Photo } from "@lumacast/photo-model";
import { useConfirm, useToast } from "@lumacast/ui";
import type { DesktopAPI } from "../../shared/desktop-api";
import type { PhotoCommand } from "../../shared/photo-command";
import { isTypingTarget, primaryShortcutLabel } from "../shortcuts";
import type { UiStore } from "../store/ui-store";
import { beginWork, endWork, notify, reportError, type Safe } from "./work";
import type { LibraryView } from "./use-library-view";
import type { useSelection } from "./use-selection";

const REMOVAL_TOAST_ID = "flux-library-removal";
/** How many library actions Undo can walk back through in a session. */
const MAX_LIBRARY_UNDO = 50;

/** One undoable library action (removal, rating, favourite), newest last. */
interface LibraryUndoEntry {
  undo: () => Promise<void>;
  /** For a removal: the photos it took out, so restoring them by any route retires the entry. */
  removalIds?: string[];
}

type MetadataPatch = { rating?: number; favorite?: boolean };

interface Options {
  api: DesktopAPI;
  ui: UiStore;
  safe: Safe;
  run: PhotoCommand;
  library: LibraryView;
  selection: ReturnType<typeof useSelection>;
  names: ReadonlyMap<string, string>;
}

/** Import, metadata and removal workflows, plus the gallery/filmstrip keyboard model. */
export function useLibraryActions({ api, ui, safe, run, library, selection, names }: Options) {
  const confirm = useConfirm();
  const { toast, dismiss } = useToast();
  const importPending = useRef(false);
  const metadataPending = useRef(false);
  // Library Undo (Cmd/Ctrl+Z in the Library view) walks back remove / rating / favourite, newest first.
  // Edits keep their own per-photo history in the catalog; this stack never duplicates it.
  const undoStack = useRef<LibraryUndoEntry[]>([]);
  const pushUndo = (entry: LibraryUndoEntry) => {
    undoStack.current = [...undoStack.current, entry].slice(-MAX_LIBRARY_UNDO);
  };

  const performImport = async (getPaths: () => Promise<string[]>) => {
    if (importPending.current) return;
    importPending.current = true;
    beginWork(ui);
    let poll: ReturnType<typeof setInterval> | undefined;
    try {
      const paths = await getPaths();
      if (!paths.length) return;
      // Inspecting originals dominates import time; report it per file. Polled
      // through `api` (not `run`) so it never triggers a catalog refresh.
      poll = setInterval(() => {
        api.command("import_progress").then((importProgress) => { if (poll) ui.set({ importProgress }); }, () => {});
      }, 250);
      const result = await run("import_photos", { paths });
      if (result.imported.length) {
        // Importing leaves the selection alone (selecting everything just imported would make the
        // next Delete or rating key act on all of it); it shows the new photos and focuses the first.
        ui.set({ activeId: result.imported[0], focusPhotoId: result.imported[0], section: "all", query: "", minRating: 0 });
      }
      notify(
        ui,
        `${result.imported.length} photo(s) imported.${result.errors.length ? " " + result.errors.map((e) => `${e.path.split("/").pop()}: ${e.message}`).join("\n") : ""}`,
        result.errors.length ? "warning" : "success",
      );
    } finally {
      clearInterval(poll);
      poll = undefined;
      ui.set({ importProgress: null });
      importPending.current = false;
      endWork(ui);
    }
  };
  const importPaths = (paths: string[]) => performImport(async () => paths);
  const requestImport = (folder = false) => performImport(() => api.chooseImport(folder));

  const updateMetadata = async (targets: Photo[], patch: MetadataPatch, options: { record?: boolean } = {}) => {
    if (!targets.length || metadataPending.current) return;
    metadataPending.current = true;
    beginWork(ui);
    try {
      const before = targets.map((p) => ({ id: p.id, rating: p.rating, favorite: p.favorite }));
      await run("update_photos_metadata", { ids: targets.map((p) => p.id), ...patch });
      const changed = before.filter((p) => ("rating" in patch && p.rating !== patch.rating) || ("favorite" in patch && p.favorite !== patch.favorite));
      if (options.record !== false && changed.length) {
        pushUndo({
          undo: async () => {
            // Photos that shared an earlier value are restored together, one command per distinct value.
            const groups = new Map<string, { ids: string[]; patch: MetadataPatch }>();
            for (const p of changed) {
              const restore: MetadataPatch = {};
              if ("rating" in patch) restore.rating = p.rating;
              if ("favorite" in patch) restore.favorite = p.favorite;
              const group = groups.get(JSON.stringify(restore)) ?? { ids: [], patch: restore };
              group.ids.push(p.id);
              groups.set(JSON.stringify(restore), group);
            }
            for (const group of groups.values()) await run("update_photos_metadata", { ids: group.ids, ...group.patch });
          },
        });
      }
    } finally {
      metadataPending.current = false;
      endWork(ui);
    }
  };

  /** Puts removed photos (with their edits) back; the same path serves Undo, the toast and Recently removed. */
  const restorePhotos = async (ids: string[]) => {
    dismiss(REMOVAL_TOAST_ID);
    beginWork(ui);
    try {
      const restored = await run("restore_photos_to_library", { ids });
      undoStack.current = undoStack.current.filter((entry) => !entry.removalIds?.some((id) => ids.includes(id)));
      ui.set({ section: "all", query: "", minRating: 0, activeId: restored[0], focusPhotoId: restored[0] });
      await selection.persistSelection(restored, restored[0] ?? null);
    } finally {
      endWork(ui);
    }
  };

  /** Removal keeps the photos' edits in the catalog for 30 days; the toast and Cmd/Ctrl+Z restore them. */
  const offerUndo = (ids: string[]) => {
    toast({
      id: REMOVAL_TOAST_ID,
      title: `${ids.length} photo${ids.length === 1 ? "" : "s"} removed from the library`,
      description: `Original files were not deleted. Undo with ${primaryShortcutLabel(api.platform, "Z")}.`,
      tone: "info",
      duration: 15_000,
      action: { label: "Undo", onClick: () => void safe(() => restorePhotos(ids)) },
    });
  };

  /** Undoes the most recent library action. Resolves false when there is nothing to undo. */
  const undoLibraryAction = async (): Promise<boolean> => {
    const entry = undoStack.current.at(-1);
    if (!entry) return false;
    beginWork(ui);
    try {
      await entry.undo();
      undoStack.current = undoStack.current.filter((candidate) => candidate !== entry);
      return true;
    } catch (error) {
      reportError(ui, error);
      return false;
    } finally {
      endWork(ui);
    }
  };

  const removePhotosFromLibrary = async (requestedIds?: string[]) => {
    const { visibleIds, selectedVisibleIds, selectableIds } = library;
    const current = ui.get();
    const selectedTargets = selectedVisibleIds.length
      ? resolveActionIds(visibleIds, current.selection, selectedVisibleIds[0], selectableIds)
      : [];
    const available = new Set(selectableIds);
    const ids = [...new Set(requestedIds ?? selectedTargets)].filter((id) => available.has(id));
    if (!ids.length) return;
    const approved = await confirm({
      title:
        ids.length === 1
          ? `Remove "${names.get(ids[0]!) ?? "photo"}" from the library?`
          : `Remove ${ids.length} photos from the library?`,
      description: `This removes the photos and their saved edits from Flux. Original files on disk are not deleted. Undo with ${primaryShortcutLabel(api.platform, "Z")}, or restore them from Recently removed for 30 days.`,
      confirmLabel: "Remove from library",
      tone: "danger",
    });
    if (!approved) return;
    const removed = new Set(ids);
    beginWork(ui);
    try {
      await run("remove_photos_from_library", { ids });
      pushUndo({ undo: () => restorePhotos(ids), removalIds: ids });
      selection.forget(removed);
      const { activeId, view } = ui.get();
      if (activeId && removed.has(activeId)) {
        ui.set({ activeId: library.photos.find((p) => !removed.has(p.id))?.id });
        if (view === "editor") ui.set({ view: "gallery" });
      }
      offerUndo(ids);
    } catch (error) {
      reportError(ui, error);
    } finally {
      endWork(ui);
    }
  };

  const handleCollectionKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(event.target)) return;
    const { visibleIds, selectedVisibleIds, selectableIds } = library;
    const primary = event.metaKey || event.ctrlKey;
    if (primary && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
      event.preventDefault();
      event.stopPropagation();
      selection.selectAllVisible();
      return;
    }
    if (event.key === "Escape" && ui.get().selection.length) {
      event.preventDefault();
      event.stopPropagation();
      void selection.persistSelection([], null);
      return;
    }
    if (event.key === "Delete" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const target = event.target instanceof Element ? event.target : null;
      const clickedId = target?.closest<HTMLElement>("[data-photo-id]")?.dataset.photoId;
      const current = ui.get().selection;
      const targets = clickedId
        ? resolveActionIds(visibleIds, current, clickedId, selectableIds)
        : selectedVisibleIds.length
          ? resolveActionIds(visibleIds, current, selectedVisibleIds[0], selectableIds)
          : [];
      if (targets.length) {
        event.preventDefault();
        event.stopPropagation();
        void removePhotosFromLibrary(targets);
      }
    }
  };

  // Stable identity so the memoised filmstrip is not re-rendered by every keystroke handler change.
  const keyDown = useRef(handleCollectionKeyDown);
  keyDown.current = handleCollectionKeyDown;
  const onCollectionKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => keyDown.current(event), []);

  return {
    importPaths,
    requestImport,
    updateMetadata,
    removePhotosFromLibrary,
    restorePhotos,
    undoLibraryAction,
    canUndoLibrary: () => undoStack.current.length > 0,
    onCollectionKeyDown,
    safe,
  };
}
export type LibraryActions = ReturnType<typeof useLibraryActions>;
