import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { useElementSelection } from '@lumacast/canvas';
import type { MediaAsset } from '@lumacast/composition';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { useElementCommands } from '../element/use-element-commands';
import { useElementHistory } from '../element/use-element-history';
import { useElementInspectorSync } from '../element/use-element-inspector-sync';
import { useStableActions } from '../use-stable-actions';
import { applyElementUpdates, isOverlaySelectionValid } from './canvas-helpers';
import { ElementContextsProvider, useElements, type ElementActionsValue, type ElementDataValue, type ElementSelectionIdsValue } from './element-contexts';
import { SceneContextsProvider, useRenderScenes, type RenderSceneValue } from './scene-contexts';
import { useActiveEditorSource } from './use-active-editor-source';
import { useCanvasScenes } from './use-canvas-scenes';
import { useElementDrafts } from './use-element-drafts';
import { useElementOperations } from './use-element-operations';
import type { ElementContextValue } from '../../types/element-context.types';
import { castApi } from '@renderer/runtime/cast-gateway';

// Public surface of the canvas context. The implementation is split across
// `element-contexts` (element data / selection / actions), `scene-contexts`
// and the `use-*` hooks beside this file; import from here.
export {
  getProtectedLyricTextSelectionIds, isOverlaySelectionValid, selectThumbnailElements, thumbnailSourcePolicy,
} from './canvas-helpers';
export { useElementActions, useElementData, useElements, useSelectedElementIds } from './element-contexts';
export {
  useCommitProgramScene, useEditScene, useLiveScene, useProgramScene, useRenderScenes, useShowScene, useThumbnailScene,
} from './scene-contexts';

interface CanvasContextValue {
  elements: ElementContextValue;
  scenes: RenderSceneValue;
}

