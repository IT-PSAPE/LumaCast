import { useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement, Stage } from '@lumacast/composition';
import { cloneElements } from '../../utils/staged-editor-utils';
import { createId } from '../../utils/create-id';
import { useWorkbench } from '../workbench-context';
import { useStableActions } from '../use-stable-actions';
import { useStagedAssetList } from './use-staged-asset-list';

import type { MutatePatch, SetStatusText, StageEditorValue } from './asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';

export function useStageEditorValue({ persistedStages, workbenchMode, mutatePatch, setStatusText }: {
  persistedStages: Stage[];
  workbenchMode: ReturnType<typeof useWorkbench>['state']['workbenchMode'];
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
}): StageEditorValue {
  const list = useStagedAssetList<Stage>({
    noun: 'stage',
    persistedItems: persistedStages,
    workbenchMode,
    workbenchModeKey: 'stage-editor',
    signatureOf: stageSignature,
    mutatePatch,
    setStatusText,
    api: {
      remove: (id) => castApi.deleteStage(id),
      create: (stage) => castApi.createStage({
        name: stage.name,
        width: stage.width,
        height: stage.height,
        elements: cloneElements(stage.elements),
      }),
      update: (stage) => castApi.updateStage({
        id: stage.id,
        name: stage.name,
        width: stage.width,
        height: stage.height,
        elements: cloneElements(stage.elements),
      }),
      setOrder: (id, order) => castApi.setStageOrder(id, order),
      itemsOf: (snapshot) => snapshot.stages,
    },
  });
  const { actions: listActions, current, currentId, hasPendingChanges, isPushingChanges, nameFocusRequest, setCurrentId } = list;
  const stages = list.items;

  const actions = useStableActions({
    updateStageDraft: (input: { id: Id; name?: string; elements?: SlideElement[] }) => {
      listActions.updateItem(input.id, (stage) => ({
        ...stage,
        name: input.name ?? stage.name,
        elements: input.elements ? cloneElements(input.elements) : stage.elements,
        updatedAt: new Date().toISOString(),
      }));
    },

    replaceStageElements: (elements: SlideElement[]) => {
      if (!list.currentId) return;
      actions.updateStageDraft({ id: list.currentId, elements });
    },

    createStage: async () => {
      const now = new Date().toISOString();
      const stageId = createId();
      listActions.addDraft({
        id: stageId,
        slideId: `${stageId}:slide`,
        name: 'New Stage',
        width: 1920,
        height: 1080,
        order: (stages.at(-1)?.order ?? -1) + 1,
        elements: [],
        createdAt: now,
        updatedAt: now,
      }, 'Created stage');
      return stageId;
    },

    duplicateStage: (stageId: Id) => {
      const source = stages.find((stage) => stage.id === stageId);
      if (!source) return;
      const now = new Date().toISOString();
      listActions.addDraft({
        ...cloneStage(source),
        id: createId(),
        name: `${source.name} Copy`,
        order: (stages.at(-1)?.order ?? -1) + 1,
        createdAt: now,
        updatedAt: now,
      }, 'Duplicated stage');
    },
  });

  return useMemo<StageEditorValue>(() => ({
    stages,
    currentStageId: currentId,
    currentStage: current,
    hasPendingChanges: hasPendingChanges,
    isPushingChanges: isPushingChanges,
    nameFocusRequest: nameFocusRequest,
    setCurrentStageId: setCurrentId,
    updateStageDraft: actions.updateStageDraft,
    replaceStageElements: actions.replaceStageElements,
    createStage: actions.createStage,
    duplicateStage: actions.duplicateStage,
    deleteCurrentStage: listActions.deleteCurrent,
    deleteStage: listActions.deleteById,
    reorderStage: listActions.reorder,
    requestNameFocus: listActions.requestNameFocus,
    pushChanges: listActions.push,
  }), [actions, listActions, current, currentId, hasPendingChanges, isPushingChanges, nameFocusRequest, setCurrentId, stages]);
}

function stageSignature(stage: Stage): string {
  return JSON.stringify({ id: stage.id, name: stage.name, width: stage.width, height: stage.height, elements: stage.elements });
}

function cloneStage(stage: Stage): Stage {
  return JSON.parse(JSON.stringify(stage)) as Stage;
}
