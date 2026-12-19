import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSlideItemRef, preserveThemeLocalRemovals, resolveLinkedSlideElements, stampExplicitOverrides } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, SlideElement } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import { cloneElements, slideElementsSignature } from '../../utils/staged-editor-utils';
import { buildSnapshotDiff } from '../element/element-history-utils';
import { useProjectContent } from '../use-project-content';
import { useWorkbench } from '../workbench-context';

import type { MutatePatch, SetStatusText, DeckEditorValue } from './asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';
import { createHistoryBatchId } from '../history-batch';

export function useDeckEditorValue({ workbenchMode, slideElementsBySlideId, projectSlides, presentationsById, lyricsById, themeForItem, pushDeckChangesRef, mutatePatch, setStatusText }: {
  workbenchMode: ReturnType<typeof useWorkbench>['state']['workbenchMode'];
  slideElementsBySlideId: ReturnType<typeof useProjectContent>['slideElementsBySlideId'];
  projectSlides: ReturnType<typeof useProjectContent>['slides'];
  presentationsById: ReturnType<typeof useProjectContent>['presentationsById'];
  lyricsById: ReturnType<typeof useProjectContent>['lyricsById'];
  themeForItem: (itemRef: ItemRef, themeId: Id) => EditorThemeSource | null;
  /** Written here so theme actions (detach) can flush staged slide edits first. */
  pushDeckChangesRef: { current: () => Promise<void> };
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
}): DeckEditorValue {
  const [stagedSlides, setStagedSlides] = useState<Record<Id, SlideElement[]>>({});
  const stagedSlidesRef = useRef(stagedSlides);
  stagedSlidesRef.current = stagedSlides;
  const pastRef = useRef<Array<Record<Id, SlideElement[]>>>([]);
  const futureRef = useRef<Array<Record<Id, SlideElement[]>>>([]);
  const activeBatchRef = useRef<string | null>(null);
  const lastBatchRef = useRef<string | null>(null);
  const withHistoryBatch = useCallback(<R,>(batchId: string | undefined, action: () => R): R => {
    const previous = activeBatchRef.current;
    activeBatchRef.current = batchId ?? null;
    try { return action(); } finally { activeBatchRef.current = previous; }
  }, []);
  const undoDraft = useCallback(() => {
    const previous = pastRef.current.pop();
    if (!previous) return;
    lastBatchRef.current = null;
    futureRef.current.push(stagedSlidesRef.current);
    stagedSlidesRef.current = previous;
    setStagedSlides(previous);
  }, []);
  const redoDraft = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    lastBatchRef.current = null;
    pastRef.current.push(stagedSlidesRef.current);
    stagedSlidesRef.current = next;
    setStagedSlides(next);
  }, []);
  const [isDeckPushingChanges, setIsDeckPushingChanges] = useState(false);
  const previousDeckModeRef = useRef(workbenchMode);
  const pushAfterExitRef = useRef(false);

  const persistedElementsBySlideId = useMemo(() => {
    const map = new Map<Id, SlideElement[]>();
    for (const [slideId, elements] of slideElementsBySlideId.entries()) {
      map.set(slideId, elements);
    }
    return map;
  }, [slideElementsBySlideId]);

  const deckHasPendingChanges = useMemo(() => {
    for (const slideId of Object.keys(stagedSlides)) {
      if (!persistedElementsBySlideId.has(slideId)) continue;
      const persisted = persistedElementsBySlideId.get(slideId) ?? [];
      const staged = stagedSlides[slideId] ?? [];
      if (slideElementsSignature(persisted) !== slideElementsSignature(staged)) return true;
    }
    return false;
  }, [persistedElementsBySlideId, stagedSlides]);

  const slideTheme = useCallback((slideId: Id) => {
    const slide = projectSlides.find((candidate) => candidate.id === slideId);
    const ref = slide ? getSlideItemRef(slide) : null;
    if (!ref) return null;
    const owner = ref.type === 'presentation' ? presentationsById.get(ref.id)
      : lyricsById.get(ref.id);
    return owner?.themeId ? themeForItem(ref, owner.themeId) : null;
  }, [lyricsById, presentationsById, projectSlides, themeForItem]);
  const resolvedEditorCache = useRef(new Map<Id, { input: SlideElement[]; theme: EditorThemeSource; output: SlideElement[] }>());
  const getSlideElements = useCallback((slideId: Id) => {
    const input = stagedSlides[slideId] ?? persistedElementsBySlideId.get(slideId) ?? [];
    const theme = slideTheme(slideId);
    if (!theme) return input;
    const cached = resolvedEditorCache.current.get(slideId);
    if (cached?.input === input && cached.theme === theme) return cached.output;
    const output = resolveLinkedSlideElements(theme, slideId, input);
    resolvedEditorCache.current.set(slideId, { input, theme, output });
    return output;
  }, [persistedElementsBySlideId, slideTheme, stagedSlides]);

  const replaceSlideElements = useCallback((slideId: Id, elements: SlideElement[]) => {
    const cloned = cloneElements(elements);
    const theme = slideTheme(slideId);
    const previous = getSlideElements(slideId);
    const staged = theme ? stampExplicitOverrides(theme,
      preserveThemeLocalRemovals(theme.elements, previous, cloned), previous) : cloned;
    const stored = stagedSlidesRef.current[slideId] ?? persistedElementsBySlideId.get(slideId) ?? [];
    if (slideElementsSignature(stored) === slideElementsSignature(staged)) return;
    const batchId = activeBatchRef.current;
    if (!batchId || batchId !== lastBatchRef.current) {
      pastRef.current.push(stagedSlidesRef.current);
      if (pastRef.current.length > 100) pastRef.current.shift();
      futureRef.current = [];
    }
    lastBatchRef.current = batchId;
    const next = { ...stagedSlidesRef.current, [slideId]: staged };
    stagedSlidesRef.current = next;
    setStagedSlides(next);
  }, [getSlideElements, persistedElementsBySlideId, slideTheme]);

  useEffect(() => {
    setStagedSlides((current) => {
      const stale = Object.keys(current).filter((slideId) => !persistedElementsBySlideId.has(slideId));
      if (stale.length === 0) return current;
      const next = { ...current };
      for (const slideId of stale) delete next[slideId];
      return next;
    });
  }, [persistedElementsBySlideId]);

  const deckPushPromiseRef = useRef<Promise<void> | null>(null);
  const pushDeckChanges = useCallback(async () => {
    if (deckPushPromiseRef.current) return deckPushPromiseRef.current;
    const pendingSlideIds = Object.keys(stagedSlides).filter((slideId) => {
      if (!persistedElementsBySlideId.has(slideId)) return false;
      const persisted = persistedElementsBySlideId.get(slideId) ?? [];
      const staged = stagedSlides[slideId] ?? [];
      return slideElementsSignature(persisted) !== slideElementsSignature(staged);
    });
    if (pendingSlideIds.length === 0) { setStagedSlides({}); pastRef.current = []; futureRef.current = []; lastBatchRef.current = null; return; }

    const run = (async () => {
      setIsDeckPushingChanges(true);
      try {
        const history = { batchId: createHistoryBatchId(), label: 'save slide changes' };
        // Each mutatePatch call applies its patch before the next runs,
        // keeping the renderer snapshot in sync across the sequence.
        for (const slideId of pendingSlideIds) {
          const persisted = persistedElementsBySlideId.get(slideId) ?? [];
          const staged = stagedSlides[slideId] ?? [];
          const diff = buildSnapshotDiff(persisted, staged);
          if (diff.deletes.length > 0) {
            await mutatePatch(() => castApi.deleteElementsBatch(diff.deletes), history);
          }
          if (diff.updates.length > 0) {
            await mutatePatch(() =>
              diff.updates.length === 1
                ? castApi.updateElement(diff.updates[0])
                : castApi.updateElementsBatch(diff.updates), history);
          }
          if (diff.creates.length > 0) {
            await mutatePatch(() =>
              diff.creates.length === 1
                ? castApi.createElement(diff.creates[0])
                : castApi.createElementsBatch(diff.creates), history);
          }
        }
        setStagedSlides((current) => {
          const next = { ...current };
          for (const id of pendingSlideIds) if (next[id] === stagedSlides[id]) delete next[id];
          return next;
        });
        pastRef.current = [];
        futureRef.current = [];
        lastBatchRef.current = null;
        setStatusText('Slide changes pushed');
      } finally {
        setIsDeckPushingChanges(false);
      }
    })();
    deckPushPromiseRef.current = run;
    try { await run; } finally { deckPushPromiseRef.current = null; }
  }, [mutatePatch, persistedElementsBySlideId, setStatusText, stagedSlides]);
  pushDeckChangesRef.current = pushDeckChanges;

  useEffect(() => {
    const previousMode = previousDeckModeRef.current;
    previousDeckModeRef.current = workbenchMode;
    if (workbenchMode === 'item-editor') {
      pushAfterExitRef.current = false;
      return;
    }
    if (previousMode === 'item-editor') pushAfterExitRef.current = true;
    if (!pushAfterExitRef.current || !deckHasPendingChanges || isDeckPushingChanges) return;
    // Canvas drafts can be staged during the exit commit. Wait for that render
    // to settle so the push includes them alongside existing staged changes.
    const timer = setTimeout(() => {
      pushAfterExitRef.current = false;
      // mutatePatch reports failures and leaves the staged edits available.
      void pushDeckChanges().catch(() => undefined);
    }, 0);
    return () => clearTimeout(timer);
  }, [deckHasPendingChanges, isDeckPushingChanges, pushDeckChanges, workbenchMode]);

  const deckValue = useMemo<DeckEditorValue>(() => ({
    hasPendingChanges: deckHasPendingChanges,
    isPushingChanges: isDeckPushingChanges,
    canUndo: pastRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    undoDraft,
    redoDraft,
    withHistoryBatch,
    getSlideElements,
    replaceSlideElements,
    pushChanges: pushDeckChanges,
  }), [getSlideElements, deckHasPendingChanges, isDeckPushingChanges, pushDeckChanges, replaceSlideElements,
    undoDraft, redoDraft, withHistoryBatch]);

  return deckValue;
}

