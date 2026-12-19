import { useCallback, useRef } from 'react';
import { SortableList, useSortableOrder, VIRTUALIZED_SORTABLE_MEASURING } from '@renderer/components/layout/sortable-list';
import { VirtualizedList } from '@renderer/components/layout/virtualized-list';
import { useItemEditorScreen } from './screen-context';
import { getSlideVisualState } from '../../utils/slides';
import { ItemEditorSlideListItem } from './item-editor-slide-list-item';
import { SlideTile } from './slide-tile';
import { handleEditorListNavigation, isEditorListDragging } from '../shared/editor-list-navigation';
import { persistSlideReorder, SlideTagManagerProvider, useSlideListSelection, useSlideReorderTargets } from '../../features/items';
import { useFocusedMenuActions } from '../../utils/focused-menu-actions';

const slideId = (slide: ReturnType<typeof useItemEditorScreen>['state']['slides'][number]) => slide.id;

export function ItemEditorSlideList({ getScrollElement }: { getScrollElement: () => HTMLDivElement | null }) {
  const { state, actions } = useItemEditorScreen();
  const menuRootRef = useRef<HTMLDivElement>(null);
  const virtualScrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const scrollToIndex = useCallback((index: number) => {
    virtualScrollToIndexRef.current?.(index);
  }, []);
  const { slideIds, selection, handleSelectionKeys, selectedIds, menuActions } = useSlideListSelection({
    slides: state.slides,
    currentSlideIndex: state.currentSlideIndex,
    scopeKey: state.currentItemRef ? `${state.currentItemRef.type}:${state.currentItemRef.id}` : null,
    duplicateSlide: actions.duplicateSlide,
    deleteSlide: actions.deleteSlide,
  });
  const currentSlideId = state.slides[state.currentSlideIndex]?.id ?? null;
  const commitReorder = useCallback((change: Parameters<typeof persistSlideReorder>[0]) => (
    // Unguarded: a rejection (slide deleted mid-drag, #214) is what reverts the
    // optimistic order in useSortableOrder.
    persistSlideReorder(
      change,
      slideIds,
      actions.reorderSlide,
      currentSlideId,
      actions.setCurrentSlideIndex,
    )
  ), [actions.reorderSlide, actions.setCurrentSlideIndex, currentSlideId, slideIds]);

  const { items: slides, dnd: sortableDnd, isCommitting } = useSortableOrder({
    items: state.slides,
    getId: slideId,
    commit: commitReorder,
    selectedIds,
  });
  const dnd = useSlideReorderTargets(state.slides, sortableDnd);
  // Selection uses source indexes. The displayed order can differ until a drop settles.
  const reordering = dnd.activeId !== null || isCommitting;
  useFocusedMenuActions(menuRootRef, reordering ? {} : menuActions,
    (target) => !target.closest('button, a[href], input, textarea, select, [contenteditable]'));
  const activeSlideIndex = dnd.activeId ? slides.findIndex((slide) => slide.id === dnd.activeId) : -1;
  const activeSlide = activeSlideIndex === -1 ? null : slides[activeSlideIndex];
  const activeElements = activeSlide
    ? (state.currentSlide?.id === activeSlide.id ? state.effectiveElements : actions.getSlideElements(activeSlide.id))
    : [];
  const activeScene = activeSlide ? actions.getThumbnailScene(activeSlide.id, 'deck-editor') : null;
  const activeVisualState = activeSlide ? getSlideVisualState(
    activeSlideIndex,
    activeSlide.id === state.browsedLiveSlideId ? activeSlideIndex : -1,
    state.currentSlideIndex,
    activeElements,
  ) : null;

  function handleSelect(index: number, extendRange: boolean, toggleSelection = false) {
    if (reordering || isEditorListDragging()) return;
    selection.selectSlide(index, extendRange, toggleSelection);
    if (extendRange || toggleSelection) return;
    actions.setCurrentSlideIndex(index);
  }

  return (
    <SlideTagManagerProvider>
      <SortableList.Root
        {...dnd}
        measuring={VIRTUALIZED_SORTABLE_MEASURING}
        activeId={dnd.activeId}
        virtualizedKeyboard={{
          onMoveToIndex: dnd.onKeyboardMoveToIndex,
          scrollToIndex,
        }}
        dragOverlay={activeSlide && activeScene && activeVisualState ? (
          <SlideTile
            slideId={activeSlide.id}
            scene={activeScene}
            index={activeSlideIndex}
            isActive={activeSlideIndex === state.currentSlideIndex}
            isSelected={selection.selectedSlideIds.has(activeSlide.id)}
            isLive={activeVisualState === 'live'}
            isEmpty={activeVisualState === 'warning'}
            actionSlideIds={selection.actionSlideIds(activeSlide.id)}
            onSelect={(extendRange, toggleSelection) => { handleSelect(activeSlideIndex, extendRange, toggleSelection); }}
            overlay
          />
        ) : null}
      >
        <div ref={menuRootRef} className="contents">
        <VirtualizedList
          getScrollElement={getScrollElement}
          estimateSize={160}
          activeIndex={state.currentSlideIndex}
          retainedIndexes={activeSlideIndex === -1 ? [] : [activeSlideIndex]}
          itemGap={4}
          scrollToIndexRef={virtualScrollToIndexRef}
          className="min-w-0 isolate"
          role="grid"
          aria-label={`Current ${state.currentItemRef?.type === 'lyric' ? 'lyrics' : 'slides'}`}
          data-shortcut-panel="slides"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (reordering || isEditorListDragging()) return;
            if (handleEditorListNavigation(event, slides, currentSlideId, (_id, index) => handleSelect(index, false))) return;
            handleSelectionKeys(event);
          }}
        >
          {slides.map((slide, index) => (
            <ItemEditorSlideListItem
              key={slide.id}
              slide={slide}
              index={index}
              isSelected={selection.selectedSlideIds.size === 0 ? index === state.currentSlideIndex : selection.selectedSlideIds.has(slide.id)}
              actionSlideIds={selection.actionSlideIds(slide.id)}
              onSelect={(extendRange, toggleSelection) => handleSelect(index, extendRange, toggleSelection)}
            />
          ))}
        </VirtualizedList>
        </div>
      </SortableList.Root>
    </SlideTagManagerProvider>
  );
}
