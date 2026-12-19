import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { moveSelectionToGap } from '@lumacast/selection';
import type { StreamSource } from '@lumacast/stream-model';
import { fallbackSourceMoveSteps, reorderSourceSiblingsOnDrop } from '../source/source-order';
import { DRAG_THRESHOLD, isInteractiveTarget, locateSource, type SourceDragState, type SourceDropIndicator } from './sources-dock-model';

export interface UseSourceDragParams {
  sources: StreamSource[];
  selectedSourceIds: string[];
  renamingId: string | null;
  rowRefs: RefObject<Map<string, HTMLDivElement>>;
  onMoveSource: (sourceId: string, direction: -1 | 1) => void;
  onReorderSources?: (parentId: string | null, orderedIds: string[]) => void;
}

/** Pointer-drag reordering of Sources rows, plus Escape-to-cancel. Keyboard reordering lives in the dock's row key handler. */
export function useSourceDrag({ sources, selectedSourceIds, renamingId, rowRefs, onMoveSource, onReorderSources }: UseSourceDragParams) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<SourceDropIndicator | null>(null);
  const dragStateRef = useRef<SourceDragState | null>(null);
  const didDragRef = useRef(false);
  // Read by the window `pointerup` listener below, which is attached once per
  // `sources`/`onReorderSources`/`onMoveSource` change (not per drag frame) and
  // so can't close over a fresh `dropIndicator` from render (mirrors
  // scenes-dock.tsx's `dropIndexRef`).
  const dropIndicatorRef = useRef(dropIndicator);
  dropIndicatorRef.current = dropIndicator;

  /** Cancels an in-progress drag; returns whether there was one. */
  const cancelDrag = () => {
    if (!dragStateRef.current) return false;
    dragStateRef.current = null;
    setDragId(null);
    setDropIndicator(null);
    return true;
  };

  // Pointer-drag reordering, mirroring scenes-dock.tsx's drag implementation.
  // A drop is only valid among the dragged row's own siblings (same parent
  // group, or both top-level) — dragging across parents shows no indicator
  // and drops nowhere, per the dock's tree-reordering scope.
  useEffect(() => {
    function computeDisplayIndex(displayIds: string[], clientY: number): number {
      for (let index = 0; index < displayIds.length; index += 1) {
        const row = rowRefs.current.get(displayIds[index]!);
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) return index;
      }
      return displayIds.length;
    }

    function nearestRowId(clientY: number): string | null {
      let bestId: string | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const [id, row] of rowRefs.current) {
        const rect = row.getBoundingClientRect();
        const distance = Math.abs(clientY - (rect.top + rect.height / 2));
        if (distance < bestDistance) {
          bestDistance = distance;
          bestId = id;
        }
      }
      return bestId;
    }

    function handlePointerMove(event: PointerEvent) {
      const state = dragStateRef.current;
      if (!state) return;
      if (!state.active) {
        const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY);
        if (distance < DRAG_THRESHOLD) return;
        state.active = true;
        didDragRef.current = true;
        setDragId(state.id);
      }
      const nearestId = nearestRowId(event.clientY);
      const nearestParentId = nearestId ? (locateSource(sources, nearestId)?.parentId ?? null) : null;
      if (nearestId === null || nearestParentId !== state.parentId) {
        setDropIndicator(null);
        return;
      }
      setDropIndicator({ parentId: state.parentId, displayIndex: computeDisplayIndex(state.displayIds, event.clientY) });
    }

    function handlePointerUp() {
      const state = dragStateRef.current;
      if (state?.active) {
        const indicator = dropIndicatorRef.current;
        if (indicator && indicator.parentId === state.parentId) {
          let nextStorageIds: string[];
          if (state.movingIds.length > 1) {
            nextStorageIds = [...moveSelectionToGap(state.displayIds, new Set(state.movingIds), indicator.displayIndex)].reverse();
          } else {
            nextStorageIds = reorderSourceSiblingsOnDrop(state.storageIds, state.id, indicator.displayIndex);
          }
          if (nextStorageIds.join('|') !== state.storageIds.join('|')) {
            if (onReorderSources) {
              onReorderSources(state.parentId, nextStorageIds);
            } else {
              const steps = fallbackSourceMoveSteps(state.storageIds, nextStorageIds, state.id);
              if (steps) for (let i = 0; i < steps.steps; i += 1) onMoveSource(state.id, steps.direction);
            }
          }
        }
        setDropIndicator(null);
        // A click synthesized right after this pointerup (mouseup landing back
        // on the dragged row) must not also select it — swallow just that one.
        setTimeout(() => { didDragRef.current = false; }, 0);
      }
      dragStateRef.current = null;
      setDragId(null);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.isComposing && !event.repeat && dragStateRef.current) {
        event.preventDefault();
        dragStateRef.current = null;
        setDragId(null);
        setDropIndicator(null);
      }
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [sources, onReorderSources, onMoveSource, rowRefs]);

  const handleRowPointerDown = (event: ReactPointerEvent<HTMLDivElement>, source: StreamSource) => {
    if (event.button !== 0 || renamingId || isInteractiveTarget(event.target)) return;
    const location = locateSource(sources, source.id);
    if (!location) return;
    const storageIds = location.siblings.map((sibling) => sibling.id);
    dragStateRef.current = {
      id: source.id,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      parentId: location.parentId,
      storageIds,
      displayIds: [...storageIds].reverse(),
      movingIds: selectedSourceIds.includes(source.id)
        ? selectedSourceIds.filter((id) => storageIds.includes(id))
        : [source.id],
    };
  };

  return { dragId, dropIndicator, didDragRef, handleRowPointerDown, cancelDrag };
}