export function CanvasProvider({ children }: { children: ReactNode }) {
  const { mutatePatch, setStatusText } = useCast();
  const { currentItemRef } = useNavigation();
  const activeEditorSource = useActiveEditorSource();
  const isOverlayEdit = activeEditorSource.mode === 'overlay-editor';
  const isLyricsPresentation = activeEditorSource.mode === 'theme-editor'
    ? activeEditorSource.meta.themeType === 'lyric'
    : activeEditorSource.mode === 'item-editor' && currentItemRef?.type === 'lyric';
  const hasEditableSource = activeEditorSource.editable && activeEditorSource.hasSource;

  const {
    baseElements, effectiveElements, draftElements, setDraftElements,
    isCanvasInteracting, setCanvasInteracting, isDeckEdit, currentDeckSlideId,
  } = useElementDrafts(activeEditorSource);

  const selection = useElementSelection({ effectiveElements });

  const clearSelection = selection.clearSelection;
  useEffect(() => {
    if (!isOverlayEdit) return;
    const currentOverlay = activeEditorSource.meta.overlay;
    if (!currentOverlay) {
      clearSelection();
      return;
    }
    if (isOverlaySelectionValid(currentOverlay, selection.primarySelectedElementId)) return;
    clearSelection();
  }, [activeEditorSource, isOverlayEdit, clearSelection, selection.primarySelectedElementId]);

  const saveElementUpdate = useCallback(async (input: ElementUpdateInput) => {
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(applyElementUpdates(activeEditorSource.elements, [input]));
      return;
    }
    await mutatePatch(() => castApi.updateElement(input));
  }, [activeEditorSource, mutatePatch]);

  const saveElementUpdates = useCallback(async (updates: ElementUpdateInput[]) => {
    if (updates.length === 0) return;
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(applyElementUpdates(activeEditorSource.elements, updates));
      return;
    }
    await mutatePatch(() => {
      if (updates.length === 1) return castApi.updateElement(updates[0]);
      return castApi.updateElementsBatch(updates);
    });
  }, [activeEditorSource, mutatePatch]);

  const inspector = useElementInspectorSync({
    selectedElementId: selection.primarySelectedElementId,
    isMultiSelection: selection.selectedElementIds.length > 1,
    baseElements,
    isCanvasInteracting,
    draftElements,
    setDraftElements,
    saveElementUpdate,
  });

  const history = useElementHistory({
    baseElements,
    effectiveElements,
    activeEditorEntityId: activeEditorSource.entityId,
    hasActiveEditorSource: hasEditableSource,
    historyKey: activeEditorSource.historyKey,
    selectedElementIds: selection.selectedElementIds,
    mutatePatch,
    setStatusText,
    selectElements: selection.selectElements,
    setDraftElements,
    setCanvasInteracting,
    saveElementUpdates,
    replaceElements: hasEditableSource
      ? async (elements) => { activeEditorSource.replaceElements(elements); }
      : undefined,
  });

  const operations = useElementOperations({
    activeEditorSource, isLyricsPresentation, baseElements, effectiveElements,
    selection, history, setElementPayloadDraft: inspector.setElementPayloadDraft,
    setDraftElements, saveElementUpdate, mutatePatch, setStatusText,
  });

  const commands = useElementCommands({
    activeEditorSource, currentItemRef, mutatePatch, setStatusText, pushHistorySnapshot: history.pushHistorySnapshot,
    selectElements: selection.selectElements,
  });

  const data = useMemo<ElementDataValue>(() => ({
    selectedElement: selection.selectedElement,
    effectiveElements, baseElements, draftElements,
    elementDraft: inspector.elementDraft,
    elementPayloadDraft: inspector.elementPayloadDraft,
    lockAspectRatio: inspector.lockAspectRatio,
    isCanvasInteracting,
  }), [
    baseElements, draftElements, effectiveElements, inspector.elementDraft, inspector.elementPayloadDraft,
    inspector.lockAspectRatio, isCanvasInteracting, selection.selectedElement,
  ]);

  const selectionIds = useMemo<ElementSelectionIdsValue>(() => ({
    selectedElementId: selection.primarySelectedElementId,
    selectedElementIds: selection.selectedElementIds,
    primarySelectedElementId: selection.primarySelectedElementId,
  }), [selection.primarySelectedElementId, selection.selectedElementIds]);

  // Rebuilt every render, then wrapped so the published object is stable.
  const actions = useStableActions<ElementActionsValue>({
    selectElement: selection.selectElement,
    selectElements: selection.selectElements,
    toggleElementSelection: selection.toggleElementSelection,
    clearSelection: selection.clearSelection,
    setDraftElements,
    setElementDraft: inspector.setElementDraft,
    setElementPayloadDraft: inspector.setElementPayloadDraft,
    setLockAspectRatio: inspector.setLockAspectRatio,
    setCanvasInteracting,
    commitElementUpdates: history.commitElementUpdates,
    ...operations,
    nudgeSelection: history.nudgeSelection,
    copySelection: history.copySelection,
    pasteSelection: history.pasteSelection,
    duplicateSelection: history.duplicateSelection,
    undo: history.undo,
    redo: history.redo,
    createText: commands.createText,
    createShape: commands.createShape,
    createFromMedia: (asset: MediaAsset, x: number, y: number) => commands.createFromMedia(asset, x, y),
    createOverlay: commands.createOverlay,
    toggleOverlay: commands.toggleOverlay,
    importMedia: commands.importMedia,
    deleteMedia: commands.deleteMedia,
    changeMediaSrc: commands.changeMediaSrc,
  });

  const scenes = useCanvasScenes({ activeEditorSource, baseElements, effectiveElements, draftElements, isDeckEdit, currentDeckSlideId });

  return (
    <ElementContextsProvider data={data} selectionIds={selectionIds} actions={actions}>
      <SceneContextsProvider value={scenes}>
        {children}
      </SceneContextsProvider>
    </ElementContextsProvider>
  );
}

export function useCanvas(): CanvasContextValue {
  const elements = useElements();
  const scenes = useRenderScenes();
  return { elements, scenes };
}
