import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { isProjectOpen, useOpenProject, useResetOnProjectSwitch, useUnsavedWork } from '../contexts/use-project-switch';
import type { WorkbenchMode } from '../types/ui';
import { collectionSignature, mergeDraft, type Draft } from '../utils/staged-editor-utils';

interface StagedCollectionConfig<T extends { id: Id }> {
  persistedItems: T[];
  signatureOf: (item: T) => string;
  /** Settles an item that this operator and another both changed. Without it this operator's wins. */
  combine?: (before: T, mine: T, saved: T) => T;
  workbenchModeKey: WorkbenchMode;
  currentWorkbenchMode: WorkbenchMode;
}

/** An update is built from the items it is given. Any others may be older, and would undo what others did since. */
type StagedUpdate<T> = T[] | null | ((current: T[] | null, persisted: T[]) => T[] | null);

interface StagedCollectionResult<T extends { id: Id }> {
  items: T[];
  /** The draft as it would be saved: the operator's edits over whatever anyone else has saved since. */
  stagedItems: T[] | null;
  currentItemId: Id | null;
  currentItem: T | null;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoDraft: () => void;
  redoDraft: () => void;
  withHistoryBatch: <R>(batchId: string | undefined, action: () => R) => R;
  setCurrentItemId: React.Dispatch<React.SetStateAction<Id | null>>;
  setStagedItems: (value: StagedUpdate<T>) => void;
  setIsPushingChanges: (value: boolean) => void;
  registerAutoPush: (fn: () => void) => void;
}

export function useStagedCollection<T extends { id: Id }>({
  persistedItems,
  signatureOf,
  combine,
  workbenchModeKey,
  currentWorkbenchMode,
}: StagedCollectionConfig<T>): StagedCollectionResult<T> {
  const project = useOpenProject();
  const [draft, setDraft] = useState<Draft<T> | null>(null);
  const draftRef = useRef<Draft<T> | null>(null);
  const persistedItemsRef = useRef(persistedItems);
  draftRef.current = draft;
  persistedItemsRef.current = persistedItems;
  const [isPushingChanges, setIsPushingChanges] = useState(false);
  const same = useCallback((a: T, b: T) => signatureOf(a) === signatureOf(b), [signatureOf]);
  const merged = useMemo(() => (draft ? mergeDraft(draft, persistedItems, same, combine) : null), [combine, draft, persistedItems, same]);
  // A push saves the draft piece by piece. Merging those pieces back in would show them twice.
  const heldRef = useRef(merged);
  if (!isPushingChanges || !merged) heldRef.current = merged;
  const stagedItems = heldRef.current;
  const pastRef = useRef<Draft<T>[]>([]);
  const futureRef = useRef<Draft<T>[]>([]);
  const activeBatchRef = useRef<string | null>(null);
  const lastBatchRef = useRef<string | null>(null);
  const withHistoryBatch = useCallback(<R,>(batchId: string | undefined, action: () => R): R => {
    const previous = activeBatchRef.current;
    activeBatchRef.current = batchId ?? null;
    try { return action(); } finally { activeBatchRef.current = previous; }
  }, []);
  const [, setHistoryRevision] = useState(0);
  useResetOnProjectSwitch(() => {
    draftRef.current = null;
    setDraft(null);
    pastRef.current = [];
    futureRef.current = [];
    lastBatchRef.current = null;
  });
  const setStagedItems = useCallback((value: StagedUpdate<T>) => {
    if (!isProjectOpen(project)) return;
    const persisted = persistedItemsRef.current;
    const currentDraft = draftRef.current;
    const current = currentDraft && mergeDraft(currentDraft, persisted, same, combine);
    const next = typeof value === 'function' ? value(current, persisted) : value;
    if (next === current) return;
    const previous = currentDraft ?? { items: persisted, base: persisted };
    if (next === null) {
      pastRef.current = [];
      futureRef.current = [];
      lastBatchRef.current = null;
    } else if (collectionSignature(next, signatureOf) !== collectionSignature(current ?? persisted, signatureOf)) {
      const batchId = activeBatchRef.current;
      if (!batchId || batchId !== lastBatchRef.current) {
        pastRef.current.push(previous);
        if (pastRef.current.length > 100) pastRef.current.shift();
        futureRef.current = [];
      }
      lastBatchRef.current = batchId;
    }
    const staged = next && { items: next, base: persisted };
    draftRef.current = staged;
    setDraft(staged);
    setHistoryRevision((revision) => revision + 1);
  }, [combine, project, same, signatureOf]);
  const undoDraft = useCallback(() => {
    const previous = pastRef.current.pop();
    if (!previous) return;
    lastBatchRef.current = null;
    futureRef.current.push(draftRef.current ?? { items: persistedItemsRef.current, base: persistedItemsRef.current });
    draftRef.current = previous;
    setDraft(previous);
    setHistoryRevision((revision) => revision + 1);
  }, []);
  const redoDraft = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    lastBatchRef.current = null;
    pastRef.current.push(draftRef.current ?? { items: persistedItemsRef.current, base: persistedItemsRef.current });
    draftRef.current = next;
    setDraft(next);
    setHistoryRevision((revision) => revision + 1);
  }, []);
  const [currentItemId, setCurrentItemId] = useState<Id | null>(null);
  const previousWorkbenchModeRef = useRef(currentWorkbenchMode);
  const autoPushRef = useRef<(() => void) | null>(null);

  const items = useMemo(() => stagedItems ?? persistedItems, [stagedItems, persistedItems]);

  const hasPendingChanges = useMemo(() => {
    if (!stagedItems) return false;
    // Order is saved as it changes, so it never waits for a push.
    const signatures = (items: T[]) => JSON.stringify(items.map(signatureOf).sort());
    return signatures(stagedItems) !== signatures(persistedItems);
  }, [persistedItems, signatureOf, stagedItems]);
  useUnsavedWork(hasPendingChanges);

  useEffect(() => {
    if (items.length === 0) {
      setCurrentItemId(null);
      return;
    }
    if (!currentItemId || !items.some((item) => item.id === currentItemId)) {
      setCurrentItemId(items[0]?.id ?? null);
    }
  }, [currentItemId, items]);

  const currentItem = useMemo(
    () => items.find((item) => item.id === currentItemId) ?? null,
    [currentItemId, items],
  );

  const registerAutoPush = useCallback((fn: () => void) => {
    autoPushRef.current = fn;
  }, []);

  useEffect(() => {
    const previousWorkbenchMode = previousWorkbenchModeRef.current;
    previousWorkbenchModeRef.current = currentWorkbenchMode;
    if (previousWorkbenchMode !== workbenchModeKey || currentWorkbenchMode === workbenchModeKey) return;
    if (!hasPendingChanges || isPushingChanges) return;
    autoPushRef.current?.();
  }, [currentWorkbenchMode, hasPendingChanges, isPushingChanges, workbenchModeKey]);

  return {
    items,
    stagedItems,
    currentItemId,
    currentItem,
    hasPendingChanges,
    isPushingChanges,
    canUndo: pastRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    undoDraft,
    redoDraft,
    withHistoryBatch,
    setCurrentItemId,
    setStagedItems,
    setIsPushingChanges,
    registerAutoPush,
  };
}
