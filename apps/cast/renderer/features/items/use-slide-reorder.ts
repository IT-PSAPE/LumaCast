import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { Slide } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { useSortableOrder, type SortableOrderCommit, type SortableOrderResult } from '@renderer/components/layout/sortable-list';

const slideId = (slide: Slide) => slide.id;

export const outlineRowId = (row: { slide: Slide }) => row.slide.id;

/** Keep generated blanks at the edges while dragging or moving slides by keyboard. */
export function useSlideReorderTargets(slides: Slide[], dnd: SortableOrderResult<Slide>['dnd']) {
  const source = useMemo(() => slides.map((slide) => ({ id: slide.id, generated: Boolean(slide.runtimeBlank) })), [slides]);
  const generatedIds = useMemo(() => new Set(source.filter((slide) => slide.generated).map((slide) => slide.id)), [source]);
  const latestRef = useRef({ source, generatedIds, dnd });
  latestRef.current = { source, generatedIds, dnd };
  const dragSourceRef = useRef<typeof source | null>(null);
  const { onDragCancel } = dnd;

  // A changed slide sequence can move a generated edge while the sensor is
  // still holding indices from the original sequence. Discard that gesture.
  useLayoutEffect(() => {
    const previous = dragSourceRef.current;
    if (!previous) return;
    if (previous.length === source.length && previous.every((slide, index) => (
      slide.id === source[index].id && slide.generated === source[index].generated
    ))) return;
    dragSourceRef.current = null;
    onDragCancel();
  }, [source, onDragCancel]);

  return useMemo(() => ({
    ...dnd,
    onDragStart: (event: Parameters<typeof dnd.onDragStart>[0]) => {
      const current = latestRef.current;
      if (current.generatedIds.has(String(event.active.id))) return;
      dragSourceRef.current = current.source;
      current.dnd.onDragStart(event);
    },
    onKeyboardMoveToIndex: (index: number) => {
      const current = latestRef.current;
      const target = current.dnd.ids[index];
      if (dragSourceRef.current && target && !current.generatedIds.has(target)) {
        current.dnd.onKeyboardMoveToIndex(index, (id) => !current.generatedIds.has(id));
      }
    },
    onDragEnd: (event: Parameters<typeof dnd.onDragEnd>[0]) => {
      const { dnd, generatedIds } = latestRef.current;
      const activeId = String(event.active.id);
      if (!dragSourceRef.current || generatedIds.has(activeId)) {
        dnd.onDragCancel();
        return;
      }
      dragSourceRef.current = null;
      if (!event.over || !generatedIds.has(String(event.over.id))) {
        dnd.onDragEnd(event);
        return;
      }

      // A blank can still be reported by a droppable container. Resolve it
      // to the nearest authored slide towards the dragged slide.
      const activeIndex = dnd.ids.indexOf(activeId);
      let targetIndex = dnd.ids.indexOf(String(event.over.id));
      if (activeIndex < 0 || targetIndex < 0) {
        dnd.onDragCancel();
        return;
      }
      const step = targetIndex > activeIndex ? -1 : 1;
      while (targetIndex !== activeIndex && generatedIds.has(dnd.ids[targetIndex])) targetIndex += step;
      dnd.onDragEnd({ ...event, over: { ...event.over, id: dnd.ids[targetIndex] } });
    },
    onDragCancel: () => {
      dragSourceRef.current = null;
      latestRef.current.dnd.onDragCancel();
    },
  }), [dnd]);
}

/**
 * `reorderSlide` already ignores an out-of-range or unchanged target and
 * rejects when the slide is gone (#214) — that rejection is what reverts the
 * optimistic order, so it is deliberately not swallowed here.
 */
export function moveSlideIdsAsBlock(orderedIds: Id[], movedIds: Id[], direction: 'up' | 'down'): Id[] {
  const moving = new Set(movedIds);
  const selected = orderedIds.filter((id) => moving.has(id));
  if (selected.length === 0) return orderedIds;

  const remaining = orderedIds.filter((id) => !moving.has(id));
  const firstIndex = orderedIds.findIndex((id) => moving.has(id));
  const insertIndex = direction === 'up'
    ? Math.max(0, firstIndex - 1)
    : Math.min(remaining.length, firstIndex + 1);
  return [
    ...remaining.slice(0, insertIndex),
    ...selected,
    ...remaining.slice(insertIndex),
  ];
}

/** Persist just the moved slides in an order that yields the complete target order. */
export async function persistSlideReorder(
  change: Pick<SortableOrderCommit, 'orderedIds' | 'movedIds' | 'previousIds'>,
  previousIds: Id[],
  reorderSlide: (slideId: Id, newOrder: number) => Promise<void>,
  currentSlideId: Id | null,
  setCurrentSlideIndex: (index: number) => void,
): Promise<void> {
  const sourceIds = change.previousIds ?? previousIds;
  const targetIndex = new Map(change.orderedIds.map((id, index) => [id, index]));
  const sourceIndex = new Map(sourceIds.map((id, index) => [id, index]));
  const moved = change.movedIds.filter((id) => targetIndex.has(id) && sourceIndex.has(id));
  const movingUp = moved
    .filter((id) => targetIndex.get(id)! < sourceIndex.get(id)!)
    .sort((left, right) => sourceIndex.get(left)! - sourceIndex.get(right)!);
  const movingDown = moved
    .filter((id) => targetIndex.get(id)! > sourceIndex.get(id)!)
    .sort((left, right) => sourceIndex.get(right)! - sourceIndex.get(left)!);

  // Process leftward moves in source order before rightward moves in reverse
  // source order. A selected block can shift some members in opposite
  // directions (and leave others at the same index).
  for (const id of [...movingUp, ...movingDown]) {
    await reorderSlide(id, targetIndex.get(id)!);
  }

  if (currentSlideId) {
    const nextIndex = targetIndex.get(currentSlideId);
    if (nextIndex !== undefined) setCurrentSlideIndex(nextIndex);
  }
}

export function useSlideReorderCommit(
  sourceIds: Id[],
  reorderSlide: (slideId: Id, newOrder: number) => Promise<void>,
  currentSlideId: Id | null,
  setCurrentSlideIndex: (index: number) => void,
) {
  return useCallback((change: SortableOrderCommit) => (
    persistSlideReorder(change, change.previousIds ?? sourceIds, reorderSlide, currentSlideId, setCurrentSlideIndex)
  ), [currentSlideId, reorderSlide, setCurrentSlideIndex, sourceIds]);
}

export function useSlideReorder(
  slides: Slide[],
  reorderSlide: (slideId: Id, newOrder: number) => Promise<void>,
  selectedIds?: ReadonlySet<Id>,
  currentSlideId: Id | null = null,
  setCurrentSlideIndex: (index: number) => void = () => undefined,
) {
  const ids = useMemo(() => slides.map(slideId), [slides]);
  const commit = useCallback((change: SortableOrderCommit) => (
    persistSlideReorder(change, change.previousIds ?? ids, reorderSlide, currentSlideId, setCurrentSlideIndex)
  ), [currentSlideId, ids, reorderSlide, setCurrentSlideIndex]);
  return useSortableOrder({ items: slides, getId: slideId, commit, selectedIds });
}
