import { useCallback, useMemo } from 'react';
import type { TriggerBinding } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { useProjectContent } from '@renderer/contexts/use-project-content';

export interface TriggerItem {
  id: Id;
  name: string;
  /** In order: the first is Slide 1. */
  slideIds: Id[];
}

/** The items whose slides can start an automation, and the words for where a trigger comes from: "Built to Last · Slide 1". */
export function useTriggerSources(): { items: TriggerItem[]; describeSource: (binding: TriggerBinding) => string } {
  const { presentations, lyrics, slidesForItemRef } = useProjectContent();

  const items = useMemo<TriggerItem[]>(() => [
    ...presentations.map((item) => ({ id: item.id, name: item.title, slideIds: slidesForItemRef({ type: 'presentation', id: item.id }).map((slide) => slide.id) })),
    ...lyrics.map((item) => ({ id: item.id, name: item.title, slideIds: slidesForItemRef({ type: 'lyric', id: item.id }).map((slide) => slide.id) })),
  ], [slidesForItemRef, lyrics, presentations]);

  const labels = useMemo(
    () => new Map(items.flatMap((item) => item.slideIds.map((slideId, index) => [slideId, `${item.name} · Slide ${index + 1}`] as const))),
    [items],
  );

  const describeSource = useCallback((binding: TriggerBinding): string => {
    if (binding.triggerType === 'app.startup') return 'App';
    return (binding.sourceId && labels.get(binding.sourceId)) || 'Slide';
  }, [labels]);

  return { items, describeSource };
}
