import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement, Stage } from '@lumacast/composition';
import { cloneElements, moveStagedItem } from '../../utils/staged-editor-utils';
import { createId } from '../../utils/create-id';
import { useStagedCollection } from '../../hooks/use-staged-collection';
import { useWorkbench } from '../workbench-context';

import type { MutatePatch, SetStatusText, StageEditorValue } from './asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';

export function useStageEditorValue({ persistedStages, workbenchMode, mutatePatch, setStatusText }: {
  persistedStages: Stage[];
  workbenchMode: ReturnType<typeof useWorkbench>['state']['workbenchMode'];
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
}): StageEditorValue {
  const stageStaged = useStagedCollection<Stage>({
    persistedItems: persistedStages,
    signatureOf: stageSignature,
    workbenchModeKey: 'stage-editor',
    currentWorkbenchMode: workbenchMode,
  });

  const stages = stageStaged.items;
  const [stageNameFocusRequest, setStageNameFocusRequest] = useState(0);

  const updateStageDraft = useCallback((input: { id: Id; name?: string; elements?: SlideElement[] }) => {
    stageStaged.setStagedItems((current) => {
      const source = current ?? persistedStages;
      return source.map((stage) => (
        stage.id === input.id
          ? {
            ...stage,
            name: input.name ?? stage.name,
            elements: input.elements ? cloneElements(input.elements) : stage.elements,
            updatedAt: new Date().toISOString(),
          }
          : stage
      ));
    });
  }, [persistedStages, stageStaged]);

  const replaceStageElements = useCallback((elements: SlideElement[]) => {
    if (!stageStaged.currentItemId) return;
    updateStageDraft({ id: stageStaged.currentItemId, elements });
  }, [stageStaged.currentItemId, updateStageDraft]);

  const createStageAction = useCallback(async () => {
    const now = new Date().toISOString();
    const stageId = createId();
    const draft: Stage = {
      id: stageId,
      slideId: `${stageId}:slide`,
      name: 'New Stage',
      width: 1920,
      height: 1080,
      order: (stages.at(-1)?.order ?? -1) + 1,
      elements: [],
      createdAt: now,
      updatedAt: now,
    };
    stageStaged.setStagedItems((current) => [...(current ?? persistedStages), draft]);
    stageStaged.setCurrentItemId(draft.id);
    setStatusText('Created stage');
    return draft.id;
  }, [persistedStages, setStatusText, stageStaged, stages]);

  const reorderStageAction = useCallback(async (stageId: Id, newOrder: number) => {
    stageStaged.setStagedItems((current) => (current ? moveStagedItem(current, stageId, newOrder) : current));
    await mutatePatch(() => castApi.setStageOrder(stageId, newOrder));
    setStatusText('Reordered stage');
  }, [mutatePatch, setStatusText, stageStaged]);

  const duplicateStageAction = useCallback((stageId: Id) => {
    const source = stages.find((stage) => stage.id === stageId);
    if (!source) return;
    const now = new Date().toISOString();
    const duplicate: Stage = {
      ...cloneStage(source),
      id: createId(),
      name: `${source.name} Copy`,
      order: (stages.at(-1)?.order ?? -1) + 1,
      createdAt: now,
      updatedAt: now,
    };
    stageStaged.setStagedItems((current) => [...(current ?? persistedStages), duplicate]);
    stageStaged.setCurrentItemId(duplicate.id);
    setStatusText('Duplicated stage');
  }, [persistedStages, setStatusText, stageStaged, stages]);

  const deleteCurrentStage = useCallback(async () => {
    if (!stageStaged.currentItemId) return;
    stageStaged.setStagedItems((current) => {
      const source = current ?? persistedStages;
      return source.filter((stage) => stage.id !== stageStaged.currentItemId);
    });
    setStatusText('Deleted stage');
  }, [persistedStages, setStatusText, stageStaged]);

  const deleteStageAction = useCallback(async (stageId: Id) => {
    stageStaged.setStagedItems((current) => {
      const source = current ?? persistedStages;
      return source.filter((stage) => stage.id !== stageId);
    });
    if (stageStaged.currentItemId === stageId) {
      stageStaged.setCurrentItemId(null);
    }
    setStatusText('Deleted stage');
  }, [persistedStages, setStatusText, stageStaged]);

  const requestStageNameFocus = useCallback((stageId: Id) => {
    stageStaged.setCurrentItemId(stageId);
    setStageNameFocusRequest((v) => v + 1);
  }, [stageStaged]);

  const pushStageChanges = useCallback(async () => {
    if (!stageStaged.stagedItems || stageStaged.isPushingChanges) return;
    const stagedStages = stageStaged.stagedItems;
    const stagedSig = stagedStages.map(stageSignature).join();
    const persistedSig = persistedStages.map(stageSignature).join();
    if (stagedSig === persistedSig) {
      stageStaged.setStagedItems(null);
      return;
    }

    stageStaged.setIsPushingChanges(true);
    try {
      let resolvedCurrentStageId = stageStaged.currentItemId;
      let knownStages = persistedStages;
      const persistedById = new Map(persistedStages.map((s) => [s.id, s]));
      const stagedById = new Map(stagedStages.map((s) => [s.id, s]));

      for (const stage of persistedStages) {
        if (stagedById.has(stage.id)) continue;
        const next = await mutatePatch(() => castApi.deleteStage(stage.id));
        knownStages = next.stages;
      }
      for (const stage of stagedStages) {
        if (persistedById.has(stage.id)) continue;
        const previousIds = new Set(knownStages.map((item) => item.id));
        const next = await mutatePatch(() => castApi.createStage({
          name: stage.name,
          width: stage.width,
          height: stage.height,
          elements: cloneElements(stage.elements),
        }));
        knownStages = next.stages;
        const createdStage = knownStages.find((item) => !previousIds.has(item.id)) ?? null;
        if (createdStage && resolvedCurrentStageId === stage.id) resolvedCurrentStageId = createdStage.id;
      }
      for (const stage of stagedStages) {
        if (!persistedById.has(stage.id)) continue;
        const persisted = persistedById.get(stage.id);
        if (!persisted || stageSignature(stage) === stageSignature(persisted)) continue;
        const next = await mutatePatch(() => castApi.updateStage({
          id: stage.id,
          name: stage.name,
          width: stage.width,
          height: stage.height,
          elements: cloneElements(stage.elements),
        }));
        knownStages = next.stages;
      }

      stageStaged.setStagedItems(null);
      const stillExists = resolvedCurrentStageId ? knownStages.some((s) => s.id === resolvedCurrentStageId) : false;
      if (!resolvedCurrentStageId || !stillExists) resolvedCurrentStageId = knownStages[0]?.id ?? null;
      stageStaged.setCurrentItemId(resolvedCurrentStageId);
      setStatusText('Stage changes pushed');
    } finally {
      stageStaged.setIsPushingChanges(false);
    }
  }, [stageStaged, mutatePatch, persistedStages, setStatusText]);

  useEffect(() => {
    // Auto-push runs when leaving the editor; mutatePatch already sets
    // 'Operation failed' on rejection (#221), so absorb the rethrow here.
    stageStaged.registerAutoPush(() => { void pushStageChanges().catch(() => undefined); });
  }, [stageStaged, pushStageChanges]);

  const stageValue = useMemo<StageEditorValue>(() => ({
    stages,
    currentStageId: stageStaged.currentItemId,
    currentStage: stageStaged.currentItem,
    hasPendingChanges: stageStaged.hasPendingChanges,
    isPushingChanges: stageStaged.isPushingChanges,
    nameFocusRequest: stageNameFocusRequest,
    setCurrentStageId: stageStaged.setCurrentItemId,
    updateStageDraft,
    replaceStageElements,
    createStage: createStageAction,
    duplicateStage: duplicateStageAction,
    deleteCurrentStage,
    deleteStage: deleteStageAction,
    reorderStage: reorderStageAction,
    requestNameFocus: requestStageNameFocus,
    pushChanges: pushStageChanges,
  }), [
    createStageAction, duplicateStageAction, stageStaged.currentItem, stageStaged.currentItemId,
    deleteCurrentStage, deleteStageAction, stageStaged.hasPendingChanges, stageStaged.isPushingChanges, stageNameFocusRequest,
    stages, pushStageChanges, replaceStageElements, reorderStageAction, stageStaged.setCurrentItemId, requestStageNameFocus, updateStageDraft,
  ]);

  return stageValue;
}

function stageSignature(stage: Stage): string {
  return JSON.stringify({ id: stage.id, name: stage.name, width: stage.width, height: stage.height, elements: stage.elements });
}

function cloneStage(stage: Stage): Stage {
  return JSON.parse(JSON.stringify(stage)) as Stage;
}

