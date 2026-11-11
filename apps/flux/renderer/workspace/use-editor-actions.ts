import { useEffect, useRef } from "react";
import { adjustmentControls, type Recipe } from "@lumacast/photo-model";
import type { DesktopAPI } from "../../shared/desktop-api";
import type { PhotoCommand } from "../../shared/photo-command";
import { useUi, type UiStore } from "../store/ui-store";
import { beginWork, endWork } from "./work";
import type { LibraryView } from "./use-library-view";
import type { useSelection } from "./use-selection";

interface Options {
  api: DesktopAPI;
  ui: UiStore;
  run: PhotoCommand;
  refresh: () => Promise<unknown>;
  library: LibraryView;
  selection: ReturnType<typeof useSelection>;
}

/** Stable identity of the recipe fields that invalidate a crop aspect lock. */
function geometryKey(recipe: Recipe | undefined): string {
  if (!recipe) return "";
  const lens = recipe.lensProfile;
  return [
    recipe.rotation,
    recipe.straighten,
    recipe.flipX,
    recipe.flipY,
    lens ? `${lens.id}@${lens.revision}` : "",
    recipe.lensDistortion,
    recipe.lensRed,
    recipe.lensBlue,
  ].join("|");
}

/** The editing workflow: draft recipe, commits, auto/relink/copy/paste/sync/history actions, navigation. */
export function useEditorActions({ api, ui, run, refresh, library, selection }: Options) {
  const { photo, photosById, photos, activeIndex } = library;
  const relinkPending = useRef(false);
  const activeId = useUi((s) => s.activeId);

  const photoGeometryKey = geometryKey(photo?.recipe);
  useEffect(() => {
    ui.set({ aspect: "free" });
  }, [ui, activeId, photoGeometryKey]);
  useEffect(() => {
    ui.set((s) =>
      s.draft && (s.draft.photoId !== s.activeId || s.draft.revision !== photo?.revision) ? { draft: null } : {},
    );
  }, [ui, activeId, photo?.revision]);

  const clearDraft = (photoId: string) =>
    ui.set((s) => (s.draft?.photoId === photoId ? { draft: null } : {}));

  const commit = async (patch: Partial<Recipe>, revision = photo?.revision, photoId = photo?.id) => {
    if (!photoId || revision === undefined || photoId !== ui.get().activeId) return;
    beginWork(ui);
    try {
      await run("apply_edits", { id: photoId, expectedRevision: revision, patch });
    } catch (e) {
      ui.set({ notice: (e as Error).message });
      await refresh().catch(() => {});
    } finally {
      clearDraft(photoId);
      endWork(ui);
    }
  };

  const updateDraft = (next: Recipe | null, photoId = photo?.id, revision = photo?.revision) => {
    if (!photoId || revision === undefined) return;
    if (next) ui.set({ draft: { photoId, revision, recipe: next } });
    else
      ui.set((s) =>
        s.draft?.photoId === photoId && s.draft.revision === revision ? { draft: null } : {},
      );
  };

  const action = async (name: string) => {
    if (!photo) return;
    if (name === "auto_adjust" || name === "auto_lens_correction") {
      beginWork(ui);
      try {
        const result = await run(name, { id: photo.id, expectedRevision: photo.revision });
        ui.set({
          notice: [
            "message" in result ? result.message : "Auto light adjustments applied. Review the result with Compare.",
            ...result.warnings,
          ].join(" "),
        });
      } finally {
        clearDraft(photo.id);
        endWork(ui);
      }
      return;
    }
    if (name === "relink") {
      if (relinkPending.current) return;
      relinkPending.current = true;
      beginWork(ui);
      try {
        const file = await api.chooseRelink();
        if (file) await run("relink", { id: photo.id, path: file });
      } finally {
        relinkPending.current = false;
        endWork(ui);
      }
      return;
    }
    const colors = Object.fromEntries(
      adjustmentControls.filter((c) => c[5] !== "Lens correction").map(([key]) => [key, photo.recipe[key]]),
    );
    if (name === "copy") {
      ui.set({
        clipboard: colors,
        notice: "Adjustments copied. Crop, rotation, and lens correction stay with each photo.",
      });
      return;
    }
    if (name === "paste") {
      const clipboard = ui.get().clipboard;
      if (clipboard) await commit(clipboard);
      return;
    }
    if (name === "sync") {
      const ids = ui.get().selection.filter((id) => id !== photo.id);
      if (!ids.length) {
        ui.set({ notice: "Select more than one photo to apply these adjustments." });
        return;
      }
      beginWork(ui);
      try {
        await run("apply_batch_edits", {
          edits: ids.map((id) => ({ id, expectedRevision: photosById.get(id)!.revision, patch: colors })),
        });
        ui.set({ notice: `Adjustments applied to ${ids.length} photo(s).` });
      } finally {
        endWork(ui);
      }
      return;
    }
    if (name !== "undo" && name !== "redo" && name !== "reset_edits") {
      throw new Error(`UNKNOWN_COMMAND: ${name}`);
    }
    beginWork(ui);
    try {
      await run(name, { id: photo.id, expectedRevision: photo.revision });
    } finally {
      endWork(ui);
    }
  };

  const navigate = (direction: number) => {
    const next = photos[Math.max(0, Math.min(photos.length - 1, activeIndex + direction))];
    if (next) selection.select(next.id);
  };

  return { commit, updateDraft, action, navigate };
}
export type EditorActions = ReturnType<typeof useEditorActions>;
