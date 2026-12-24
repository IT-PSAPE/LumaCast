import { useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import { useProjectContent } from '@renderer/contexts/use-project-content';

export interface SlideItem {
  id: Id;
  name: string;
  /** In order: the first is Slide 1. */
  slideIds: Id[];
}

/** Everything with slides, for picking an item and then one of its slides. */
export function useSlideItems(): SlideItem[] {
  const { presentations, lyrics, slidesForItemRef } = useProjectContent();
  return useMemo(() => [
    ...presentations.map((item) => ({ id: item.id, name: item.title, slideIds: slidesForItemRef({ type: 'presentation', id: item.id }).map((slide) => slide.id) })),
    ...lyrics.map((item) => ({ id: item.id, name: item.title, slideIds: slidesForItemRef({ type: 'lyric', id: item.id }).map((slide) => slide.id) })),
  ], [slidesForItemRef, lyrics, presentations]);
}
