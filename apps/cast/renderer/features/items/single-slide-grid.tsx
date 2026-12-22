import { useCallback, useMemo, useRef } from 'react';
import { ScrollArea } from '@lumacast/ui';
import { useNavigation } from '../../contexts/navigation-context';
import { useSlides } from '../../contexts/slide-context';
import { useSessionLock } from '../../contexts/session/session-store';
import { useThumbnailScene } from '../../contexts/canvas/canvas-context';
import { useDeckBrowser } from './deck-browser-context';
import { SortableList, VIRTUALIZED_SORTABLE_MEASURING } from '@renderer/components/layout/sortable-list';
import { getSlideVisualState } from '../../utils/slides';
import { VirtualizedThumbnailGrid } from '@renderer/components/layout/thumbnail-grid';
import { SlideGridTile } from './slide-grid-tile-body';
import { SortableSlideGridTile } from './sortable-slide-grid-tile';
import { useSlideReorder, useSlideReorderTargets } from './use-slide-reorder';
import { useSlideListSelection } from './use-slide-list-selection';
import type { SlideBrowserIntegrations } from './slide-browser-integrations';
import { useFocusedMenuActions } from '../../utils/focused-menu-actions';

export function SingleSlideGrid({ integrations }: { integrations: SlideBrowserIntegrations }) {
  const { currentItemRef } = useNavigation();
  const { slides: persistedSlides, currentSlideIndex, browsedLiveSlideId, slideElementsById, activateSlide, setCurrentSlideIndex, reorderSlide, duplicateSlide, deleteSlide } = useSlides();
  // Someone else is showing slides: a click still selects and browses.
  const openSlide = useSessionLock('show') ? setCurrentSlideIndex : activateSlide;
  const getThumbnailScene = useThumbnailScene();
  const { gridItemSize } = useDeckBrowser();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const menuRootRef = useMemo(() => ({
    get current() { return viewportRef.current?.closest<HTMLElement>('[data-shortcut-panel="slide-browser"]') ?? viewportRef.current; },
  }), []);
  const virtualScrollToRowIndexRef = useRef<((index: number) => void) | null>(null);
  const getScrollElement = useCallback(() => viewportRef.current, []);
  const scrollToIndex = useCallback((index: number) => {
    virtualScrollToRowIndexRef.current?.(Math.floor(index / gridItemSize));
  }, [gridItemSize]);
  const { selectedIds, selection, handleSelectionKeys, menuActions } = useSlideListSelection({
    slides: persistedSlides,
    currentSlideIndex,
    scopeKey: currentItemRef ? `${currentItemRef.type}:${currentItemRef.id}` : null,
    duplicateSlide,
    deleteSlide,
  });
  useFocusedMenuActions(menuRootRef, menuActions,
    (target) => target === menuRootRef.current || Boolean(viewportRef.current?.contains(target)));
  const { items: slides, dnd: sortableDnd } = useSlideReorder(
    persistedSlides,
    reorderSlide,
    selectedIds,
    persistedSlides[currentSlideIndex]?.id ?? null,
    setCurrentSlideIndex,
  );
  const dnd = useSlideReorderTargets(persistedSlides, sortableDnd);
  const virtualizedGrid = useMemo(() => ({ columns: gridItemSize }), [gridItemSize]);
  const virtualizedKeyboard = useMemo(() => ({
    columns: gridItemSize,
    onMoveToIndex: dnd.onKeyboardMoveToIndex,
    scrollToIndex,
  }), [dnd.onKeyboardMoveToIndex, gridItemSize, scrollToIndex]);
  const activeSlideIndex = dnd.activeId ? slides.findIndex((slide) => slide.id === dnd.activeId) : -1;
  const activeSlide = activeSlideIndex === -1 ? null : slides[activeSlideIndex];
  const activeElements = activeSlide ? slideElementsById.get(activeSlide.id) ?? [] : [];
  const activeScene = activeSlide ? getThumbnailScene(activeSlide.id, 'show') : null;
  const activeState = activeSlide ? getSlideVisualState(
    activeSlideIndex,
    activeSlide.id === browsedLiveSlideId ? activeSlideIndex : -1,
    currentSlideIndex,
    activeElements,
  ) : null;

  return (
    <ScrollArea className="size-full" viewportRef={viewportRef} viewportClassName="p-2 scroll-p-4" onViewportKeyDown={handleSelectionKeys}>
      <>
        <SortableList.Root
          {...dnd}
          layout="grid"
          measuring={VIRTUALIZED_SORTABLE_MEASURING}
          activeId={dnd.activeId}
          virtualizedGrid={virtualizedGrid}
          virtualizedKeyboard={virtualizedKeyboard}
          dragOverlay={activeSlide && activeScene && activeState ? (
            <SlideGridTile
              slideId={activeSlide.id}
              index={activeSlideIndex}
              scene={activeScene}
              selected={selection.selectedSlideIds.has(activeSlide.id)}
              focused={activeSlideIndex === currentSlideIndex}
              isLive={activeState === 'live'}
              isEmpty={activeState === 'warning'}
              isGenerated={Boolean(activeSlide.runtimeBlank)}
              onActivate={openSlide}
              onFocus={setCurrentSlideIndex}
              onRangeSelect={selection.selectSlide}
              actionSlideIds={selection.actionSlideIds(activeSlide.id)}
              {...integrations}
              overlay
            />
          ) : null}
        >
          <VirtualizedThumbnailGrid
            columns={gridItemSize}
            getScrollElement={getScrollElement}
            estimateRowSize={160}
            activeIndex={currentSlideIndex}
            retainedIndexes={activeSlideIndex === -1 ? [] : [activeSlideIndex]}
            scrollToIndexRef={virtualScrollToRowIndexRef}
            className="auto-rows-max content-start isolate"
            role="grid"
            aria-label="Slides"
          >
            {slides.map((slide, idx) => {
              const elements = slideElementsById.get(slide.id) ?? [];
              const scene = getThumbnailScene(slide.id, 'show');
              if (!scene) return null;
              const state = getSlideVisualState(idx, slide.id === browsedLiveSlideId ? idx : -1, currentSlideIndex, elements);

              return (
                <SortableSlideGridTile
                  key={slide.id}
                  slideId={slide.id}
                  index={idx}
                  scene={scene}
                  selected={selection.selectedSlideIds.size === 0 ? idx === currentSlideIndex : selection.selectedSlideIds.has(slide.id)}
                  focused={idx === currentSlideIndex}
                  isLive={state === 'live'}
                  isEmpty={state === 'warning'}
                  isGenerated={Boolean(slide.runtimeBlank)}
                  onActivate={openSlide}
                  onFocus={setCurrentSlideIndex}
                  onRangeSelect={selection.selectSlide}
                  actionSlideIds={selection.actionSlideIds(slide.id)}
                  {...integrations}
                />
              );
            })}
          </VirtualizedThumbnailGrid>
        </SortableList.Root>
      </>
    </ScrollArea>
  );
}
