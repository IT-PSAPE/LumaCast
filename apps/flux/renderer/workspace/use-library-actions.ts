import { useCallback, useRef, type KeyboardEvent } from "react";
import { resolveActionIds } from "@lumacast/selection";
import type { Photo } from "@lumacast/photo-model";
import { useConfirm, useToast } from "@lumacast/ui";
import type { DesktopAPI } from "../../shared/desktop-api";
import type { PhotoCommand } from "../../shared/photo-command";
import { isTypingTarget } from "../shortcuts";
import type { UiStore } from "../store/ui-store";
import { beginWork, endWork, type Safe } from "./work";
import type { LibraryView } from "./use-library-view";
import type { useSelection } from "./use-selection";

const REMOVAL_TOAST_ID = "flux-library-removal";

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
        ui.set({ activeId: result.imported[0] });
        await selection.persistSelection(result.imported, result.imported[0] ?? null);
        ui.set({ section: "all", query: "", minRating: 0 });
      }
      ui.set({
        notice: `${result.imported.length} photo(s) imported.${result.errors.length ? " " + result.errors.map((e) => `${e.path.split("/").pop()}: ${e.message}`).join("\n") : ""}`,
      });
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

  const updateMetadata = async (targets: Photo[], patch: { rating?: number; favorite?: boolean }) => {
    if (!targets.length || metadataPending.current) return;
    metadataPending.current = true;
    beginWork(ui);
    try {
      await run("update_photos_metadata", { ids: targets.map((p) => p.id), ...patch });
    } finally {
      metadataPending.current = false;
      endWork(ui);
    }
  };

  /** Removal keeps the photos' edits in the service for the session; this toast restores them. */
  const offerUndo = (ids: string[]) => {
    toast({
      id: REMOVAL_TOAST_ID,
      title: `${ids.length} photo${ids.length === 1 ? "" : "s"} removed from the library`,
      description: "Original files were not deleted.",
      tone: "info",
      duration: 15_000,
      action: {
        label: "Undo",
        onClick: () => {
          dismiss(REMOVAL_TOAST_ID);
          void safe(async () => {
            const restored = await run("restore_photos_to_library", { ids });
            ui.set({ section: "all", query: "", minRating: 0, activeId: restored[0] });
            await selection.persistSelection(restored, restored[0] ?? null);
          });
        },
      },
    });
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
      description: "This removes the photos and their saved edits from Flux. Original files on disk are not deleted. You can undo it right after.",
      confirmLabel: "Remove from library",
      tone: "danger",
    });
    if (!approved) return;
    const removed = new Set(ids);
    beginWork(ui);
    try {
      await run("remove_photos_from_library", { ids });
      selection.forget(removed);
      const { activeId, view } = ui.get();
      if (activeId && removed.has(activeId)) {
        ui.set({ activeId: library.photos.find((p) => !removed.has(p.id))?.id });
        if (view === "editor") ui.set({ view: "gallery" });
      }
      offerUndo(ids);
    } catch (error) {
      ui.set({ notice: (error as Error).message });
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

  return { importPaths, requestImport, updateMetadata, removePhotosFromLibrary, onCollectionKeyDown, safe };
}
export type LibraryActions = ReturnType<typeof useLibraryActions>;
