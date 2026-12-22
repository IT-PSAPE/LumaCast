import { useCallback } from 'react';
import type { Id } from '@lumacast/kernel';
import type { LyricBlankSlideMode, SlideBackground } from '@lumacast/composition';
import { clamp } from '../../utils/slides';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { itemRefKey } from '../use-project-content';
import { findCreatedSlideIndex } from './slide-helpers';
import type { SlideSelectionState } from './use-slide-selection';
import { castApi } from '@renderer/runtime/cast-gateway';

/** Slide CRUD / ordering / notes / background commands for the browsed item. */
export function useSlideEditing(sel: SlideSelectionState) {
  const { mutatePatch, runOperation, setStatusText } = useCast();
  const { currentItemRef, currentPlaylistEntryId, isDetachedDeckBrowser } = useNavigation();
  const { slides, currentSlide, selectionKey, updateVisibleSelectedSlideIndex } = sel;

  const createSlide = useCallback(async () => {
    if (!currentItemRef) return;
    await runOperation('Creating slide...', async () => {
      let createdId: Id | undefined;
      const nextSnapshot = await mutatePatch(async () => {
        const patch = await castApi.createSlide({
          presentationId: currentItemRef.type === 'presentation' ? currentItemRef.id : null,
          lyricId: currentItemRef.type === 'lyric' ? currentItemRef.id : null,
        });
        createdId = patch.upserts.slides?.[0]?.id;
        return patch;
      });
      const previousSlideIds = new Set(nextSnapshot.slides.map((slide) => slide.id).filter((id) => id !== createdId));
      const persistedCreatedIndex = findCreatedSlideIndex(nextSnapshot, currentItemRef, previousSlideIds);
      const createdSlideIndex = persistedCreatedIndex === null
        ? null
        : persistedCreatedIndex + (slides[0]?.runtimeBlank === 'start' ? 1 : 0);
      const key = isDetachedDeckBrowser ? itemRefKey(currentItemRef) : currentPlaylistEntryId;
      if (key && createdSlideIndex !== null) updateVisibleSelectedSlideIndex(key, createdSlideIndex);
      setStatusText('Created slide');
    });
  }, [currentItemRef, currentPlaylistEntryId, isDetachedDeckBrowser, mutatePatch, runOperation, setStatusText, slides, updateVisibleSelectedSlideIndex]);

  const deleteSlide = useCallback(async (slideId: Id) => {
    if (slides.find((slide) => slide.id === slideId)?.runtimeBlank) return;
    if (!selectionKey) return;
    const deletedIndex = slides.findIndex((slide) => slide.id === slideId);
    await mutatePatch(() => castApi.deleteSlide(slideId));
    if (deletedIndex >= 0 && slides.length > 1) {
      const nextIndex = clamp(deletedIndex >= slides.length - 1 ? deletedIndex - 1 : deletedIndex, 0, slides.length - 2);
      updateVisibleSelectedSlideIndex(selectionKey, nextIndex);
    }
    setStatusText('Deleted slide');
  }, [mutatePatch, selectionKey, setStatusText, slides, updateVisibleSelectedSlideIndex]);

  const duplicateSlide = useCallback(async (slideId: Id) => {
    const sourceIndex = slides.findIndex((slide) => slide.id === slideId);
    if (sourceIndex < 0 || slides[sourceIndex]?.runtimeBlank) return;
    await mutatePatch(() => castApi.duplicateSlide(slideId));
    if (selectionKey) updateVisibleSelectedSlideIndex(selectionKey, sourceIndex + 1);
    setStatusText('Duplicated slide');
  }, [mutatePatch, selectionKey, setStatusText, slides, updateVisibleSelectedSlideIndex]);

  const moveSlide = useCallback(async (slideId: Id, direction: 'up' | 'down') => {
    const storedSlides = slides.filter((slide) => !slide.runtimeBlank);
    const sourceIndex = storedSlides.findIndex((slide) => slide.id === slideId);
    if (sourceIndex < 0) return;
    const newOrder = direction === 'up' ? sourceIndex - 1 : sourceIndex + 1;
    if (newOrder < 0 || newOrder >= storedSlides.length) return;
    await mutatePatch(() => castApi.setSlideOrder({ slideId, newOrder }));
    if (selectionKey) updateVisibleSelectedSlideIndex(selectionKey, newOrder + (slides[0]?.runtimeBlank === 'start' ? 1 : 0));
    setStatusText(direction === 'up' ? 'Moved slide up' : 'Moved slide down');
  }, [mutatePatch, selectionKey, setStatusText, slides, updateVisibleSelectedSlideIndex]);

  const reorderSlide = useCallback(async (slideId: Id, newOrder: number) => {
    const storedSlides = slides.filter((slide) => !slide.runtimeBlank);
    const sourceIndex = storedSlides.findIndex((slide) => slide.id === slideId);
    if (sourceIndex < 0) return;
    const prefix = slides[0]?.runtimeBlank === 'start' ? 1 : 0;
    const storedNewOrder = newOrder - prefix;
    if (sourceIndex === storedNewOrder) return;
    if (storedNewOrder < 0 || storedNewOrder >= storedSlides.length) return;
    await mutatePatch(() => castApi.setSlideOrder({ slideId, newOrder: storedNewOrder }));
    if (selectionKey) updateVisibleSelectedSlideIndex(selectionKey, newOrder);
    setStatusText('Reordered slide');
  }, [mutatePatch, selectionKey, setStatusText, slides, updateVisibleSelectedSlideIndex]);

  const updateCurrentSlideNotes = useCallback(async (notes: string) => {
    if (!currentSlide || currentSlide.runtimeBlank) return;
    await mutatePatch(() => castApi.updateSlideNotes({ slideId: currentSlide.id, notes }));
    setStatusText('Saved slide notes');
  }, [currentSlide, mutatePatch, setStatusText]);

  const updateCurrentSlideBackground = useCallback(async (background: SlideBackground | null) => {
    if (!currentSlide || currentSlide.runtimeBlank) return;
    await mutatePatch(() => castApi.updateSlideBackground({ slideId: currentSlide.id, background }));
    setStatusText('Updated slide background');
  }, [currentSlide, mutatePatch, setStatusText]);

  const setLyricBlankSlides = useCallback(async (mode: LyricBlankSlideMode) => {
    if (currentItemRef?.type !== 'lyric') return;
    await runOperation('Updating blank slides...', async () => {
      await mutatePatch(() => castApi.setLyricBlankSlides({ lyricId: currentItemRef.id, mode }));
      setStatusText('Updated blank slides');
    });
  }, [currentItemRef, mutatePatch, runOperation, setStatusText]);

  return {
    createSlide, setLyricBlankSlides, duplicateSlide, deleteSlide, moveSlide, reorderSlide,
    updateCurrentSlideNotes, updateCurrentSlideBackground,
  };
}
