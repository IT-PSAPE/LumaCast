import { useEffect, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import type { SnapshotPatch } from '@lumacast/protocol';
import { useStagedCollection } from '../../hooks/use-staged-collection';
import type { WorkbenchMode } from '../../types/ui';
import { mergeItem, moveStagedItem } from '../../utils/staged-editor-utils';
import { useStableActions } from '../use-stable-actions';
import type { MutatePatch, SetStatusText } from './asset-editor-types';
import { commitPatch } from '../committed-patch';
import { createHistoryBatchId } from '../history-batch';

type StagedAsset = { id: Id; elements: SlideElement[] };

export interface StagedAssetListSpec<T extends StagedAsset> {
  /** Lower-case singular, spelled into status messages ("Created overlay"). */
  noun: string;
  persistedItems: T[];
  workbenchMode: WorkbenchMode;
  /** The workbench mode this list is edited in; leaving it auto-pushes pending changes. */
  workbenchModeKey: WorkbenchMode;
  signatureOf: (item: T) => string;
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
  api: {
    remove: (id: Id) => Promise<SnapshotPatch>;
    create: (item: T) => Promise<SnapshotPatch>;
    update: (item: T) => Promise<SnapshotPatch>;
    setOrder: (id: Id, order: number) => Promise<SnapshotPatch>;
    /** The rows of this list among those a write changed, or in the whole project. */
    itemsOf: (rows: SnapshotPatch['upserts']) => T[] | undefined;
  };
}

/**
 * The staged-edit machine shared by the overlay and stage editors: drafts live
 * in a staged copy of the persisted list and are pushed to main in one pass
 * (delete removed, create new, update changed) when the user leaves the editor.
 */
export function useStagedAssetList<T extends StagedAsset>({
  noun,
  persistedItems,
  workbenchMode,
  workbenchModeKey,
  signatureOf,
  mutatePatch,
  setStatusText,
  api,
}: StagedAssetListSpec<T>) {
  const staged = useStagedCollection<T>({
    persistedItems,
    signatureOf,
    combine: mergeItem,
    workbenchModeKey,
    currentWorkbenchMode: workbenchMode,
  });
  const [nameFocusRequest, setNameFocusRequest] = useState(0);
  const capitalizedNoun = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;

  const actions = useStableActions({
    updateItem: (id: Id, update: (item: T) => T) => {
      staged.setStagedItems((current, persisted) => (current ?? persisted).map((item) => (item.id === id ? update(item) : item)));
    },

    /** Appends a new draft, selects it, and reports `message`. */
    addDraft: (draft: T, message: string) => {
      staged.setStagedItems((current, persisted) => [...(current ?? persisted), draft]);
      staged.setCurrentItemId(draft.id);
      setStatusText(message);
    },

    deleteCurrent: async () => {
      if (!staged.currentItemId) return;
      staged.setStagedItems((current, persisted) => (current ?? persisted).filter((item) => item.id !== staged.currentItemId));
      setStatusText(`Deleted ${noun}`);
    },

    deleteById: async (id: Id) => {
      staged.setStagedItems((current, persisted) => (current ?? persisted).filter((item) => item.id !== id));
      if (staged.currentItemId === id) staged.setCurrentItemId(null);
      setStatusText(`Deleted ${noun}`);
    },

    reorder: async (id: Id, newOrder: number) => {
      staged.setStagedItems((current) => (current ? moveStagedItem(current, id, newOrder) : current));
      await mutatePatch(() => api.setOrder(id, newOrder));
      setStatusText(`Reordered ${noun}`);
    },

    requestNameFocus: (id: Id) => {
      staged.setCurrentItemId(id);
      setNameFocusRequest((value) => value + 1);
    },

    push: async () => {
      if (!staged.stagedItems || staged.isPushingChanges) return;
      const stagedItems = staged.stagedItems;
      if (!staged.hasPendingChanges) {
        staged.setStagedItems(null);
        return;
      }

      staged.setIsPushingChanges(true);
      const createdByDraftId = new Map<Id, T>();
      try {
        const history = { batchId: createHistoryBatchId(), label: `save ${noun} changes` };
        let resolvedCurrentId = staged.currentItemId;
        let knownItems = persistedItems;
        const persistedById = new Map(persistedItems.map((item) => [item.id, item]));
        const stagedById = new Map(stagedItems.map((item) => [item.id, item]));

        for (const item of persistedItems) {
          if (stagedById.has(item.id)) continue;
          knownItems = api.itemsOf(await mutatePatch(() => api.remove(item.id), history)) ?? [];
        }
        for (const item of stagedItems) {
          if (persistedById.has(item.id)) continue;
          const created = api.itemsOf((await commitPatch(mutatePatch, () => api.create(item), history)).upserts)?.[0];
          if (!created) continue;
          createdByDraftId.set(item.id, created);
          knownItems = [...knownItems, created];
          if (resolvedCurrentId === item.id) resolvedCurrentId = created.id;
        }
        for (const item of stagedItems) {
          const persisted = persistedById.get(item.id);
          if (!persisted || signatureOf(item) === signatureOf(persisted)) continue;
          knownItems = api.itemsOf(await mutatePatch(() => api.update(item), history)) ?? [];
        }

        staged.setStagedItems(null);
        const stillExists = resolvedCurrentId ? knownItems.some((item) => item.id === resolvedCurrentId) : false;
        if (!resolvedCurrentId || !stillExists) resolvedCurrentId = knownItems[0]?.id ?? null;
        staged.setCurrentItemId(resolvedCurrentId);
        setStatusText(`${capitalizedNoun} changes pushed`);
      } catch (error) {
        // What was created stays created. The draft continues from there, so a retry does not add it again.
        if (createdByDraftId.size > 0) {
          const createdIds = new Set([...createdByDraftId.values()].map((item) => item.id));
          staged.setStagedItems((current) => current
            ?.filter((item) => !createdIds.has(item.id))
            .map((item) => createdByDraftId.get(item.id) ?? item) ?? null);
          staged.setCurrentItemId((current) => (current && createdByDraftId.get(current)?.id) ?? current);
        }
        throw error;
      } finally {
        staged.setIsPushingChanges(false);
      }
    },
  });

  const { registerAutoPush } = staged;
  useEffect(() => {
    // Auto-push runs when leaving the editor; mutatePatch already sets
    // 'Operation failed' on rejection (#221), so absorb the rethrow here.
    registerAutoPush(() => { void actions.push().catch(() => undefined); });
  }, [registerAutoPush, actions]);

  return {
    items: staged.items,
    currentId: staged.currentItemId,
    current: staged.currentItem,
    hasPendingChanges: staged.hasPendingChanges,
    isPushingChanges: staged.isPushingChanges,
    canUndo: staged.canUndo,
    canRedo: staged.canRedo,
    undoDraft: staged.undoDraft,
    redoDraft: staged.redoDraft,
    withHistoryBatch: staged.withHistoryBatch,
    nameFocusRequest,
    setCurrentId: staged.setCurrentItemId,
    actions,
  };
}
