import { useMemo, type ReactNode } from 'react';
import { SlideContextsProvider, type SlideActionsValue, type SlideDataValue } from './slide/slide-contexts';
import { useSlideEditing } from './slide/use-slide-editing';
import { useSlideOutput } from './slide/use-slide-output';
import { useSlideSelection } from './slide/use-slide-selection';
import { useStableActions } from './use-stable-actions';

// Public surface of the slide context. The implementation lives in `./slide/`
// (selection state, output commands, editing commands, context plumbing).
export { findCreatedSlideIndex } from './slide/slide-helpers';
export { useSlideActions, useSlideData, useSlides } from './slide/slide-contexts';

export function SlideProvider({ children }: { children: ReactNode }) {
  const sel = useSlideSelection();
  const output = useSlideOutput(sel);
  const editing = useSlideEditing(sel);

  const data = useMemo<SlideDataValue>(() => ({
    slides: sel.slides,
    currentSlideIndex: sel.currentSlideIndex,
    liveSlideIndex: sel.liveSlideIndex,
    browsedLiveSlideId: sel.browsedLiveSlideId,
    currentSlide: sel.currentSlide,
    liveSlide: sel.liveSlide,
    liveElements: sel.liveElements,
    nextLiveSlide: sel.nextLiveSlide,
    nextLiveElements: sel.nextLiveElements,
    slideElementsById: sel.slideElementsById,
    isOutputArmedOnCurrent: sel.isOutputArmedOnCurrent,
  }), [
    sel.browsedLiveSlideId, sel.currentSlide, sel.currentSlideIndex, sel.isOutputArmedOnCurrent, sel.liveElements, sel.liveSlide,
    sel.liveSlideIndex, sel.nextLiveElements, sel.nextLiveSlide, sel.slideElementsById, sel.slides,
  ]);

  // Rebuilt every render, then wrapped so the published object is stable.
  const actions = useStableActions<SlideActionsValue>({
    setCurrentSlideIndex: sel.setCurrentSlideIndex,
    clearCurrentSlideSelection: sel.clearCurrentSlideSelection,
    selectPlaylistEntry: sel.selectPlaylistEntry,
    selectPlaylistItem: sel.selectPlaylistItem,
    ...output,
    ...editing,
  });

  return <SlideContextsProvider data={data} actions={actions}>{children}</SlideContextsProvider>;
}
