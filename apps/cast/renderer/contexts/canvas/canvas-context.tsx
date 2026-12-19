import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { useElementSelection } from '@lumacast/canvas';
import type { MediaAsset } from '@lumacast/composition';
import { useCast } from '../app-context';
import { useAssetEditor } from '../asset-editor/asset-editor-context';
import { HistoryLiveGuard } from '../history-live-guard';
import { useNavigation } from '../navigation-context';
import { useElementCommands } from '../element/use-element-commands';
import { useElementHistory } from '../element/use-element-history';
import { useElementInspectorSync } from '../element/use-element-inspector-sync';
import { useStableActions } from '../use-stable-actions';
import { applyElementUpdates, isOverlaySelectionValid } from './canvas-helpers';
import { ElementContextsProvider, type ElementActionsValue, type ElementDataValue, type ElementSelectionIdsValue } from './element-contexts';
import { SceneContextsProvider } from './scene-contexts';
import { useActiveEditorSource } from './use-active-editor-source';
import { useCanvasScenes } from './use-canvas-scenes';
import { useElementDrafts } from './use-element-drafts';
import { useElementOperations } from './use-element-operations';
import { castApi } from '@renderer/runtime/cast-gateway';

// Public surface of the canvas context. The implementation is split across
// `element-contexts` (element data / selection / actions), `scene-contexts`
// and the `use-*` hooks beside this file; import from here.
export {
  getProtectedLyricTextSelectionIds, isOverlaySelectionValid, thumbnailSourcePolicy,
} from './canvas-helpers';
export { useElementActions, useElementData, useElements, useSelectedElementIds } from './element-contexts';
export {
  useProgramScene, useRenderScenes, useShowScene, useThumbnailScene,
} from './scene-contexts';

export function CanvasProvider({ children }: { children: ReactNode }) {
  const assetEditor = useAssetEditor();
  const { mutatePatch, setStatusText, undo: globalUndo, redo: globalRedo } = useCast();
  const { currentItemRef } = useNavigation();
  const activeEditorSource = useActiveEditorSource();
  const draftHistory = activeEditorSource.mode === 'item-editor' ? assetEditor.deck
    : activeEditorSource.mode === 'overlay-editor' ? assetEditor.overlay
    : activeEditorSource.mode === 'theme-editor' ? assetEditor.theme
    : activeEditorSource.mode === 'stage-editor' ? assetEditor.stage : undefined;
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
    globalUndo,
    globalRedo,
    draftHistory,
    replaceElements: hasEditableSource
      ? async (elements) => { activeEditorSource.replaceElements(elements); }
      : undefined,
  });

  const { commitElementUpdates } = history;
  const saveInspectorUpdate = useCallback(
    (input: ElementUpdateInput) => commitElementUpdates([input]),
    [commitElementUpdates],
  );
  const inspector = useElementInspectorSync({
    selectedElementId: selection.primarySelectedElementId,
    sourceKey: activeEditorSource.historyKey,
    isMultiSelection: selection.selectedElementIds.length > 1,
    baseElements,
    isCanvasInteracting,
    draftElements,
    setDraftElements,
    saveElementUpdate: saveInspectorUpdate,
  });

  const operations = useElementOperations({
    activeEditorSource, isLyricsPresentation, baseElements, effectiveElements,
    selection, history, setElementPayloadDraft: inspector.setElementPayloadDraft,
    setDraftElements, mutatePatch, setStatusText,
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
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    undoLabel: history.undoLabel,
    redoLabel: history.redoLabel,
  }), [
    baseElements, draftElements, effectiveElements, inspector.elementDraft, inspector.elementPayloadDraft,
    inspector.lockAspectRatio, isCanvasInteracting, selection.selectedElement,
    history.canUndo, history.canRedo, history.undoLabel, history.redoLabel,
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
      <HistoryLiveGuard />
      <SceneContextsProvider value={scenes}>
        {children}
      </SceneContextsProvider>
    </ElementContextsProvider>
  );
}
