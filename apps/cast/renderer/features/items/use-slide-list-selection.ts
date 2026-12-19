import { useMemo } from 'react';
import type { Slide } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { useSlideRangeSelection } from '../../hooks/use-slide-range-selection';
import { useSlideSelectionKeyboard } from '../../hooks/use-slide-selection-keyboard';
import { useSlideBulkActions } from './use-slide-bulk-actions';

interface SlideListSelectionOptions {
  slides: Slide[];
  currentSlideIndex: number;
  /** Changing it resets the selection, e.g. the open item. */
  scopeKey: string | null;
  duplicateSlide: (id: Id) => Promise<void>;
  deleteSlide: (id: Id) => Promise<void>;
}

/**
 * Range selection, keyboard shortcuts and the drag selection of a slide list or grid.
 * Runtime blanks can be shown and focused but never selected, duplicated or deleted.
 */
export function useSlideListSelection({ slides, currentSlideIndex, scopeKey, duplicateSlide, deleteSlide }: SlideListSelectionOptions) {
  const slideIds = useMemo(() => slides.map((slide) => slide.id), [slides]);
  const selection = useSlideRangeSelection(slideIds, currentSlideIndex, scopeKey);
  const authoredSlideIds = useMemo(() => slides.filter((slide) => !slide.runtimeBlank).map((slide) => slide.id), [slides]);
  const keyboardActionSlideIds = useMemo(() => selection.selectedSlideIds.size > 0
    ? authoredSlideIds.filter((id) => selection.selectedSlideIds.has(id))
    : slides[currentSlideIndex] && !slides[currentSlideIndex].runtimeBlank
      ? [slides[currentSlideIndex].id]
      : [], [authoredSlideIds, currentSlideIndex, slides, selection.selectedSlideIds]);
  const bulkActions = useSlideBulkActions({ slides, duplicateSlide, deleteSlide });
  const handleSelectionKeys = useSlideSelectionKeyboard({
    selectAll: () => selection.selectAll(authoredSlideIds),
    clearSelection: selection.clearSelection,
    duplicateSelected: () => bulkActions.duplicateSlides(keyboardActionSlideIds),
    deleteSelected: () => bulkActions.deleteSlides(keyboardActionSlideIds),
  });
  const selectedIds = useMemo(() => new Set(slides
    .filter((slide) => !slide.runtimeBlank && selection.selectedSlideIds.has(slide.id))
    .map((slide) => slide.id)), [slides, selection.selectedSlideIds]);
  const menuActions = {
    'edit.selectAll': authoredSlideIds.length ? () => selection.selectAll(authoredSlideIds) : undefined,
    'edit.clearSelection': selectedIds.size ? selection.clearSelection : undefined,
    'edit.duplicate': keyboardActionSlideIds.length ? () => bulkActions.duplicateSlides(keyboardActionSlideIds) : undefined,
    'edit.delete': keyboardActionSlideIds.length ? () => bulkActions.deleteSlides(keyboardActionSlideIds) : undefined,
  };
  return { slideIds, selection, handleSelectionKeys, selectedIds, menuActions };
}
