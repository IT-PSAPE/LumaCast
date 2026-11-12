// Selection, tool, inspector tab and timeline view.
import { resolveSelection } from '@lumacast/selection';
import { timelineEndMs } from '../../utils/timeline-end';
import type { ChordStoreImpl, SliceContext } from '../internal';

const MIN_ZOOM_PX_PER_SEC = 2;
const MAX_ZOOM_PX_PER_SEC = 4000;

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM_PX_PER_SEC, Math.max(MIN_ZOOM_PX_PER_SEC, zoom));
}

type ViewSlice = Pick<ChordStoreImpl,
  | 'selection' | 'selectionAnchorId' | 'tool' | 'tapIndex' | 'tapOrder' | 'inspectorTab' | 'timeline'
  | 'select' | 'selectFromInteraction' | 'clearSelection' | 'setTool' | 'setInspectorTab' | 'setTimelineView' | 'zoomBy' | 'zoomToFit'>;

export function createViewSlice({ get, set }: SliceContext): ViewSlice {
  return {
    selection: [],
    selectionAnchorId: null,
    tool: 'select',
    tapIndex: null,
    tapOrder: null,
    inspectorTab: 'cue',
    timeline: { zoom: 80, scrollMs: 0, viewportWidth: 0 },

    // ── Selection, tools, view ──────────────────────────────────────
    select: (ids, mode = 'replace') => {
      set((state) => {
        if (mode === 'replace') {
          const selection = [...ids];
          return { selection, selectionAnchorId: selection.at(-1) ?? null };
        }
        if (mode === 'add') {
          const selection = Array.from(new Set([...state.selection, ...ids]));
          return {
            selection,
            selectionAnchorId: state.selectionAnchorId && selection.includes(state.selectionAnchorId)
              ? state.selectionAnchorId
              : selection.at(-1) ?? null,
          };
        }
        const next = new Set(state.selection);
        for (const id of ids) {
          if (next.has(id)) next.delete(id);
          else next.add(id);
        }
        const selection = Array.from(next);
        return {
          selection,
          selectionAnchorId: state.selectionAnchorId && selection.includes(state.selectionAnchorId)
            ? state.selectionAnchorId
            : selection.at(-1) ?? null,
        };
      });
    },

    selectFromInteraction: (orderedIds, clickedId, modifiers = {}) => {
      let selectedIds: string[] = [];
      set((state) => {
        const resolved = resolveSelection(orderedIds, state.selection, state.selectionAnchorId, clickedId, modifiers);
        selectedIds = resolved.selectedIds;
        return { selection: resolved.selectedIds, selectionAnchorId: resolved.anchorId };
      });
      return selectedIds;
    },

    clearSelection: () => set({ selection: [], selectionAnchorId: null }),

    setTool: (tool) =>
      set({
        tool,
        tapIndex: tool === 'tap' ? 0 : null,
        tapOrder: tool === 'tap' ? get().document.project.cues.map((cue) => cue.id) : null,
      }),

    setInspectorTab: (tab) => set({ inspectorTab: tab }),

    setTimelineView: (patch) => set((state) => ({ timeline: { ...state.timeline, ...patch } })),

    zoomBy: (factor, anchorMs) => {
      const state = get();
      const anchor = anchorMs ?? state.playback.timeMs;
      const oldZoom = state.timeline.zoom;
      const newZoom = clampZoom(oldZoom * factor);
      const anchorPx = ((anchor - state.timeline.scrollMs) / 1000) * oldZoom;
      const newScrollMs = anchor - (anchorPx / newZoom) * 1000;
      set({ timeline: { ...state.timeline, zoom: newZoom, scrollMs: Math.max(0, newScrollMs) } });
    },

    zoomToFit: () => {
      const state = get();
      const end = Math.max(0, timelineEndMs(state.document.project));
      const viewport = state.timeline.viewportWidth;
      if (end <= 0 || viewport <= 0) {
        set({ timeline: { ...state.timeline, scrollMs: 0 } });
        return;
      }
      set({ timeline: { ...state.timeline, zoom: clampZoom((viewport / end) * 1000), scrollMs: 0 } });
    },
  };
}
