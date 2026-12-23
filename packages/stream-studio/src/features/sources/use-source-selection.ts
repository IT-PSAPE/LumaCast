import { useRef, useState, type Dispatch, type SetStateAction, type MutableRefObject } from 'react';
import { resolveSelection } from '@lumacast/selection';
import { type SourceSnapGuide } from '../../source/source-transform';
import { canGroupSourceSiblings, flattenSourceNodes, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { isSourceTransformableInTree, sourceCanvasSelectionOrder, sourceRowOrder } from '../../source/source-selection';
import { sameSnapGuides } from './source-stage-geometry';
import type { SourceSelectionEvent } from './types';

export interface SourceSelection {
  selectedSourceId: string | null;
  selectedSourceIds: string[];
  selectedSource: StreamSource | null;
  snapGuides: SourceSnapGuide[];
  selectionAnchorId: MutableRefObject<string | null>;
  collapsedGroupIds: string[];
  setCollapsedGroupIds: Dispatch<SetStateAction<string[]>>;
  canGroupSelectedSources: boolean;
  publishSnapGuides: (guides: SourceSnapGuide[]) => void;
  commitSelection: (ids: string[], primaryId: string | null, anchorId: string | null) => void;
  selectSource: (sourceId: string | null) => void;
  selectSourceRow: (event: SourceSelectionEvent, sourceId: string) => void;
  selectAllSources: () => void;
  selectCanvasSources: () => void;
  clearSourceSelection: () => void;
  stepCanvasSelection: (step: 'previous' | 'next' | 'first' | 'last') => void;
}

/** Selection set, anchor, snap guides and group collapse state for the active scene. */
export function useSourceSelection(activeScene: StreamScene | null): SourceSelection {
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [snapGuides, setSnapGuides] = useState<SourceSnapGuide[]>([]);
  const selectionAnchorId = useRef<string | null>(null);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<string[]>([]);

  const publishSnapGuides = (guides: SourceSnapGuide[]) => {
    setSnapGuides((current) => sameSnapGuides(current, guides) ? current : guides);
  };

  const commitSelection = (ids: string[], primaryId: string | null, anchorId: string | null) => {
    setSelectedSourceIds(ids);
    setSelectedSourceId(primaryId && ids.includes(primaryId) ? primaryId : ids.at(-1) ?? null);
    selectionAnchorId.current = anchorId;
    publishSnapGuides([]);
  };

  const selectSource = (sourceId: string | null) => {
    commitSelection(sourceId ? [sourceId] : [], sourceId, sourceId);
  };

  const selectSourceRow = (event: SourceSelectionEvent, sourceId: string) => {
    if (!activeScene) return;
    const visibleIds = sourceRowOrder(activeScene.sources, collapsedGroupIds);
    const selectableIds = sourceRowOrder(activeScene.sources);
    const next = resolveSelection(visibleIds, selectedSourceIds, selectionAnchorId.current, sourceId,
      event.type === 'contextmenu' ? {} : event, selectableIds);
    commitSelection(next.selectedIds, next.selectedIds.includes(sourceId) ? sourceId : null, next.anchorId);
  };

  const selectAllSources = () => {
    if (!activeScene) return;
    const visibleIds = sourceRowOrder(activeScene.sources, collapsedGroupIds);
    const visible = new Set(visibleIds);
    const selectableIds = new Set(sourceRowOrder(activeScene.sources));
    const hiddenSelected = selectedSourceIds.filter((id) => !visible.has(id) && selectableIds.has(id));
    const next = [...visibleIds, ...hiddenSelected];
    commitSelection(next, visibleIds.at(-1) ?? hiddenSelected.at(-1) ?? null, visibleIds[0] ?? null);
  };

  const selectCanvasSources = () => {
    if (!activeScene) return;
    const ids = sourceRowOrder(activeScene.sources).filter((id) => isSourceTransformableInTree(activeScene.sources, id));
    commitSelection(ids, ids.at(-1) ?? null, ids[0] ?? null);
  };

  const clearSourceSelection = () => selectSource(null);

  const stepCanvasSelection = (step: 'previous' | 'next' | 'first' | 'last') => {
    if (!activeScene) return;
    const ids = sourceCanvasSelectionOrder(activeScene.sources).filter((id) => isSourceTransformableInTree(activeScene.sources, id));
    const index = selectedSourceId ? ids.indexOf(selectedSourceId) : -1;
    const next = step === 'first' ? 0 : step === 'last' ? ids.length - 1
      : step === 'next' ? Math.min(index + 1, ids.length - 1) : (index < 0 ? ids.length : index) - 1;
    if (ids[next] !== undefined && ids[next] !== selectedSourceId) selectSource(ids[next]);
  };

  const selectedSource = activeScene ? flattenSourceNodes(activeScene.sources).find((source) => source.id === selectedSourceId) ?? null : null;
  const canGroupSelectedSources = activeScene ? canGroupSourceSiblings(activeScene.sources, selectedSourceIds) : false;

  return {
    selectedSourceId, selectedSourceIds, selectedSource, snapGuides, selectionAnchorId, collapsedGroupIds, setCollapsedGroupIds,
    canGroupSelectedSources, publishSnapGuides, commitSelection, selectSource, selectSourceRow, selectAllSources, selectCanvasSources, clearSourceSelection, stepCanvasSelection,
  };
}
