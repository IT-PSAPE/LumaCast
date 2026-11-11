import { useMemo } from "react";
import type { AppState } from "@lumacast/photo-model";
import { useUi } from "../store/ui-store";
import { recipeForPhoto } from "../photo-draft";

/** Derived, memoised views of the catalog for the current filters and selection. */
export function useLibraryView(state: AppState) {
  const section = useUi((s) => s.section);
  const query = useUi((s) => s.query);
  const sort = useUi((s) => s.sort);
  const minRating = useUi((s) => s.minRating);
  const selection = useUi((s) => s.selection);
  const activeId = useUi((s) => s.activeId);
  const draft = useUi((s) => s.draft);

  const photosById = useMemo(() => new Map(state.photos.map((p) => [p.id, p])), [state.photos]);
  const photo = activeId ? photosById.get(activeId) : undefined;
  const recipe = recipeForPhoto(photo, draft);
  const photos = useMemo(
    () =>
      state.photos
        .filter(
          (p) =>
            (section === "all" ||
              section === "jobs" ||
              (section === "favorites" ? p.favorite : p.folder === section)) &&
            p.name.toLowerCase().includes(query.toLowerCase()) &&
            p.rating >= minRating,
        )
        .sort((a, b) =>
          sort === "name"
            ? a.name.localeCompare(b.name)
            : sort === "rating"
              ? b.rating - a.rating
              : b.modifiedAt.localeCompare(a.modifiedAt),
        ),
    [state.photos, query, sort, section, minRating],
  );
  const folders = useMemo(() => [...new Set(state.photos.map((p) => p.folder))].sort(), [state.photos]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const visibleIds = useMemo(() => photos.map((p) => p.id), [photos]);
  const selectedVisibleIds = useMemo(() => photos.filter((p) => selected.has(p.id)).map((p) => p.id), [photos, selected]);
  const selectableIds = useMemo(() => state.photos.map((p) => p.id), [state.photos]);
  const activeIndex = photos.findIndex((p) => p.id === activeId);

  return {
    photosById,
    photo,
    recipe,
    photos,
    folders,
    selection,
    selected,
    visibleIds,
    selectedVisibleIds,
    selectableIds,
    activeIndex,
  };
}
export type LibraryView = ReturnType<typeof useLibraryView>;
