import { useCallback, useMemo } from 'react';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type { SessionLiveIntent } from '@lumacast/protocol';
import { clamp } from '../../utils/slides';
import { itemRefsEqual } from '../../utils/navigation-context-utils';
import { buildNdiTakeScopeKey } from '../../utils/ndi-take-correlation';
import { dispatchAutomationLiveSlideEvent, dispatchAutomationTriggerEvent } from '../../utils/automation-events';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { useObservabilityPort } from '../observability-port';
import { itemRefKey, useProjectContent } from '../use-project-content';
import { PERFORMED, performRefused, useLivePort, type LivePort } from '../session/live-ports';
import { admitLive, getSession } from '../session/session-store';
import { classifyTakeReason, noteOutputTakeIntent, resolveSlideIndex } from './slide-helpers';
import type { SlideSelectionState } from './use-slide-selection';

type TakeIntent = Extract<SessionLiveIntent, { type: 'slide.take' }>;

/** Commands that arm / take slides on the live output and step through them. */
export function useSlideOutput(sel: SlideSelectionState) {
  const { setStatusText, snapshot } = useCast();
  const {
    currentItemRef,
    currentPlaylistItemRef,
    currentPlaylistEntryId,
    currentPlaylistRows,
    currentOutputPlaylistEntryId,
    currentOutputItemRef,
    isDetachedDeckBrowser,
    armOutputPlaylistEntry,
    armOutputItem,
  } = useNavigation();
  const { resolveItemRef, slidesForItemRef } = useProjectContent();
  const { record } = useObservabilityPort();
  const recordTake = useCallback((itemRef: ItemRef, index: number) => {
    record('slide', 'Slide shown', { item: resolveItemRef(itemRef)?.title, slide: index + 1 });
  }, [record, resolveItemRef]);
  const {
    slides, currentSlideIndex, liveSlideId, liveSlideIndex, selectionKey, playlistIndices,
    canDriveOutput, isOutputArmedOnCurrent, updateVisibleSelectedSlideIndex, updateLiveSelection, setCurrentSlideIndex,
  } = sel;

  /** Puts one exact slide live. Works for a slide of any item, not only the one browsed here. */
  const runTake = useCallback(({ itemRef, slideId, playlistEntryId, kind }: TakeIntent): boolean => {
    const itemSlides = slidesForItemRef(itemRef);
    const index = itemSlides.findIndex((slide) => slide.id === slideId);
    if (index < 0) return false;
    dispatchAutomationLiveSlideEvent(slideId);
    updateLiveSelection(itemRefKey(itemRef), slideId);
    // A direct (rowless) item opened from the Deck bin arms the item itself.
    if (playlistEntryId) armOutputPlaylistEntry(playlistEntryId);
    else armOutputItem(itemRef);

    noteOutputTakeIntent({
      kind,
      slideId,
      outputScopeKey: buildNdiTakeScopeKey(playlistEntryId, itemRef),
      reason: classifyTakeReason({
        targetEntryId: playlistEntryId,
        targetItemRef: itemRef,
        targetIndex: index,
        currentOutputEntryId: currentOutputPlaylistEntryId,
        currentOutputItemRef,
        currentLiveIndex: liveSlideIndex,
      }),
    });
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: slideId });
    if (kind === 'take') dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: slideId });
    recordTake(itemRef, index);
    setStatusText(`Live slide ${index + 1} of ${itemSlides.length}`);
    return true;
  }, [
    armOutputItem, armOutputPlaylistEntry, currentOutputItemRef, currentOutputPlaylistEntryId, liveSlideIndex,
    recordTake, setStatusText, slidesForItemRef, updateLiveSelection,
  ]);

  /** The gate for every operator take. `goNext` and `goPrev` often only browse, so it sits here and not around them. */
  const takeBrowsed = useCallback((index: number, kind: TakeIntent['kind']) => {
    const slideId = slides[index]?.id;
    if (!currentItemRef || !slideId) return;
    let playlistEntryId: Id | null = null;
    if (canDriveOutput && currentPlaylistEntryId) playlistEntryId = currentPlaylistEntryId;
    else if (!isDetachedDeckBrowser) return;
    const intent: TakeIntent = { type: 'slide.take', itemRef: currentItemRef, slideId, playlistEntryId, kind };
    if (admitLive(intent)) runTake(intent);
  }, [canDriveOutput, currentItemRef, currentPlaylistEntryId, isDetachedDeckBrowser, runTake, slides]);

  const activateSlide = useCallback((index: number) => {
    if (!selectionKey || !currentItemRef || slides.length === 0) return;
    const nextIndex = clamp(index, 0, slides.length - 1);
    updateVisibleSelectedSlideIndex(selectionKey, nextIndex);
    takeBrowsed(nextIndex, 'activate');
  }, [currentItemRef, selectionKey, slides.length, takeBrowsed, updateVisibleSelectedSlideIndex]);

  const takeSlide = useCallback(() => {
    if (currentSlideIndex >= 0) takeBrowsed(currentSlideIndex, 'take');
  }, [currentSlideIndex, takeBrowsed]);

  const armCurrentPlaylistSelection = useCallback(() => {
    if (!currentPlaylistItemRef || !currentPlaylistEntryId) return;
    const contentSlides = slidesForItemRef(currentPlaylistItemRef);
    const nextIndex = resolveSlideIndex(currentPlaylistEntryId, playlistIndices, contentSlides.length);
    const slideId = contentSlides[nextIndex]?.id;
    if (!slideId) {
      // An empty item can still be armed here, but there is no slide to ask a host for.
      if (getSession().phase === 'active') return;
      dispatchAutomationLiveSlideEvent(null);
      updateLiveSelection(itemRefKey(currentPlaylistItemRef), null);
      armOutputPlaylistEntry(currentPlaylistEntryId);
      return;
    }
    const intent: TakeIntent = {
      type: 'slide.take', itemRef: currentPlaylistItemRef, slideId, playlistEntryId: currentPlaylistEntryId, kind: 'activate',
    };
    if (admitLive(intent)) runTake(intent);
  }, [armOutputPlaylistEntry, currentPlaylistEntryId, currentPlaylistItemRef, playlistIndices, runTake, slidesForItemRef, updateLiveSelection]);

  // Shared by both the keyboard shortcut and the app-menu command so the two
  // never diverge: advance the live output only when it is already armed on
  // the browsed slide, otherwise just move the browse cursor.
  const goNext = useCallback(() => {
    if (slides.length === 0 || currentSlideIndex >= slides.length - 1) return;
    if (isOutputArmedOnCurrent) activateSlide(currentSlideIndex + 1);
    else setCurrentSlideIndex(currentSlideIndex + 1);
  }, [activateSlide, currentSlideIndex, isOutputArmedOnCurrent, setCurrentSlideIndex, slides.length]);

  const goPrev = useCallback(() => {
    if (currentSlideIndex <= 0) return;
    if (isOutputArmedOnCurrent) activateSlide(currentSlideIndex - 1);
    else setCurrentSlideIndex(currentSlideIndex - 1);
  }, [activateSlide, currentSlideIndex, isOutputArmedOnCurrent, setCurrentSlideIndex]);

  const activateScheduledSlide = useCallback((itemRef: ItemRef, slideId: Id, source?: 'media') => {
    const contentSlides = slidesForItemRef(itemRef);
    const slideIndex = contentSlides.findIndex((s) => s.id === slideId);
    if (slideIndex < 0) return;

    // The same item may occur more than once: preserve the current matching
    // playlist row instead of always jumping to the first occurrence.
    // A media binding belongs to the deck itself, independent of playlist rows.
    const matchingRows = source === 'media' ? [] : currentPlaylistRows.filter((row) => {
      if (row.kind !== 'item') return false;
      const rowRef = getPlaylistEntryItemRef(row);
      return rowRef.type === itemRef.type && rowRef.id === itemRef.id;
    });
    const foundRow = matchingRows.find((row) => row.id === currentOutputPlaylistEntryId)
      ?? matchingRows[0];

    dispatchAutomationLiveSlideEvent(slideId);

    updateLiveSelection(itemRefKey(itemRef), slideId);
    if (foundRow) {
      armOutputPlaylistEntry(foundRow.id);
    } else {
      armOutputItem(itemRef);
    }

    noteOutputTakeIntent({
      kind: 'activate',
      slideId,
      outputScopeKey: buildNdiTakeScopeKey(foundRow?.id ?? null, itemRef),
      reason: classifyTakeReason({
        targetEntryId: foundRow?.id ?? null,
        targetItemRef: itemRef,
        targetIndex: slideIndex,
        currentOutputEntryId: currentOutputPlaylistEntryId,
        currentOutputItemRef,
        currentLiveIndex: liveSlideIndex,
      }),
    });

    recordTake(itemRef, slideIndex);
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: slideId });
    dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: slideId });
  }, [
    armOutputItem, armOutputPlaylistEntry, currentOutputItemRef, currentOutputPlaylistEntryId,
    currentPlaylistRows, recordTake, updateLiveSelection, liveSlideIndex, slidesForItemRef,
  ]);

  const restoreLiveSlide = useCallback((itemRef: ItemRef, slideId: Id, playlistEntryId: Id | null): boolean => {
    const slideIndex = slidesForItemRef(itemRef).findIndex((s) => s.id === slideId);
    if (slideIndex < 0) return false;
    const row = playlistEntryId
      ? currentPlaylistRows.find((candidate) => (
        candidate.id === playlistEntryId
        && candidate.kind === 'item'
        && itemRefsEqual(getPlaylistEntryItemRef(candidate), itemRef)
      ))
      : undefined;
    updateLiveSelection(itemRefKey(itemRef), slideId);
    if (row) {
      armOutputPlaylistEntry(row.id);
    } else {
      armOutputItem(itemRef);
    }
    return true;
  }, [armOutputItem, armOutputPlaylistEntry, currentPlaylistRows, updateLiveSelection, slidesForItemRef]);

  useLivePort('slide', useMemo<LivePort>(() => ({
    read: () => ({
      slide: currentOutputItemRef && {
        itemRef: currentOutputItemRef, slideId: liveSlideId, playlistEntryId: currentOutputPlaylistEntryId,
      },
    }),
    apply({ slide }) {
      if (slide) updateLiveSelection(itemRefKey(slide.itemRef), slide.slideId);
    },
    perform(intent) {
      if (intent.type !== 'slide.take') return undefined;
      // The row may have been removed on the way here. The slide can still go live without it.
      const rowExists = snapshot?.playlistEntries.some((row) => (
        row.id === intent.playlistEntryId && row.kind === 'item' && itemRefsEqual(getPlaylistEntryItemRef(row), intent.itemRef)
      ));
      return runTake(rowExists ? intent : { ...intent, playlistEntryId: null }) ? PERFORMED : performRefused('That slide is no longer in the project');
    },
  }), [currentOutputItemRef, currentOutputPlaylistEntryId, liveSlideId, runTake, snapshot, updateLiveSelection]));

  return { activateSlide, takeSlide, armCurrentPlaylistSelection, goNext, goPrev, activateScheduledSlide, restoreLiveSlide };
}
