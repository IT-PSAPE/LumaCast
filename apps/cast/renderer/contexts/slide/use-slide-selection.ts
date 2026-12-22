import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, SlideElement } from '@lumacast/composition';
import { clamp } from '../../utils/slides';
import { itemRefsEqual } from '../../utils/navigation-context-utils';
import { useIndexedSelection } from '../../hooks/use-indexed-selection';
import { useNavigation } from '../navigation-context';
import { useFollowsHost } from '../session/session-store';
import { itemRefKey, useProjectContent } from '../use-project-content';
import { NO_SLIDE_SELECTED, resolveSlideIndex } from './slide-helpers';

// #219 item-model refactor decision D9: selection stays keyed on playlist
// entry ids (preserved across the migration) for the playlist/live cases;
// the detached-browser case, which previously keyed on the bare merged
// deck-item id, now keys on `itemRefKey(currentItemRef)` — there is no
// merged id space to rely on any more.

/** Slide lists, browse/live indices, derived slides + elements, and index-selection commands. */
export function useSlideSelection() {
  const {
    currentItemRef,
    currentPlaylistEntryId,
    currentPlaylistItemRef,
    currentOutputPlaylistEntryId,
    currentOutputItemRef,
    isDetachedDeckBrowser,
    selectPlaylistEntry: selectPlaylistEntryInNavigation,
    selectPlaylistItem: selectPlaylistItemInNavigation,
    clearOutputItem,
  } = useNavigation();
  const { slidesForItemRef, liveSlideElementsBySlideId } = useProjectContent();

  const playlistSelection = useIndexedSelection();
  const drawerSelection = useIndexedSelection();
  // Keep the slide identity independent of its position. A reorder, insert or
  // deletion must never implicitly take a different slide to Program.
  const [liveSlideIdsByItem, setLiveSlideIdsByItem] = useState<Record<Id, Id | null>>({});
  const updateLiveSelection = useCallback((key: Id, slideId: Id | null) => {
    setLiveSlideIdsByItem((current) => ({ ...current, [key]: slideId }));
  }, []);

  const slides = useMemo(() => slidesForItemRef(currentItemRef), [currentItemRef, slidesForItemRef]);
  const outputSlides = useMemo(() => slidesForItemRef(currentOutputItemRef), [currentOutputItemRef, slidesForItemRef]);

  const selectionKey = isDetachedDeckBrowser
    ? (currentItemRef ? itemRefKey(currentItemRef) : null)
    : currentPlaylistEntryId;

  const currentSlideIndex = useMemo(() => {
    const indicesByKey = isDetachedDeckBrowser ? drawerSelection.indices : playlistSelection.indices;
    return resolveSlideIndex(selectionKey, indicesByKey, slides.length);
  }, [drawerSelection.indices, isDetachedDeckBrowser, playlistSelection.indices, selectionKey, slides.length]);

  // Slides belong to the item, so the live selection remains valid if its
  // playlist row is removed or the operator browses a different playlist.
  const liveItemKey = currentOutputItemRef ? itemRefKey(currentOutputItemRef) : null;
  const liveSlideId = (liveItemKey ? liveSlideIdsByItem[liveItemKey] : null) ?? null;
  const liveSlideIndex = liveSlideId ? outputSlides.findIndex((slide) => slide.id === liveSlideId) : NO_SLIDE_SELECTED;
  // On a session client only the host decides that something stopped being live.
  const follows = useFollowsHost();
  useLayoutEffect(() => {
    if (follows || !liveItemKey || !liveSlideId || liveSlideIndex !== NO_SLIDE_SELECTED) return;
    // Clear the output scope as well as the slide. Schedules follow that
    // scope, and restoring a deleted slide must not take it implicitly.
    clearOutputItem();
    setLiveSlideIdsByItem((current) => current[liveItemKey] === liveSlideId
      ? { ...current, [liveItemKey]: null }
      : current);
  }, [clearOutputItem, follows, liveItemKey, liveSlideId, liveSlideIndex]);

  const currentSlide = slides[currentSlideIndex] ?? null;
  const liveSlide = outputSlides[liveSlideIndex] ?? null;
  const nextLiveSlide = liveSlideIndex >= 0 ? outputSlides[liveSlideIndex + 1] ?? null : null;

  // Live inherited themes: output reads the resolved elements (current theme
  // styling with local overrides and authored content preserved), not the raw
  // persisted rows.
  const liveElements = useMemo<SlideElement[]>(() => {
    if (!liveSlide) return [];
    return liveSlideElementsBySlideId.get(liveSlide.id) ?? [];
  }, [liveSlide, liveSlideElementsBySlideId]);

  const nextLiveElements = useMemo<SlideElement[]>(() => {
    if (!nextLiveSlide) return [];
    return liveSlideElementsBySlideId.get(nextLiveSlide.id) ?? [];
  }, [nextLiveSlide, liveSlideElementsBySlideId]);

  const slideElementsById = useMemo(() => {
    const bySlide = new Map<Id, SlideElement[]>();
    for (const slide of slides) {
      bySlide.set(slide.id, liveSlideElementsBySlideId.get(slide.id) ?? []);
    }
    return bySlide;
  }, [liveSlideElementsBySlideId, slides]);

  const updateVisibleSelectedSlideIndex = useCallback((key: Id, nextIndex: number) => {
    if (isDetachedDeckBrowser) {
      drawerSelection.update(key, nextIndex);
      return;
    }
    playlistSelection.update(key, nextIndex);
  }, [isDetachedDeckBrowser, drawerSelection, playlistSelection]);

  // Focus only — Program state is independent of which entry the operator is
  // currently inspecting. Arming happens through explicit actions (activate,
  // take and armCurrentPlaylistSelection).
  const selectPlaylistEntry = useCallback((entryId: Id) => {
    selectPlaylistEntryInNavigation(entryId);
  }, [selectPlaylistEntryInNavigation]);

  const selectPlaylistItem = useCallback((itemRef: ItemRef) => {
    selectPlaylistItemInNavigation(itemRef);
  }, [selectPlaylistItemInNavigation]);

  const setCurrentSlideIndex = useCallback((index: number) => {
    if (!selectionKey || slides.length === 0) return;
    updateVisibleSelectedSlideIndex(selectionKey, clamp(index, 0, slides.length - 1));
  }, [selectionKey, slides.length, updateVisibleSelectedSlideIndex]);

  const clearCurrentSlideSelection = useCallback(() => {
    if (!selectionKey) return;
    updateVisibleSelectedSlideIndex(selectionKey, NO_SLIDE_SELECTED);
  }, [selectionKey, updateVisibleSelectedSlideIndex]);

  const canDriveOutput = Boolean(
    !isDetachedDeckBrowser
    && currentItemRef
    && currentPlaylistItemRef
    && currentPlaylistEntryId
    && itemRefsEqual(currentItemRef, currentPlaylistItemRef),
  );

  const sameOutputScope = isDetachedDeckBrowser
    ? currentOutputPlaylistEntryId === null
    : canDriveOutput && currentPlaylistEntryId === currentOutputPlaylistEntryId;
  const isOutputOnCurrentScope = Boolean(
    sameOutputScope
    && currentItemRef
    && itemRefsEqual(currentItemRef, currentOutputItemRef)
  );
  const isOutputArmedOnCurrent = isOutputOnCurrentScope && liveSlideIndex >= 0 && currentSlideIndex === liveSlideIndex;
  const browsedLiveSlideId = isOutputOnCurrentScope ? liveSlide?.id ?? null : null;

  return {
    slides, currentSlideIndex, liveSlideId, liveSlideIndex, currentSlide, liveSlide, nextLiveSlide,
    liveElements, nextLiveElements, slideElementsById,
    selectionKey, playlistIndices: playlistSelection.indices,
    canDriveOutput, isOutputArmedOnCurrent, browsedLiveSlideId,
    updateVisibleSelectedSlideIndex, updateLiveSelection,
    setCurrentSlideIndex, clearCurrentSlideSelection, selectPlaylistEntry, selectPlaylistItem,
  };
}

export type SlideSelectionState = ReturnType<typeof useSlideSelection>;
