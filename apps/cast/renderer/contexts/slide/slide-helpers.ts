import { getSlideItemRef } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type { AppSnapshot, NdiTakeReason } from '@lumacast/protocol';
import { clamp, sortSlides } from '../../utils/slides';
import { itemRefsEqual } from '../../utils/navigation-context-utils';
import { noteNdiTakeCorrelation } from '../../utils/ndi-take-correlation';

export const NO_SLIDE_SELECTED = -1;

export function classifyTakeReason(params: {
  targetEntryId: Id | null;
  targetItemRef: ItemRef | null;
  targetIndex: number;
  currentOutputEntryId: Id | null;
  currentOutputItemRef: ItemRef | null;
  currentLiveIndex: number;
}): NdiTakeReason {
  const {
    targetEntryId,
    targetItemRef,
    targetIndex,
    currentOutputEntryId,
    currentOutputItemRef,
    currentLiveIndex,
  } = params;
  const sameOutputEntry = targetEntryId !== null && currentOutputEntryId === targetEntryId;
  const sameOutputItem = itemRefsEqual(targetItemRef, currentOutputItemRef);
  if (!sameOutputEntry || !sameOutputItem) return 'crossItem';
  if (currentLiveIndex >= 0 && Math.abs(targetIndex - currentLiveIndex) === 1) return 'sequential';
  return 'jump';
}

export function noteOutputTakeIntent(params: {
  kind: 'activate' | 'take';
  slideId: Id | undefined;
  outputScopeKey: string | null;
  reason: NdiTakeReason;
}): void {
  const { kind, slideId, outputScopeKey, reason } = params;
  if (!slideId) return;
  noteNdiTakeCorrelation({ kind, slideId, outputScopeKey, reason });
}

export function findCreatedSlideIndex(snapshot: AppSnapshot, itemRef: ItemRef, previousSlideIds: Set<Id>): number | null {
  const contentSlides = sortSlides(snapshot.slides.filter((slide) => {
    const ref = getSlideItemRef(slide);
    return ref !== null && ref.type === itemRef.type && ref.id === itemRef.id;
  }));
  const createdIndex = contentSlides.findIndex((slide) => !previousSlideIds.has(slide.id));
  return createdIndex === -1 ? null : createdIndex;
}

export function resolveSlideIndex(itemId: Id | null, indicesByItemId: Record<Id, number>, slideCount: number): number {
  if (!itemId || slideCount <= 0) return NO_SLIDE_SELECTED;
  const rawIndex = indicesByItemId[itemId];
  if (rawIndex == null || rawIndex === NO_SLIDE_SELECTED) return NO_SLIDE_SELECTED;
  return clamp(rawIndex, 0, slideCount - 1);
}
