import { useMemo } from 'react';
import { getSlideItemRef } from '@lumacast/composition';
import type { DescribeCueContext } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { useStreamScenes } from '@renderer/contexts/stream-control';
import { useProjectContent } from '@renderer/contexts/use-project-content';

/** Everything a cue's label can name. */
export function useCueContext(): DescribeCueContext & { slideName: (slideId: Id) => string | null } {
  const { overlays, stages, mediaAssets, automations, timers, liveSlidesById, resolveItemRef, slidesForItemRef } = useProjectContent();
  const scenes = useStreamScenes();
  return useMemo(() => ({
    overlays, stages, mediaAssets, automations, timers, scenes,
    slideName(slideId) {
      const slide = liveSlidesById.get(slideId);
      const itemRef = slide && getSlideItemRef(slide);
      const item = resolveItemRef(itemRef);
      return item && `${item.title} · Slide ${slidesForItemRef(itemRef).findIndex(({ id }) => id === slideId) + 1}`;
    },
  }), [automations, liveSlidesById, mediaAssets, overlays, resolveItemRef, scenes, slidesForItemRef, stages, timers]);
}
