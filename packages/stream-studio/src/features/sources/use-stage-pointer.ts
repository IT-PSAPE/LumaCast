import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { resolveSelection, type ResolvedSelection } from '@lumacast/selection';
import { hitTestSource } from '../../canvas/hit-test';
import { canvasPointFromOutputPoint, fitCanvasToOutput } from '../../canvas/output-scaling';
import { canTransformSource, resizeSourceFromPointer, snapResizePointerDelta, snapSourceTranslation, sourceBounds, sourceBoundsForSelection, sourceContainsPoint, sourceCropFromPointer, sourceResizeHandlePosition, transformWithoutCrop, type SourcePoint, type SourceSnapTolerance } from '../../source/source-transform';
import { flattenSourceNodes, mapSourceTreeById, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { DEFAULT_SOURCE_CROP } from '../../shared/source-factory';
import { canResizeSourceTree, isSourceTransformableInTree, selectedSourceRoots, sourceCanvasSelectionOrder, sourceRowOrder, translateSourceSelection } from '../../source/source-selection';
import { DRAG_THRESHOLD_CSS_PX, SNAP_TOLERANCE_CSS_PX, SourceCanvasDrag, cropDimensionsForSource, heldKeys, restoreSourceOrigins, selectedMovableTransforms, snapTargetsForScene, sourceIdsAffectedBySelection, sourceOrigins } from './source-stage-geometry';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

const MODIFIER_KEYS = ['Shift', 'Alt', 'Control', 'Meta'];

/**
 * Monitor-stage pointer interactions: hit-testing, selection on press, drag-to-move, resize handles, crop and snapping.
 *
 * Keys are read all through a drag, also while the pointer rests: Shift keeps the aspect ratio or one axis,
 * Ctrl (⌘ on a Mac) crops or drags a copy, Alt ignores snapping and Escape cancels.
 */
export function useStagePointer(
  params: UseSourcesParams,
  selection: SourceSelection,
  placeSourceCopies: (originals: StreamSource[], offset: SourcePoint) => Promise<void>,
) {
  const { api, project, projectRef, setProjectValue, videoElements, imageElements } = params;
  const { selectedSourceId, selectedSourceIds, selectionAnchorId, publishSnapGuides, commitSelection, selectSource } = selection;
  const dragging = useRef<SourceCanvasDrag | null>(null);
  const stopKeys = useRef<(() => void) | null>(null);
  const pressedHandle = useRef<string | null>(null);
  const [copyOffset, setCopyOffset] = useState<SourcePoint | null>(null);
  useEffect(() => () => stopKeys.current?.(), []);

  const primaryHeld = (keys: { ctrlKey: boolean; metaKey: boolean }) => api.platform === 'darwin' ? keys.metaKey : keys.ctrlKey;

  const stagePoint = (event: ReactPointerEvent<HTMLDivElement>): { point: SourcePoint; tolerance: SourceSnapTolerance } => {
    const rect = event.currentTarget.getBoundingClientRect();
    const output = { width: project?.output.width ?? 1920, height: project?.output.height ?? 1080 };
    const canvas = { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 };
    const viewport = fitCanvasToOutput(canvas, output);
    const displayWidth = rect.width * (viewport.width / output.width);
    const displayHeight = rect.height * (viewport.height / output.height);
    return {
      point: canvasPointFromOutputPoint({
        x: ((event.clientX - rect.left) / rect.width) * output.width,
        y: ((event.clientY - rect.top) / rect.height) * output.height,
      }, canvas, output),
      tolerance: {
        x: displayWidth > 0 ? SNAP_TOLERANCE_CSS_PX * canvas.width / displayWidth : 0,
        y: displayHeight > 0 ? SNAP_TOLERANCE_CSS_PX * canvas.height / displayHeight : 0,
      },
    };
  };

  /** Puts one step of a drag into the project, always worked out from its origin. No `change` is the origin itself. */
  const applyStep = (drag: SourceCanvasDrag, historyLabel: string, step: string | null, change?: (sources: StreamSource[]) => StreamSource[]) => {
    if (step === drag.applied) return;
    drag.applied = step;
    setProjectValue((current) => current.scenes.some((scene) => scene.id === drag.sceneId) ? {
      ...current,
      scenes: current.scenes.map((scene) => {
        if (scene.id !== drag.sceneId) return scene;
        const origin = restoreSourceOrigins(scene.sources, drag.origins);
        return { ...scene, sources: change ? change(origin) : origin };
      }),
    } : current, { historyGroup: drag.historyGroup, historyLabel, historyReverted: !change });
  };

  const moveSources = (drag: SourceCanvasDrag, targets: ReturnType<typeof snapTargetsForScene>, dx: number, dy: number) => {
    const alongX = !drag.keys.shiftKey || Math.abs(dx) >= Math.abs(dy);
    const alongY = !drag.keys.shiftKey || !alongX;
    const snap = drag.originBounds && (dx !== 0 || dy !== 0)
      ? snapSourceTranslation(drag.originBounds, alongX ? dx : 0, alongY ? dy : 0,
        { x: alongX ? targets.x : [], y: alongY ? targets.y : [] }, drag.tolerance)
      : { deltaX: dx, deltaY: dy, guides: [] };
    const offset = { x: Math.round(snap.deltaX), y: Math.round(snap.deltaY) };
    publishSnapGuides(snap.guides);
    const still = offset.x === 0 && offset.y === 0;
    // The original stays put, also on Program, until its copy is dropped.
    drag.copyOffset = primaryHeld(drag.keys) && !still ? offset : null;
    setCopyOffset(drag.copyOffset);
    if (still || drag.copyOffset) applyStep(drag, 'move source', null);
    else applyStep(drag, 'move source', `move ${offset.x} ${offset.y}`,
      (sources) => translateSourceSelection(sources, drag.sourceIds, offset.x, offset.y, drag.movableSourceIds));
  };

  const resizeSource = (drag: SourceCanvasDrag, handle: string, targets: ReturnType<typeof snapTargetsForScene>, dx: number, dy: number) => {
    const { origin, originCrop, tolerance } = drag;
    const cropSize = primaryHeld(drag.keys) ? drag.cropSize : null;
    const historyLabel = cropSize ? 'crop source' : 'resize source';
    if (dx === 0 && dy === 0) {
      publishSnapGuides([]);
      applyStep(drag, historyLabel, null);
      return;
    }
    const aspectLocked = drag.keys.shiftKey && !cropSize;
    const snap = snapResizePointerDelta(origin, handle, dx, dy, targets, tolerance, aspectLocked, cropSize ? 1 : 16);
    let cropResult = cropSize ? sourceCropFromPointer(origin, originCrop, cropSize, handle, snap.deltaX, snap.deltaY) : null;
    let guides = snap.guides;
    if (cropSize && cropResult && guides.length > 0) {
      const handlePoint = sourceResizeHandlePosition(cropResult.transform, handle);
      const aligned = guides.every((guide) => Math.abs(handlePoint[guide.axis] - guide.position)
        <= tolerance[guide.axis] / SNAP_TOLERANCE_CSS_PX + 1e-6);
      if (!aligned) {
        cropResult = sourceCropFromPointer(origin, originCrop, cropSize, handle, dx, dy);
        guides = [];
      }
    }
    publishSnapGuides(guides);
    const transform = cropResult?.transform ?? resizeSourceFromPointer(origin, handle, snap.deltaX, snap.deltaY, 16, aspectLocked);
    transform.rotation = drag.origins.get(drag.sourceId)?.transform.rotation ?? 0;
    const crop = cropResult ? { crop: cropResult.crop } : {};
    applyStep(drag, historyLabel, JSON.stringify([transform, crop]),
      (sources) => mapSourceTreeById(sources, drag.sourceId, (source) => ({ ...source, transform, ...crop })));
  };

  const updateDrag = (drag: SourceCanvasDrag) => {
    if (drag.clickOrigin) return;
    const scene = projectRef.current?.scenes.find((candidate) => candidate.id === drag.sceneId);
    const targets = scene && !drag.keys.altKey
      ? snapTargetsForScene(scene, new Set(drag.snapExcludedSourceIds), {
        width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080,
      })
      : { x: [], y: [] };
    const dx = drag.point.x - drag.start.x;
    const dy = drag.point.y - drag.start.y;
    if (drag.resizeHandle) resizeSource(drag, drag.resizeHandle, targets, dx, dy);
    else moveSources(drag, targets, dx, dy);
  };

  const endDrag = () => {
    dragging.current = null;
    stopKeys.current?.();
    publishSnapGuides([]);
    setCopyOffset(null);
  };

  const handleDragKey = (event: KeyboardEvent) => {
    const drag = dragging.current;
    if (!drag) return;
    if (event.type === 'keydown' && event.key === 'Escape') {
      // Escape belongs to the drag, so it must not also clear the selection.
      event.preventDefault();
      event.stopPropagation();
      applyStep(drag, 'move source', null);
      endDrag();
    } else if (MODIFIER_KEYS.includes(event.key)) {
      // Alt on its own would move the focus to the window's menu.
      if (event.key === 'Alt') event.preventDefault();
      drag.keys = heldKeys(event);
      updateDrag(drag);
    }
  };
  const latestDragKey = useRef(handleDragKey);
  latestDragKey.current = handleDragKey;

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>, drag: SourceCanvasDrag) => {
    stopKeys.current?.();
    dragging.current = drag;
    const view = event.currentTarget.ownerDocument.defaultView ?? window;
    const onKey = (keyEvent: KeyboardEvent) => latestDragKey.current(keyEvent);
    view.addEventListener('keydown', onKey, true);
    view.addEventListener('keyup', onKey, true);
    stopKeys.current = () => {
      view.removeEventListener('keydown', onKey, true);
      view.removeEventListener('keyup', onKey, true);
      stopKeys.current = null;
    };
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>, scene: StreamScene) => {
    if (event.button !== 0) return;
    publishSnapGuides([]);
    const canvas = { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 };
    const { point, tolerance } = stagePoint(event);
    const { x, y } = point;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const resizeHandle = target?.closest('[data-resize-handle]')?.getAttribute('data-resize-handle') ?? null;
    pressedHandle.current = resizeHandle;
    const flatSources = flattenSourceNodes(scene.sources);
    const selected = selectedSourceId ? flatSources.find((source) => source.id === selectedSourceId) ?? null : null;
    const withinCanvas = x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height;
    const selectedIsGroupedChild = selected && flatSources.some((source) => source.kind === 'group'
      && flattenSourceNodes(source.children ?? []).some((child) => child.id === selected.id));
    const selectedBounds = selected?.transform;
    const pointInsideSelected = selectedBounds && (selected?.kind === 'group'
      ? x >= selectedBounds.x && x <= selectedBounds.x + selectedBounds.width
        && y >= selectedBounds.y && y <= selectedBounds.y + selectedBounds.height
      : sourceContainsPoint(selectedBounds, x, y));
    const source = resizeHandle ? selected
      : selected && pointInsideSelected && (selected.kind === 'group' || selectedIsGroupedChild)
        ? selected
        : withinCanvas ? hitTestSource(scene, x, y) : null;
    const selectionKeyHeld = event.shiftKey || event.ctrlKey || event.metaKey;
    if (!source) {
      if (!selectionKeyHeld) selectSource(null);
      dragging.current = null;
      return;
    }

    const draggable = canTransformSource(source.locked) && isSourceTransformableInTree(scene.sources, source.id);
    let nextSelected = selectedSourceIds;
    let clickSelection: ResolvedSelection | null = null;
    if (!resizeHandle) {
      const clickedAlreadySelected = selectedSourceIds.includes(source.id);
      if (selectionKeyHeld) {
        const next = resolveSelection(sourceCanvasSelectionOrder(scene.sources), selectedSourceIds, selectionAnchorId.current, source.id,
          heldKeys(event), sourceRowOrder(scene.sources));
        // The same press can drag the selection, so what a click does to it waits for the release.
        if (clickedAlreadySelected && draggable) clickSelection = next;
        else {
          nextSelected = next.selectedIds;
          commitSelection(next.selectedIds, next.selectedIds.includes(source.id) ? source.id : null, next.anchorId);
        }
      } else if (!clickedAlreadySelected) {
        nextSelected = [source.id];
        commitSelection(nextSelected, source.id, source.id);
      } else {
        // A plain press on any selected member starts a group drag without
        // collapsing the selection. Make that member the active inspector target.
        commitSelection(selectedSourceIds, source.id, selectionAnchorId.current);
      }
    }

    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    // Toggling an already selected item off must not immediately re-add it by
    // starting a drag that would implicitly select it again.
    if (!nextSelected.includes(source.id) || !draggable) {
      dragging.current = null;
      return;
    }
    const canResize = resizeHandle !== null && nextSelected.length === 1 && canResizeSourceTree(source);
    const movableSourceIds = flatSources.filter((item) => isSourceTransformableInTree(scene.sources, item.id)).map((item) => item.id);
    const affectedIds = sourceIdsAffectedBySelection(scene.sources, canResize ? [source.id] : nextSelected);
    const movableTransforms = selectedMovableTransforms(scene.sources, nextSelected, movableSourceIds);
    startDrag(event, {
      historyGroup: crypto.randomUUID(),
      pointerId: event.pointerId,
      sourceId: source.id,
      sourceIds: nextSelected,
      movableSourceIds,
      sceneId: scene.id,
      start: point,
      point,
      tolerance,
      clickOrigin: selectionKeyHeld && !resizeHandle ? { x: event.clientX, y: event.clientY } : null,
      clickSelection,
      keys: heldKeys(event),
      origin: { ...source.transform, rotation: source.kind === 'group' ? 0 : source.transform.rotation ?? 0 },
      originCrop: { ...DEFAULT_SOURCE_CROP, ...source.crop },
      originBounds: canResize ? sourceBounds(source.transform) : sourceBoundsForSelection(movableTransforms),
      origins: sourceOrigins(scene.sources, affectedIds),
      snapExcludedSourceIds: [...affectedIds],
      resizeHandle: canResize ? resizeHandle : null,
      cropSize: canResize ? cropDimensionsForSource(source, videoElements.current, imageElements.current) : null,
      applied: null,
      copyOffset: null,
    });
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragging.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    Object.assign(drag, stagePoint(event));
    drag.keys = heldKeys(event);
    if (drag.clickOrigin && Math.max(Math.abs(event.clientX - drag.clickOrigin.x), Math.abs(event.clientY - drag.clickOrigin.y)) >= DRAG_THRESHOLD_CSS_PX) {
      drag.clickOrigin = null;
    }
    updateDrag(drag);
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragging.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    endDrag();
    // An interrupted press is neither a click nor a drop.
    if (event.type === 'pointercancel' || event.type === 'lostpointercapture') return;
    if (drag.clickOrigin) {
      const next = drag.clickSelection;
      if (next) commitSelection(next.selectedIds, next.selectedIds.includes(drag.sourceId) ? drag.sourceId : null, next.anchorId);
    } else if (drag.copyOffset) {
      const scene = projectRef.current?.scenes.find((candidate) => candidate.id === drag.sceneId);
      const originals = selectedSourceRoots(scene?.sources ?? [], drag.sourceIds).filter((source) => drag.movableSourceIds.includes(source.id));
      void placeSourceCopies(originals, drag.copyOffset);
    }
  };

  /** Ctrl (⌘ on a Mac) with a double-click on a handle shows the whole picture again. */
  const handleStageDoubleClick = (event: ReactMouseEvent<HTMLDivElement>, scene: StreamScene) => {
    const source = flattenSourceNodes(scene.sources).find((candidate) => candidate.id === selectedSourceId);
    if (!pressedHandle.current || !primaryHeld(event) || !source?.crop || !Object.values(source.crop).some((edge) => edge > 0)
      || !isSourceTransformableInTree(scene.sources, source.id)) return;
    const size = cropDimensionsForSource(source, videoElements.current, imageElements.current);
    if (!size) return;
    const transform = transformWithoutCrop(source.transform, source.crop, size);
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((candidate) => candidate.id === scene.id
        ? { ...candidate, sources: mapSourceTreeById(candidate.sources, source.id, (item) => ({ ...item, transform, crop: DEFAULT_SOURCE_CROP })) }
        : candidate),
    }), { historyLabel: 'reset crop' });
  };

  return { copyOffset, handleStagePointerDown, handleStagePointerMove, handleStagePointerUp, handleStageDoubleClick };
}
