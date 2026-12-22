import { useCallback, useMemo } from 'react';
import type { Slide, SlideElement } from '@lumacast/composition';
import type { SlideVisualState } from '../../types/ui';
import { clamp, getSlideVisualState } from '../../utils/slides';
import { useSlides } from '../../contexts/slide-context';
import { useSessionLock } from '../../contexts/session/session-store';

export interface OutlineSlideRow {
  slide: Slide;
  index: number;
  state: SlideVisualState;
  elements: SlideElement[];
}

interface OutlineViewModel {
  rows: OutlineSlideRow[];
  currentSlideIndex: number;
  selectSlide: (index: number) => void;
  openSlide: (index: number) => void;
}

export function useOutlineView(): OutlineViewModel {
  const { slides, currentSlideIndex, browsedLiveSlideId, slideElementsById, activateSlide, setCurrentSlideIndex } = useSlides();
  const showLocked = useSessionLock('show') !== null;

  const rows = useMemo(() => {
    return slides.map((slide, index) => {
      const elements = slideElementsById.get(slide.id) ?? [];
      const state = getSlideVisualState(index, slide.id === browsedLiveSlideId ? index : -1, currentSlideIndex, elements);

      return {
        slide,
        index,
        state,
        elements,
      } satisfies OutlineSlideRow;
    });
  }, [slides, slideElementsById, browsedLiveSlideId, currentSlideIndex]);

  const selectSlide = useCallback((index: number) => {
    if (slides.length === 0) return;
    // Someone else is showing slides: a click still selects and browses.
    const open = showLocked ? setCurrentSlideIndex : activateSlide;
    open(clamp(index, 0, slides.length - 1));
  }, [activateSlide, setCurrentSlideIndex, showLocked, slides.length]);

  const openSlide = useCallback((index: number) => {
    if (slides.length === 0) return;
    setCurrentSlideIndex(clamp(index, 0, slides.length - 1));
  }, [setCurrentSlideIndex, slides.length]);

  return { rows, currentSlideIndex, selectSlide, openSlide };
}
