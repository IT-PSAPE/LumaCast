import { useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import type { Overlay, SlideElement } from '@lumacast/composition';
import type { OverlayCreateInput, OverlayUpdateInput } from '@lumacast/protocol';
import { cloneElements, rebaseElements } from '../../utils/staged-editor-utils';
import { getOverlayDefaults } from '../../utils/slides';
import { createId } from '../../utils/create-id';
import { useWorkbench } from '../workbench-context';
import { useStableActions } from '../use-stable-actions';
import { useStagedAssetList } from './use-staged-asset-list';

import type { MutatePatch, SetStatusText, OverlayEditorValue } from './asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';

export function useOverlayEditorValue({ persistedOverlays, workbenchMode, overlayDefaults, mutatePatch, setStatusText }: {
  persistedOverlays: Overlay[];
  workbenchMode: ReturnType<typeof useWorkbench>['state']['workbenchMode'];
  overlayDefaults: ReturnType<typeof useWorkbench>['state']['overlayDefaults'];
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
}): OverlayEditorValue {
  const list = useStagedAssetList<Overlay>({
    noun: 'overlay',
    persistedItems: persistedOverlays,
    workbenchMode,
    workbenchModeKey: 'overlay-editor',
    signatureOf: overlaySignature,
    mutatePatch,
    setStatusText,
    api: {
      remove: (id) => castApi.deleteOverlay(id),
      create: (overlay) => castApi.createOverlay(toOverlayCreateInput(overlay)),
      update: (overlay) => castApi.updateOverlay({ id: overlay.id, ...toOverlayCreateInput(overlay) }),
      setOrder: (id, order) => castApi.setOverlayOrder(id, order),
      itemsOf: (snapshot) => snapshot.overlays,
    },
  });
  const { actions: listActions, current, currentId, hasPendingChanges, isPushingChanges, nameFocusRequest, setCurrentId } = list;
  const overlays = list.items;

  const actions = useStableActions({
    updateOverlayDraft: (input: OverlayUpdateInput, from?: SlideElement[]) => {
      listActions.updateItem(input.id, (overlay) => ({
        ...overlay,
        name: input.name ?? overlay.name,
        background: input.background === undefined ? overlay.background : input.background,
        elements: typeof input.elements === 'undefined' ? overlay.elements : rebaseElements(input.elements, from ?? overlay.elements, overlay.elements),
        animation: input.animation ?? overlay.animation,
        updatedAt: new Date().toISOString(),
      }));
    },

    createOverlay: async () => {
      const now = new Date().toISOString();
      const overlayId = createId();
      listActions.addDraft({
        id: overlayId,
        slideId: `${overlayId}:slide`,
        enabled: true,
        order: (overlays.at(-1)?.order ?? -1) + 1,
        createdAt: now, updatedAt: now,
        ...getOverlayDefaults({
          animationKind: overlayDefaults.animationKind,
          durationMs: overlayDefaults.durationMs,
          autoClearDurationMs: overlayDefaults.autoClearDurationMs,
        }),
      }, 'Created overlay');
    },

    duplicateOverlay: (overlayId: Id) => {
      const source = overlays.find((overlay) => overlay.id === overlayId);
      if (!source) return;
      const now = new Date().toISOString();
      listActions.addDraft({
        ...cloneOverlay(source),
        id: createId(),
        name: `${source.name} Copy`,
        createdAt: now,
        updatedAt: now,
      }, 'Duplicated overlay');
    },
  });

  return useMemo<OverlayEditorValue>(() => ({
    overlays,
    currentOverlayId: currentId,
    currentOverlay: current,
    hasPendingChanges: hasPendingChanges,
    isPushingChanges: isPushingChanges,
    canUndo: list.canUndo,
    canRedo: list.canRedo,
    undoDraft: list.undoDraft,
    redoDraft: list.redoDraft,
    withHistoryBatch: list.withHistoryBatch,
    nameFocusRequest: nameFocusRequest,
    setCurrentOverlayId: setCurrentId,
    updateOverlayDraft: actions.updateOverlayDraft,
    createOverlay: actions.createOverlay,
    duplicateOverlay: actions.duplicateOverlay,
    deleteCurrentOverlay: listActions.deleteCurrent,
    deleteOverlay: listActions.deleteById,
    reorderOverlay: listActions.reorder,
    requestNameFocus: listActions.requestNameFocus,
    pushChanges: listActions.push,
  }), [actions, listActions, current, currentId, hasPendingChanges, isPushingChanges, nameFocusRequest, setCurrentId, overlays,
    list.canUndo, list.canRedo, list.undoDraft, list.redoDraft, list.withHistoryBatch]);
}

function toOverlayCreateInput(overlay: Overlay): OverlayCreateInput {
  return { name: overlay.name, background: overlay.background, elements: cloneElements(overlay.elements), animation: overlay.animation };
}

function cloneOverlay(overlay: Overlay): Overlay {
  return JSON.parse(JSON.stringify(overlay)) as Overlay;
}

function overlaySignature(overlay: Overlay): string {
  return JSON.stringify({ id: overlay.id, name: overlay.name, animation: overlay.animation, background: overlay.background ?? null, elements: overlay.elements });
}
