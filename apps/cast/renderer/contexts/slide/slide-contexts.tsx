import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, LyricBlankSlideMode, Slide, SlideBackground, SlideElement } from '@lumacast/composition';

// The slide value is published through two contexts so consumers subscribe
// only to what they read:
//  - data:    slides, indices, current/live slides and their elements
//  - actions: stable callbacks (identity never changes; each call uses the latest state)
// `useSlides` re-merges both for consumers that need the full shape.

export interface SlideDataValue {
  slides: Slide[];
  currentSlideIndex: number;
  liveSlideIndex: number;
  browsedLiveSlideId: Id | null;
  currentSlide: Slide | null;
  liveSlide: Slide | null;
  liveElements: SlideElement[];
  nextLiveSlide: Slide | null;
  nextLiveElements: SlideElement[];
  slideElementsById: Map<Id, SlideElement[]>;
  isOutputArmedOnCurrent: boolean;
}

export interface SlideActionsValue {
  setCurrentSlideIndex: (idx: number) => void;
  clearCurrentSlideSelection: () => void;
  activateSlide: (idx: number) => void;
  armCurrentPlaylistSelection: () => void;
  takeSlide: () => void;
  goNext: () => void;
  goPrev: () => void;
  selectPlaylistEntry: (entryId: Id) => void;
  selectPlaylistItem: (itemRef: ItemRef) => void;
  activateScheduledSlide: (itemRef: ItemRef, slideId: Id, source?: 'media') => void;
  /** Re-arms a previous live slide after crash recovery; fires no automation triggers. Returns false when the slide no longer exists. */
  restoreLiveSlide: (itemRef: ItemRef, slideId: Id, playlistEntryId: Id | null) => boolean;
  createSlide: () => Promise<void>;
  setLyricBlankSlides: (mode: LyricBlankSlideMode) => Promise<void>;
  duplicateSlide: (slideId: Id) => Promise<void>;
  deleteSlide: (slideId: Id) => Promise<void>;
  moveSlide: (slideId: Id, direction: 'up' | 'down') => Promise<void>;
  reorderSlide: (slideId: Id, newOrder: number) => Promise<void>;
  updateCurrentSlideNotes: (notes: string) => Promise<void>;
  updateCurrentSlideBackground: (background: SlideBackground | null) => Promise<void>;
}

export type SlideContextValue = SlideDataValue & SlideActionsValue;

const SlideDataContext = createContext<SlideDataValue | null>(null);
const SlideActionsContext = createContext<SlideActionsValue | null>(null);

export function SlideContextsProvider({ data, actions, children }: { data: SlideDataValue; actions: SlideActionsValue; children: ReactNode }) {
  return (
    <SlideDataContext.Provider value={data}>
      <SlideActionsContext.Provider value={actions}>{children}</SlideActionsContext.Provider>
    </SlideDataContext.Provider>
  );
}

/** Slides, indices and current/live slide data. Does not include actions. */
export function useSlideData(): SlideDataValue {
  const ctx = useContext(SlideDataContext);
  if (!ctx) throw new Error('useSlideData must be used within SlideProvider');
  return ctx;
}

/** Stable slide commands (identity never changes; each call uses the latest state). */
export function useSlideActions(): SlideActionsValue {
  const ctx = useContext(SlideActionsContext);
  if (!ctx) throw new Error('useSlideActions must be used within SlideProvider');
  return ctx;
}

/** Full merged slide value; re-renders when slide data changes. */
export function useSlides(): SlideContextValue {
  const data = useContext(SlideDataContext);
  const actions = useContext(SlideActionsContext);
  if (!data || !actions) throw new Error('useSlides must be used within SlideProvider');
  return useMemo(() => ({ ...data, ...actions }), [data, actions]);
}
