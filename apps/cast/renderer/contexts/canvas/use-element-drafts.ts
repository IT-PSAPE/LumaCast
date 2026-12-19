import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { sortElements } from '../../utils/slides';
import { cloneElements } from '../../utils/element-context-utils';
import { useDeckEditor } from '../asset-editor/asset-editor-context';
import { EMPTY_SLIDE_ELEMENTS, removeDraftPatchesForElements } from './canvas-helpers';

export type DraftElementMap = Record<Id, Partial<SlideElement>>;

/**
 * Draft element patches layered over the active editor source, plus the
 * deck-editor slide snapshots that commit a slide's drafts when the editor
 * moves to another slide or leaves the deck editor.
 */
export function useElementDrafts(activeEditorSource: ActiveEditorSource) {
  const { replaceSlideElements } = useDeckEditor();
  const [draftElements, setDraftElementsState] = useState<DraftElementMap>({});
  const [isCanvasInteracting, setCanvasInteracting] = useState(false);
  const previousSlideIdRef = useRef<Id | null>(null);
  const deckSlideSnapshotsRef = useRef<Map<Id, SlideElement[]>>(new Map());

  const isDeckEdit = activeEditorSource.mode === 'item-editor';
  const currentDeckSlideId = activeEditorSource.mode === 'item-editor' ? activeEditorSource.meta.slideId : null;
  const baseElements = useMemo(() => sortElements(activeEditorSource.elements), [activeEditorSource.elements]);
  const effectiveElements = useMemo(
    () => sortElements(baseElements.map((element) => ({ ...element, ...(draftElements[element.id] ?? {}) }))),
    [baseElements, draftElements],
  );

  const draftElementsRef = useRef(draftElements);
  const baseElementsRef = useRef(baseElements);
  const currentDeckSlideIdRef = useRef<Id | null>(currentDeckSlideId);
  const isDeckEditRef = useRef(isDeckEdit);
  draftElementsRef.current = draftElements;
  baseElementsRef.current = baseElements;
  currentDeckSlideIdRef.current = currentDeckSlideId;
  isDeckEditRef.current = isDeckEdit;

  const setDraftElements = useCallback<React.Dispatch<React.SetStateAction<DraftElementMap>>>((nextDrafts) => {
    const resolvedDrafts = typeof nextDrafts === 'function' ? nextDrafts(draftElementsRef.current) : nextDrafts;
    draftElementsRef.current = resolvedDrafts;
    if (isDeckEditRef.current && currentDeckSlideIdRef.current) {
      deckSlideSnapshotsRef.current.set(
        currentDeckSlideIdRef.current,
        sortElements(baseElementsRef.current.map((element) => ({ ...element, ...(resolvedDrafts[element.id] ?? {}) }))),
      );
    }
    setDraftElementsState(resolvedDrafts);
  }, []);

  useLayoutEffect(() => {
    if (!isDeckEdit || !currentDeckSlideId) return;
    deckSlideSnapshotsRef.current.set(currentDeckSlideId, effectiveElements);
  }, [currentDeckSlideId, effectiveElements, isDeckEdit]);

  useLayoutEffect(() => {
    const previousSlideId = previousSlideIdRef.current;
    const previousSlideElements = previousSlideId
      ? deckSlideSnapshotsRef.current.get(previousSlideId) ?? EMPTY_SLIDE_ELEMENTS
      : EMPTY_SLIDE_ELEMENTS;

    if (previousSlideId && (!isDeckEdit || previousSlideId !== currentDeckSlideId)) {
      const committedSlideElements = cloneElements(previousSlideElements);
      replaceSlideElements(previousSlideId, committedSlideElements);
      setDraftElementsState((current) => removeDraftPatchesForElements(current, committedSlideElements));
      deckSlideSnapshotsRef.current.delete(previousSlideId);
    }

    if (!isDeckEdit) {
      previousSlideIdRef.current = null;
      deckSlideSnapshotsRef.current.clear();
      return;
    }

    previousSlideIdRef.current = currentDeckSlideId;
  }, [currentDeckSlideId, isDeckEdit, replaceSlideElements]);

  return {
    baseElements, effectiveElements, draftElements, setDraftElements,
    isCanvasInteracting, setCanvasInteracting,
    isDeckEdit, currentDeckSlideId,
  };
}
