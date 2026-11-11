import { useCallback, useEffect, useRef } from "react";
import { resolveSelection } from "@lumacast/selection";
import type { AppState } from "@lumacast/photo-model";
import type { DesktopAPI } from "../../shared/desktop-api";
import type { UiStore } from "../store/ui-store";
import type { Safe } from "./work";

type SelectEvent = { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => b[index] === id);

interface Options {
  api: DesktopAPI;
  ui: UiStore;
  safe: Safe;
  /** Selection as last reported by the catalog (changes from agents arrive here). */
  catalogSelection: string[];
  visibleIds: string[];
  selectableIds: string[];
  refresh: () => Promise<AppState>;
  getSnapshot: () => AppState | null;
}

/**
 * Selection is session state. The UI store is authoritative while the app is
 * running; each change is sent to main as one small command (kept in memory
 * and written lazily there) and does not refresh the catalog. Catalog-reported
 * selection is adopted only when no local change is still in flight.
 */
export function useSelection(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const anchor = useRef<string | null>(null);
  const expected = useRef<string[] | null>(null);
  const intent = useRef(0);
  const { ui } = options;

  useEffect(() => {
    const reported = options.catalogSelection;
    const pending = expected.current;
    const matches = pending !== null && sameIds(pending, reported);
    if (pending !== null && !matches) return;
    if (!matches && !sameIds(reported, ui.get().selection)) anchor.current = null;
    else if (matches) expected.current = null;
    ui.set({ selection: reported });
  }, [options.catalogSelection, ui]);

  const persistSelection = useCallback(
    (ids: string[], anchorId: string | null = null) => {
      const { api, safe, refresh, getSnapshot } = latest.current;
      const next = [...ids];
      const mine = ++intent.current;
      ui.set({ selection: next });
      anchor.current = anchorId;
      expected.current = next;
      return safe(async () => {
        try {
          await api.command("set_selection", { ids: next });
        } catch (error) {
          if (mine === intent.current) {
            await refresh().catch(() => {});
            const snapshot = getSnapshot();
            if (mine === intent.current && snapshot) {
              ui.set({ selection: snapshot.selection });
              anchor.current = null;
              expected.current = null;
            }
          }
          throw error;
        }
        if (mine === intent.current) expected.current = null;
      });
    },
    [ui],
  );

  const select = useCallback(
    (photoId: string, event: SelectEvent = {}) => {
      const { visibleIds, selectableIds } = latest.current;
      const result = resolveSelection(visibleIds, ui.get().selection, anchor.current, photoId, event, selectableIds);
      void persistSelection(result.selectedIds, result.anchorId);
      if (!(event.shiftKey || event.metaKey || event.ctrlKey)) ui.set({ activeId: photoId });
    },
    [persistSelection, ui],
  );

  const selectAllVisible = useCallback(() => {
    const { visibleIds, selectableIds } = latest.current;
    const visible = new Set(visibleIds);
    const current = new Set(ui.get().selection);
    const hidden = selectableIds.filter((id) => !visible.has(id) && current.has(id));
    void persistSelection([...visibleIds, ...hidden], visibleIds[0] ?? null);
  }, [persistSelection, ui]);

  /** Drops removed photos from the selection after the catalog removed them. */
  const forget = useCallback(
    (removed: Set<string>) => {
      ui.set((s) => ({ selection: s.selection.filter((id) => !removed.has(id)) }));
      anchor.current = null;
      expected.current = null;
    },
    [ui],
  );

  return { persistSelection, select, selectAllVisible, forget };
}
