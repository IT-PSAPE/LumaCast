import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { cloneElementsWithNewIds, type SlideElement } from '@lumacast/composition';
import type { AppSnapshot, ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import type { SnapshotPatch } from '@lumacast/protocol';
import type { HistoryOptions } from '../app-store';
import type { DraftHistory } from '../asset-editor/asset-editor-types';
import { buildSnapshotDiff } from './element-history-utils';
import { cloneElements, payloadSignature } from '../../utils/element-context-utils';
import { castApi } from '@renderer/runtime/cast-gateway';

const HISTORY_LIMIT = 100;
type DraftPatchMap = Record<Id, Partial<SlideElement>>;

function payloadMatchesBaseValue(
  draftPayload: Partial<SlideElement>['payload'],
  basePayload: SlideElement['payload'],
): boolean {
  return (
    payloadSignature((draftPayload as SlideElement['payload'] | undefined) ?? null) ===
    payloadSignature((basePayload as SlideElement['payload'] | undefined) ?? null)
  );
}

/**
 * How a draft override of each `SlideElement` field is reconciled against the
 * persisted base. `Record<keyof SlideElement, ...>` makes this exhaustive: add a
 * field to `SlideElement` and this fails to compile until you decide whether a
 * draft of it should clear when it equals base (`value`: strict equality,
 * `payload`: structural signature) or is never a draft (`identity`).
 */
const DRAFT_FIELD_COMPARISON: Record<keyof SlideElement, 'value' | 'payload' | 'identity'> = {
  id: 'identity',
  slideId: 'identity',
  type: 'identity',
  createdAt: 'identity',
  updatedAt: 'identity',
  sourceThemeElementId: 'identity',
  themeOverrideKeys: 'identity',
  x: 'value',
  y: 'value',
  width: 'value',
  height: 'value',
  rotation: 'value',
  opacity: 'value',
  zIndex: 'value',
  layer: 'value',
  payload: 'payload',
};

export const DRAFT_COMPARED_FIELDS = (Object.keys(DRAFT_FIELD_COMPARISON) as Array<keyof SlideElement>).filter(
  (field) => DRAFT_FIELD_COMPARISON[field] !== 'identity',
);

export function clearDraftElementsSyncedWithBase(currentDrafts: DraftPatchMap, baseElements: SlideElement[]): DraftPatchMap {
  if (Object.keys(currentDrafts).length === 0) return currentDrafts;
  const baseById = new Map<Id, SlideElement>(baseElements.map((element) => [element.id, element]));
  const next = { ...currentDrafts };
  let changed = false;

  for (const id of Object.keys(currentDrafts)) {
    const currentPatch = next[id];
    if (!currentPatch) continue;
    const baseElement = baseById.get(id);
    if (!baseElement) {
      delete next[id];
      changed = true;
      continue;
    }
    const remainingPatch: Partial<SlideElement> = { ...currentPatch };
    let patchChanged = false;

    for (const field of DRAFT_COMPARED_FIELDS) {
      const draftValue = currentPatch[field];
      if (typeof draftValue === 'undefined') continue;
      const matchesBase = field === 'payload'
        ? payloadMatchesBaseValue(currentPatch.payload, baseElement.payload)
        : draftValue === baseElement[field];
      if (!matchesBase) continue;
      delete remainingPatch[field];
      patchChanged = true;
    }
    if (!patchChanged) continue;

    changed = true;
    if (Object.keys(remainingPatch).length === 0) delete next[id];
    else next[id] = remainingPatch;
  }

  return changed ? next : currentDrafts;
}

function changesElement(update: ElementUpdateInput, element: SlideElement): boolean {
  const fields = ['x', 'y', 'width', 'height', 'rotation', 'opacity', 'zIndex', 'layer'] as const;
  return fields.some((field) => update[field] !== undefined && update[field] !== element[field])
    || (update.payload !== undefined && payloadSignature(update.payload) !== payloadSignature(element.payload))
    || (update.themeOverrideKeys !== undefined
      && JSON.stringify(update.themeOverrideKeys ?? null) !== JSON.stringify(element.themeOverrideKeys ?? null));
}

interface UseElementHistoryInput {
  baseElements: SlideElement[];
  effectiveElements: SlideElement[];
  activeEditorEntityId: Id | null;
  hasActiveEditorSource: boolean;
  historyKey: string | null;
  selectedElementIds: Id[];
  mutatePatch: (action: () => Promise<SnapshotPatch>, history?: HistoryOptions) => Promise<AppSnapshot>;
  setStatusText: (text: string) => void;
  selectElements: (ids: Id[]) => void;
  setDraftElements: React.Dispatch<React.SetStateAction<Record<Id, Partial<SlideElement>>>>;
  setCanvasInteracting: React.Dispatch<React.SetStateAction<boolean>>;
  saveElementUpdates: (updates: ElementUpdateInput[]) => Promise<void>;
  replaceElements?: (elements: SlideElement[]) => Promise<void>;
  globalUndo: () => Promise<void>;
  globalRedo: () => Promise<void>;
  draftHistory?: DraftHistory;
}

// Clipboard is module-scoped so a copy in one context survives navigating to
// another scene/slide/theme/stage/overlay. Element ids are regenerated on
// paste, so cross-context insertion never collides.
const clipboardRef: { current: SlideElement[] } = { current: [] };

export function useElementHistory({
  baseElements,
  effectiveElements,
  activeEditorEntityId,
  hasActiveEditorSource,
  historyKey,
  selectedElementIds,
  mutatePatch,
  setStatusText,
  selectElements,
  setDraftElements,
  setCanvasInteracting,
  saveElementUpdates,
  replaceElements,
  globalUndo,
  globalRedo,
  draftHistory,
}: UseElementHistoryInput) {
  const historyPastRef = useRef<SlideElement[][]>([]);
  const historyFutureRef = useRef<SlideElement[][]>([]);
  const historyKeyRef = useRef(historyKey);
  historyKeyRef.current = historyKey;
  const pasteCountRef = useRef(0);
  const lastNudgeBatchRef = useRef<string | null>(null);
  const [localHistoryFlags, setLocalHistoryFlags] = useState({ canUndo: false, canRedo: false });
  const syncLocalHistoryFlags = useCallback(() => {
    setLocalHistoryFlags({ canUndo: historyPastRef.current.length > 0, canRedo: historyFutureRef.current.length > 0 });
  }, []);

  useEffect(() => {
    historyPastRef.current = [];
    historyFutureRef.current = [];
    pasteCountRef.current = 0;
    lastNudgeBatchRef.current = null;
    syncLocalHistoryFlags();
  }, [historyKey, syncLocalHistoryFlags]);

  useEffect(() => {
    setDraftElements((current) => clearDraftElementsSyncedWithBase(current, baseElements));
  }, [baseElements, setDraftElements]);

  const recordHistorySnapshot = useCallback((snapshot: SlideElement[]) => {
    if (!replaceElements || draftHistory) return;
    historyPastRef.current.push(snapshot);
    if (historyPastRef.current.length > HISTORY_LIMIT) historyPastRef.current.shift();
    historyFutureRef.current = [];
    syncLocalHistoryFlags();
  }, [draftHistory, replaceElements, syncLocalHistoryFlags]);

  const pushHistorySnapshot = useCallback(() => {
    recordHistorySnapshot(cloneElements(baseElements));
  }, [baseElements, recordHistorySnapshot]);

  const applySnapshot = useCallback(async (target: SlideElement[]) => {
    if (replaceElements) {
      await replaceElements(target);
      setDraftElements({});
      setCanvasInteracting(false);
      return;
    }
    const diff = buildSnapshotDiff(baseElements, target);
    if (diff.creates.length === 0 && diff.updates.length === 0 && diff.deletes.length === 0) return;
    // Each batch returns a patch; mutatePatch applies it and queues the
    // next call so the snapshotRef stays correct for subsequent operations.
    if (diff.deletes.length > 0) await mutatePatch(() => castApi.deleteElementsBatch(diff.deletes));
    if (diff.updates.length > 0) await mutatePatch(() => castApi.updateElementsBatch(diff.updates));
    if (diff.creates.length > 0) await mutatePatch(() => castApi.createElementsBatch(diff.creates));
    setDraftElements({});
    setCanvasInteracting(false);
  }, [baseElements, mutatePatch, replaceElements, setCanvasInteracting, setDraftElements]);

  const commitElementUpdates = useCallback(async (updates: ElementUpdateInput[], withHistory = true, historyBatchId?: string) => {
    const changed = updates.filter((update) => {
      const element = baseElements.find((candidate) => candidate.id === update.id);
      return element && changesElement(update, element);
    });
    if (changed.length === 0) return;
    // Capture the state before the write, and publish it only after the write
    // succeeds. Failed writes must not consume an undo step or discard redo.
    const snapshot = withHistory && replaceElements && !draftHistory && historyBatchId !== lastNudgeBatchRef.current
      ? cloneElements(baseElements) : null;
    const key = historyKey;
    if (replaceElements) {
      if (draftHistory) await draftHistory.withHistoryBatch(historyBatchId, () => saveElementUpdates(changed));
      else await saveElementUpdates(changed);
    }
    else await mutatePatch(() => changed.length === 1
      ? castApi.updateElement(changed[0]) : castApi.updateElementsBatch(changed),
    historyBatchId ? { batchId: historyBatchId, label: 'move object' } : undefined);
    if (snapshot && historyKeyRef.current === key) recordHistorySnapshot(snapshot);
    lastNudgeBatchRef.current = historyBatchId ?? null;
  }, [baseElements, draftHistory, historyKey, mutatePatch, recordHistorySnapshot, replaceElements, saveElementUpdates]);

  const copySelection = useCallback((elementIds: readonly Id[] = selectedElementIds): boolean => {
    const targets = baseElements.filter((element) => elementIds.includes(element.id));
    if (targets.length === 0 || targets.length !== elementIds.length) return false;
    clipboardRef.current = cloneElements(targets);
    pasteCountRef.current = 0;
    setStatusText(`Copied ${targets.length} object(s)`);
    return true;
  }, [baseElements, selectedElementIds, setStatusText]);

  const insertClonedElements = useCallback(async (sources: SlideElement[], offset: { x: number; y: number }) => {
    if (!hasActiveEditorSource || !activeEditorEntityId || sources.length === 0) return [] as Id[];
    pushHistorySnapshot();
    const timestamp = new Date().toISOString();
    const copies = cloneElementsWithNewIds(sources, activeEditorEntityId, timestamp, { detachFromTheme: true });
    const creates: ElementCreateInput[] = copies.map((element) => ({
      id: element.id,
      slideId: activeEditorEntityId,
      type: element.type,
      x: element.x + offset.x,
      y: element.y + offset.y,
      width: element.width,
      height: element.height,
      rotation: element.rotation,
      opacity: element.opacity,
      zIndex: element.zIndex,
      layer: element.layer,
      payload: element.payload,
    }));
    if (replaceElements) {
      await replaceElements([...baseElements, ...creates.map((input) => ({
        id: input.id!,
        slideId: input.slideId,
        type: input.type,
        x: input.x,
        y: input.y,
        width: input.width,
        height: input.height,
        rotation: input.rotation ?? 0,
        opacity: input.opacity ?? 1,
        zIndex: input.zIndex ?? 0,
        layer: input.layer ?? 'content',
        payload: input.payload,
        createdAt: timestamp,
        updatedAt: timestamp,
      }))]);
    } else {
      await mutatePatch(() => castApi.createElementsBatch(creates));
    }
    return creates.map((input) => input.id!);
  }, [activeEditorEntityId, baseElements, hasActiveEditorSource, mutatePatch, pushHistorySnapshot, replaceElements]);

  const pasteSelection = useCallback(async () => {
    if (!hasActiveEditorSource || !activeEditorEntityId || clipboardRef.current.length === 0) return;
    pasteCountRef.current += 1;
    const offset = 24 * pasteCountRef.current;
    const newIds = await insertClonedElements(clipboardRef.current, { x: offset, y: offset });
    if (newIds.length === 0) return;
    selectElements([...newIds].reverse());
    setStatusText(`Pasted ${newIds.length} object(s)`);
  }, [activeEditorEntityId, hasActiveEditorSource, insertClonedElements, selectElements, setStatusText]);

  const duplicateSelection = useCallback(async (elementIds: readonly Id[] = selectedElementIds, offset = { x: 24, y: 24 }) => {
    const targets = baseElements.filter((element) => elementIds.includes(element.id));
    if (targets.length === 0) return;
    const newIds = await insertClonedElements(targets, offset);
    if (newIds.length === 0) return;
    selectElements([...newIds].reverse());
    setStatusText(`Duplicated ${newIds.length} object(s)`);
  }, [baseElements, insertClonedElements, selectElements, selectedElementIds, setStatusText]);

  const nudgeSelection = useCallback(async (dx: number, dy: number, historyBatchId?: string) => {
    const targets = effectiveElements.filter((element) => selectedElementIds.includes(element.id)
      && !element.payload.locked && element.payload.visible !== false);
    if (targets.length === 0) return;
    const updates = targets.map((element) => ({ id: element.id, x: element.x + dx, y: element.y + dy }));
    await commitElementUpdates(updates, true, historyBatchId);
  }, [commitElementUpdates, effectiveElements, selectedElementIds]);

  const undo = useCallback(async () => {
    if (draftHistory) {
      draftHistory.undoDraft();
      setDraftElements({});
      setCanvasInteracting(false);
      return;
    }
    if (!replaceElements) return globalUndo();
    const target = historyPastRef.current.pop();
    if (!target) return;
    try {
      await applySnapshot(target);
      historyFutureRef.current.push(cloneElements(baseElements));
      syncLocalHistoryFlags();
      setStatusText('Undo edit object');
    } catch (error) { historyPastRef.current.push(target); throw error; }
  }, [applySnapshot, baseElements, draftHistory, globalUndo, replaceElements, setCanvasInteracting, setDraftElements, setStatusText, syncLocalHistoryFlags]);

  const redo = useCallback(async () => {
    if (draftHistory) {
      draftHistory.redoDraft();
      setDraftElements({});
      setCanvasInteracting(false);
      return;
    }
    if (!replaceElements) return globalRedo();
    const target = historyFutureRef.current.pop();
    if (!target) return;
    try {
      await applySnapshot(target);
      historyPastRef.current.push(cloneElements(baseElements));
      syncLocalHistoryFlags();
      setStatusText('Redo edit object');
    } catch (error) { historyFutureRef.current.push(target); throw error; }
  }, [applySnapshot, baseElements, draftHistory, globalRedo, replaceElements, setCanvasInteracting, setDraftElements, setStatusText, syncLocalHistoryFlags]);

  return useMemo(() => ({
    pushHistorySnapshot,
    commitElementUpdates,
    copySelection,
    pasteSelection,
    duplicateSelection,
    nudgeSelection,
    undo,
    redo,
    canUndo: draftHistory?.canUndo ?? (replaceElements ? localHistoryFlags.canUndo : false),
    canRedo: draftHistory?.canRedo ?? (replaceElements ? localHistoryFlags.canRedo : false),
    undoLabel: draftHistory?.canUndo || (replaceElements && localHistoryFlags.canUndo) ? 'Undo edit draft' : 'Undo',
    redoLabel: draftHistory?.canRedo || (replaceElements && localHistoryFlags.canRedo) ? 'Redo edit draft' : 'Redo',
  }), [
    commitElementUpdates,
    copySelection,
    duplicateSelection,
    nudgeSelection,
    pasteSelection,
    pushHistorySnapshot,
    redo,
    undo,
    localHistoryFlags,
    draftHistory,
    replaceElements,
  ]);
}

export function hasClipboardContent(): boolean {
  return clipboardRef.current.length > 0;
}
