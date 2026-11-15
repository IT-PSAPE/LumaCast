import { useCallback } from 'react';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import { clamp } from '../../utils/slides';
import { itemRefsEqual } from '../../utils/navigation-context-utils';
import { buildNdiTakeScopeKey } from '../../utils/ndi-take-correlation';
import { dispatchAutomationLiveSlideEvent, dispatchAutomationTriggerEvent } from '../../utils/automation-events';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { itemRefKey, useProjectContent } from '../use-project-content';
import { classifyTakeReason, noteOutputTakeIntent, resolveSlideIndex } from './slide-helpers';
import type { SlideSelectionState } from './use-slide-selection';

/** Commands that arm / take slides on the live output and step through them. */
export function useSlideOutput(sel: SlideSelectionState) {
  const { setStatusText } = useCast();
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
  const { slidesForItemRef } = useProjectContent();
  const {
    slides, currentSlideIndex, liveSlideIndex, selectionKey, playlistIndices,
    canDriveOutput, isOutputArmedOnCurrent, updateVisibleSelectedSlideIndex, updateLiveSelection, setCurrentSlideIndex,
  } = sel;

  const activateSlide = useCallback((index: number) => {
    if (!selectionKey || !currentItemRef || slides.length === 0) return;
    const nextIndex = clamp(index, 0, slides.length - 1);
    updateVisibleSelectedSlideIndex(selectionKey, nextIndex);

    let armedEntryId: Id | null = null;
    if (canDriveOutput && currentPlaylistEntryId) {
      dispatchAutomationLiveSlideEvent(slides[nextIndex]?.id ?? null);
      armedEntryId = currentPlaylistEntryId;
      updateLiveSelection(currentPlaylistEntryId, nextIndex);
      armOutputPlaylistEntry(currentPlaylistEntryId);
    } else if (isDetachedDeckBrowser) {
      dispatchAutomationLiveSlideEvent(slides[nextIndex]?.id ?? null);
      // Direct (rowless) item opened from the Deck bin: arm the output item
      // directly, mirroring activateScheduledSlide's rowless fallback below —
      // there is no playlist entry to arm instead.
      updateLiveSelection(itemRefKey(currentItemRef), nextIndex);
      armOutputItem(currentItemRef);
    } else {
      return;
    }

    const activatedSlideId = slides[nextIndex]?.id;
    if (activatedSlideId) {
      noteOutputTakeIntent({
        kind: 'activate',
        slideId: activatedSlideId,
        outputScopeKey: buildNdiTakeScopeKey(armedEntryId, currentItemRef),
        reason: classifyTakeReason({
          targetEntryId: armedEntryId,
          targetItemRef: currentItemRef,
          targetIndex: nextIndex,
          currentOutputEntryId: currentOutputPlaylistEntryId,
          currentOutputItemRef,
          currentLiveIndex: liveSlideIndex,
        }),
      });
      dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: activatedSlideId });
    }
    setStatusText(`Live slide ${nextIndex + 1} of ${slides.length}`);
  }, [
    armOutputItem, armOutputPlaylistEntry, canDriveOutput, currentPlaylistEntryId, currentItemRef,
    currentOutputItemRef, currentOutputPlaylistEntryId, isDetachedDeckBrowser, liveSlideIndex,
    selectionKey, setStatusText, slides, updateLiveSelection, updateVisibleSelectedSlideIndex,
  ]);

  const takeSlide = useCallback(() => {
    if (!currentItemRef || slides.length === 0 || currentSlideIndex < 0) return;

    let armedEntryId: Id | null = null;
    if (canDriveOutput && currentPlaylistEntryId) {
      dispatchAutomationLiveSlideEvent(slides[currentSlideIndex]?.id ?? null);
      armedEntryId = currentPlaylistEntryId;
      updateLiveSelection(currentPlaylistEntryId, currentSlideIndex);
      armOutputPlaylistEntry(currentPlaylistEntryId);
    } else if (isDetachedDeckBrowser) {
      dispatchAutomationLiveSlideEvent(slides[currentSlideIndex]?.id ?? null);
      // Direct (rowless) item opened from the Deck bin: arm the output item
      // directly, mirroring activateScheduledSlide's rowless fallback below —
      // there is no playlist entry to arm instead.
      updateLiveSelection(itemRefKey(currentItemRef), currentSlideIndex);
      armOutputItem(currentItemRef);
    } else {
      return;
    }

    const takenSlideId = slides[currentSlideIndex]?.id;
    if (takenSlideId) {
      noteOutputTakeIntent({
        kind: 'take',
        slideId: takenSlideId,
        outputScopeKey: buildNdiTakeScopeKey(armedEntryId, currentItemRef),
        reason: classifyTakeReason({
          targetEntryId: armedEntryId,
          targetItemRef: currentItemRef,
          targetIndex: currentSlideIndex,
          currentOutputEntryId: currentOutputPlaylistEntryId,
          currentOutputItemRef,
          currentLiveIndex: liveSlideIndex,
        }),
      });
      dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: takenSlideId });
      dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: takenSlideId });
    }
    setStatusText(`Live slide ${currentSlideIndex + 1} of ${slides.length}`);
  }, [
    armOutputItem, armOutputPlaylistEntry, canDriveOutput, currentPlaylistEntryId, currentItemRef,
    currentSlideIndex, currentOutputItemRef, currentOutputPlaylistEntryId, isDetachedDeckBrowser,
    liveSlideIndex, setStatusText, slides, updateLiveSelection,
  ]);

  const armCurrentPlaylistSelection = useCallback(() => {
    if (!currentPlaylistItemRef || !currentPlaylistEntryId) return;
    const contentSlides = slidesForItemRef(currentPlaylistItemRef);
    const nextIndex = resolveSlideIndex(currentPlaylistEntryId, playlistIndices, contentSlides.length);
    dispatchAutomationLiveSlideEvent(contentSlides[nextIndex]?.id ?? null);
    if (contentSlides.length > 0) {
      updateLiveSelection(currentPlaylistEntryId, nextIndex);
      const activatedSlideId = contentSlides[nextIndex]?.id;
      if (activatedSlideId) {
        noteOutputTakeIntent({
          kind: 'activate',
          slideId: activatedSlideId,
          outputScopeKey: buildNdiTakeScopeKey(currentPlaylistEntryId, currentPlaylistItemRef),
          reason: classifyTakeReason({
            targetEntryId: currentPlaylistEntryId,
            targetItemRef: currentPlaylistItemRef,
            targetIndex: nextIndex,
            currentOutputEntryId: currentOutputPlaylistEntryId,
            currentOutputItemRef,
            currentLiveIndex: liveSlideIndex,
          }),
        });
        dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: activatedSlideId });
      }
    }
    armOutputPlaylistEntry(currentPlaylistEntryId);
  }, [
    armOutputPlaylistEntry, currentOutputItemRef, currentOutputPlaylistEntryId, currentPlaylistItemRef,
    currentPlaylistEntryId, liveSlideIndex, playlistIndices, slidesForItemRef, updateLiveSelection,
  ]);

  // Shared by both the keyboard shortcut and the app-menu command so the two
  // never diverge: advance the live output only when it is already armed on
  // the browsed slide, otherwise just move the browse cursor.
  const goNext = useCallback(() => {
    if (slides.length === 0) return;
    if (isOutputArmedOnCurrent) activateSlide(currentSlideIndex + 1);
    else setCurrentSlideIndex(currentSlideIndex + 1);
  }, [activateSlide, currentSlideIndex, isOutputArmedOnCurrent, setCurrentSlideIndex, slides.length]);

  const goPrev = useCallback(() => {
    if (slides.length === 0) return;
    if (isOutputArmedOnCurrent) activateSlide(currentSlideIndex - 1);
    else setCurrentSlideIndex(currentSlideIndex - 1);
  }, [activateSlide, currentSlideIndex, isOutputArmedOnCurrent, setCurrentSlideIndex, slides.length]);

  const activateScheduledSlide = useCallback((itemRef: ItemRef, slideId: Id) => {
    const contentSlides = slidesForItemRef(itemRef);
    const slideIndex = contentSlides.findIndex((s) => s.id === slideId);
    if (slideIndex < 0) return;

    // The same item may occur more than once: preserve the current matching
    // playlist row instead of always jumping to the first occurrence.
    const matchingRows = currentPlaylistRows.filter((row) => {
      if (row.kind !== 'item') return false;
      const rowRef = getPlaylistEntryItemRef(row);
      return rowRef.type === itemRef.type && rowRef.id === itemRef.id;
    });
    const foundRow = matchingRows.find((row) => row.id === currentOutputPlaylistEntryId)
      ?? matchingRows[0];

    dispatchAutomationLiveSlideEvent(slideId);

    if (foundRow) {
      updateLiveSelection(foundRow.id, slideIndex);
      armOutputPlaylistEntry(foundRow.id);
    } else {
      // Direct item with no playlist row: the live index for a rowless
      // output is keyed on `itemRefKey(currentOutputItemRef)`, so update
      // that key directly before arming output.
      updateLiveSelection(itemRefKey(itemRef), slideIndex);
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

    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: slideId });
    dispatchAutomationTriggerEvent({ triggerType: 'slide.take', sourceId: slideId });
  }, [
    armOutputItem, armOutputPlaylistEntry, currentOutputItemRef, currentOutputPlaylistEntryId,
    currentPlaylistRows, updateLiveSelection, liveSlideIndex, slidesForItemRef,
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
    if (row) {
      updateLiveSelection(row.id, slideIndex);
      armOutputPlaylistEntry(row.id);
    } else {
      updateLiveSelection(itemRefKey(itemRef), slideIndex);
      armOutputItem(itemRef);
    }
    return true;
  }, [armOutputItem, armOutputPlaylistEntry, currentPlaylistRows, updateLiveSelection, slidesForItemRef]);

  return { activateSlide, takeSlide, armCurrentPlaylistSelection, goNext, goPrev, activateScheduledSlide, restoreLiveSlide };
}
