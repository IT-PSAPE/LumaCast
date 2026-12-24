import { useRef, useState } from 'react';
import type { UseSourcesParams, UseSourcesResult } from './types';
import { useCanvasEdit } from './use-canvas-edit';
import { useSourceArrangement } from './use-source-arrangement';
import { useSourceCreation } from './use-source-creation';
import { useSourceEditing } from './use-source-editing';
import { useSourceSelection } from './use-source-selection';
import { useStagePointer } from './use-stage-pointer';
import { createSourceOccurrence } from './source-reuse';

export type { SourceSelectionEvent, UseSourcesParams, UseSourcesResult } from './types';
export type { FileDropTarget } from './file-drop-target';

/**
 * Source selection, creation, editing, arrangement and the monitor-stage
 * pointer interactions. Each concern lives in its own hook; this composes them
 * and owns only the dock menu state.
 */
export function useSources(params: UseSourcesParams): UseSourcesResult {
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [sourceActionsMenuOpen, setSourceActionsMenuOpen] = useState(false);
  const sourceMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const sourceActionsTriggerRef = useRef<HTMLButtonElement>(null);

  const selection = useSourceSelection(params.activeScene);
  const editing = useSourceEditing(params);
  const creation = useSourceCreation(params, selection, editing.updateSource, setSourceMenuOpen);
  const arrangement = useSourceArrangement(params, selection, setSourceActionsMenuOpen);
  const canvasEditing = useCanvasEdit(params, selection);
  const pointer = useStagePointer(params, selection, arrangement.placeSourceCopies, canvasEditing);
  const reuseSource = (sourceId: string) => {
    const project = params.projectRef.current;
    const source = params.allSources.find((item) => item.id === sourceId);
    if (!project || !source) return;
    const occurrence = createSourceOccurrence(source, project.output);
    if (occurrence) creation.addToActiveScene(occurrence);
  };

  /** Resets selection, dialogs and the clipboard — called when the active scene collection changes. */
  const resetForWorkspaceChange = () => {
    selection.selectSource(null);
    selection.setCollapsedGroupIds([]);
    setSourceMenuOpen(false);
    setSourceActionsMenuOpen(false);
    arrangement.resetClipboard();
  };

  return {
    selectedSourceId: selection.selectedSourceId,
    selectedSourceIds: selection.selectedSourceIds,
    selectedSource: selection.selectedSource,
    snapGuides: selection.snapGuides,
    selectSource: selection.selectSource,
    selectSourceRow: selection.selectSourceRow,
    selectAllSources: selection.selectAllSources,
    selectCanvasSources: selection.selectCanvasSources,
    clearSourceSelection: selection.clearSourceSelection,
    stepCanvasSelection: selection.stepCanvasSelection,
    collapsedGroupIds: selection.collapsedGroupIds,
    setCollapsedGroupIds: selection.setCollapsedGroupIds,
    canGroupSelectedSources: selection.canGroupSelectedSources,
    sourceMenuOpen, setSourceMenuOpen, sourceActionsMenuOpen, setSourceActionsMenuOpen,
    sourceMenuTriggerRef, sourceActionsTriggerRef,
    reuseSource,
    ...creation,
    ...editing,
    ...arrangement,
    canvasEdit: canvasEditing.canvasEdit,
    editSelectedSource: canvasEditing.editSelectedSource,
    endCanvasEdit: canvasEditing.endCanvasEdit,
    editSourceText: canvasEditing.editSourceText,
    cancelSourceText: canvasEditing.cancelSourceText,
    ...pointer,
    resetForWorkspaceChange,
  };
}
