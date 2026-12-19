import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { WorkbenchMode } from '../types/ui';
import { collectionSignature } from '../utils/staged-editor-utils';

interface StagedCollectionConfig<T extends { id: Id }> {
  persistedItems: T[];
  signatureOf: (item: T) => string;
  workbenchModeKey: WorkbenchMode;
  currentWorkbenchMode: WorkbenchMode;
}

interface StagedCollectionResult<T extends { id: Id }> {
  items: T[];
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
  setStagedItems: React.Dispatch<React.SetStateAction<T[] | null>>;
  setIsPushingChanges: (value: boolean) => void;
  registerAutoPush: (fn: () => void) => void;
}

export function useStagedCollection<T extends { id: Id }>({
  persistedItems,
  signatureOf,
  workbenchModeKey,
  currentWorkbenchMode,
}: StagedCollectionConfig<T>): StagedCollectionResult<T> {
  const [stagedItems, setStagedItemsRaw] = useState<T[] | null>(null);
  const stagedItemsRef = useRef<T[] | null>(null);
  const persistedItemsRef = useRef(persistedItems);
  stagedItemsRef.current = stagedItems;
  persistedItemsRef.current = persistedItems;
  const pastRef = useRef<T[][]>([]);
  const futureRef = useRef<T[][]>([]);
  const activeBatchRef = useRef<string | null>(null);
  const lastBatchRef = useRef<string | null>(null);
  const withHistoryBatch = useCallback(<R,>(batchId: string | undefined, action: () => R): R => {
    const previous = activeBatchRef.current;
    activeBatchRef.current = batchId ?? null;
    try { return action(); } finally { activeBatchRef.current = previous; }
  }, []);
  const [, setHistoryRevision] = useState(0);
  const setStagedItems = useCallback<React.Dispatch<React.SetStateAction<T[] | null>>>((value) => {
    const current = stagedItemsRef.current;
    const next = typeof value === 'function' ? value(current) : value;
    if (next === current) return;
    if (next === null) {
      pastRef.current = [];
      futureRef.current = [];
      lastBatchRef.current = null;
    } else if (collectionSignature(next, signatureOf) !== collectionSignature(current ?? persistedItemsRef.current, signatureOf)) {
      const batchId = activeBatchRef.current;
      if (!batchId || batchId !== lastBatchRef.current) {
        pastRef.current.push(current ?? persistedItemsRef.current);
        if (pastRef.current.length > 100) pastRef.current.shift();
        futureRef.current = [];
      }
      lastBatchRef.current = batchId;
    }
    stagedItemsRef.current = next;
    setStagedItemsRaw(next);
    setHistoryRevision((revision) => revision + 1);
  }, [signatureOf]);
  const undoDraft = useCallback(() => {
    const previous = pastRef.current.pop();
    if (!previous) return;
    lastBatchRef.current = null;
    futureRef.current.push(stagedItemsRef.current ?? persistedItemsRef.current);
    stagedItemsRef.current = previous;
    setStagedItemsRaw(previous);
    setHistoryRevision((revision) => revision + 1);
  }, []);
  const redoDraft = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    lastBatchRef.current = null;
    pastRef.current.push(stagedItemsRef.current ?? persistedItemsRef.current);
    stagedItemsRef.current = next;
    setStagedItemsRaw(next);
    setHistoryRevision((revision) => revision + 1);
  }, []);
  const [currentItemId, setCurrentItemId] = useState<Id | null>(null);
  const [isPushingChanges, setIsPushingChanges] = useState(false);
  const previousWorkbenchModeRef = useRef(currentWorkbenchMode);
  const autoPushRef = useRef<(() => void) | null>(null);

  const items = useMemo(() => stagedItems ?? persistedItems, [stagedItems, persistedItems]);

  const hasPendingChanges = useMemo(() => {
    if (!stagedItems) return false;
    return collectionSignature(stagedItems, signatureOf) !== collectionSignature(persistedItems, signatureOf);
  }, [persistedItems, signatureOf, stagedItems]);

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
