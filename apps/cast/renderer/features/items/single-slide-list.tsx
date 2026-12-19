import { useCallback, useMemo, useRef } from 'react';
import { useSlides } from '../../contexts/slide-context';
import { useThumbnailScene } from '../../contexts/canvas/canvas-context';
import { useOutlineView } from './use-slide-list-view';
import { SortableList, useSortableOrder, VIRTUALIZED_SORTABLE_MEASURING } from '@renderer/components/layout/sortable-list';
import { EmptyState, ScrollArea } from '@lumacast/ui';
import { SlideOutlineRow } from './slide-list-row-body';
import { SortableSlideOutlineRow } from './sortable-slide-outline-row';
import { outlineRowId, useSlideReorderCommit, useSlideReorderTargets } from './use-slide-reorder';
import { VirtualizedList } from '@renderer/components/layout/virtualized-list';
import { useNavigation } from '../../contexts/navigation-context';
import { useSlideListSelection } from './use-slide-list-selection';
import type { SlideBrowserIntegrations } from './slide-browser-integrations';
import { useFocusedMenuActions } from '../../utils/focused-menu-actions';

export function SingleSlideList({ integrations }: { integrations: SlideBrowserIntegrations }) {
  const { rows: persistedRows, currentSlideIndex, selectSlide, openSlide } = useOutlineView();
  const { reorderSlide, setCurrentSlideIndex, duplicateSlide, deleteSlide } = useSlides();
  const { currentItemRef } = useNavigation();
  const getThumbnailScene = useThumbnailScene();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const menuRootRef = useMemo(() => ({
    get current() { return viewportRef.current?.closest<HTMLElement>('[data-shortcut-panel="slide-browser"]') ?? viewportRef.current; },
  }), []);
  const virtualScrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const getScrollElement = useCallback(() => viewportRef.current, []);
  const scrollToIndex = useCallback((index: number) => {
    virtualScrollToIndexRef.current?.(index);
  }, []);
  const slides = useMemo(() => persistedRows.map((row) => row.slide), [persistedRows]);
  const { slideIds, selection, handleSelectionKeys, selectedIds, menuActions } = useSlideListSelection({
    slides,
    currentSlideIndex,
    scopeKey: currentItemRef ? `${currentItemRef.type}:${currentItemRef.id}` : null,
    duplicateSlide,
    deleteSlide,
  });
  useFocusedMenuActions(menuRootRef, menuActions,
    (target) => target === menuRootRef.current || Boolean(viewportRef.current?.contains(target)));
  const currentSlideId = persistedRows[currentSlideIndex]?.slide.id ?? null;
  const { items: rows, dnd: sortableDnd } = useSortableOrder({
    items: persistedRows,
    getId: outlineRowId,
    commit: useSlideReorderCommit(slideIds, reorderSlide, currentSlideId, setCurrentSlideIndex),
    selectedIds,
  });
  const dnd = useSlideReorderTargets(slides, sortableDnd);
  const activeRowIndex = dnd.activeId ? rows.findIndex((row) => row.slide.id === dnd.activeId) : -1;
  const activeRow = activeRowIndex === -1 ? null : rows[activeRowIndex];
  const activeScene = activeRow ? getThumbnailScene(activeRow.slide.id, 'list') : null;

  function renderRow(row: (typeof rows)[number]) {
    const scene = getThumbnailScene(row.slide.id, 'list');
    if (!scene) return null;
    return (
      <SortableSlideOutlineRow
        key={row.slide.id}
        row={row}
        scene={scene}
        isFocused={row.index === currentSlideIndex}
        isSelected={selection.selectedSlideIds.size === 0 ? row.index === currentSlideIndex : selection.selectedSlideIds.has(row.slide.id)}
        onSelect={selectSlide}
        onOpen={openSlide}
        onRangeSelect={selection.selectSlide}
        actionSlideIds={selection.actionSlideIds(row.slide.id)}
        {...integrations}
      />
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>No slides available.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    <ScrollArea className="size-full" viewportRef={viewportRef} viewportClassName="p-2" onViewportKeyDown={handleSelectionKeys}>
      <>
        <SortableList.Root
          {...dnd}
          measuring={VIRTUALIZED_SORTABLE_MEASURING}
          activeId={dnd.activeId}
          virtualizedKeyboard={{
            onMoveToIndex: dnd.onKeyboardMoveToIndex,
            scrollToIndex,
          }}
          dragOverlay={activeRow && activeScene ? (
            <SlideOutlineRow
              row={activeRow}
              scene={activeScene}
              isFocused={activeRow.index === currentSlideIndex}
              isSelected={selection.selectedSlideIds.has(activeRow.slide.id)}
              onSelect={selectSlide}
              onOpen={openSlide}
              onRangeSelect={selection.selectSlide}
              actionSlideIds={selection.actionSlideIds(activeRow.slide.id)}
              {...integrations}
              overlay
            />
          ) : null}
        >
          <VirtualizedList
            getScrollElement={getScrollElement}
            estimateSize={56}
            activeIndex={currentSlideIndex}
            retainedIndexes={activeRowIndex === -1 ? [] : [activeRowIndex]}
            itemGap={4}
            scrollToIndexRef={virtualScrollToIndexRef}
            className="isolate"
            role="list"
            aria-label="Slide outline"
          >
            {rows.map(renderRow)}
          </VirtualizedList>
        </SortableList.Root>
      </>
    </ScrollArea>
  );
}
