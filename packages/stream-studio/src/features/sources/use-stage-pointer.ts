import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { resolveSelection, type SelectionModifiers } from '@lumacast/selection';
import { hitTestSource } from '../../canvas/hit-test';
import { canvasPointFromOutputPoint, fitCanvasToOutput } from '../../canvas/output-scaling';
import { canTransformSource, resizeSourceFromPointer, snapResizePointerDelta, snapSourceTranslation, sourceBounds, sourceBoundsForSelection, sourceContainsPoint, sourceCropFromPointer, sourceResizeHandlePosition, type SourceSnapTolerance } from '../../source/source-transform';
import { flattenSourceNodes, mapSourceTreeById, type StreamScene } from '@lumacast/stream-model';
import { DEFAULT_SOURCE_CROP } from '../../shared/source-factory';
import { canResizeSourceTree, isSourceTransformableInTree, sourceCanvasSelectionOrder, sourceRowOrder, translateSourceSelection } from '../../source/source-selection';
import { SNAP_TOLERANCE_CSS_PX, SourceCanvasDrag, sourceIdsAffectedBySelection, selectedMovableTransforms, snapTargetsForScene, cropDimensionsForSource } from './source-stage-geometry';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

/** Monitor-stage pointer interactions: hit-testing, selection on press, drag-to-move, resize handles, crop and snapping. */
export function useStagePointer(params: UseSourcesParams, selection: SourceSelection) {
  const { api, project, projectRef, setProjectValue, videoElements, imageElements } = params;
  const { selectedSourceId, selectedSourceIds, selectionAnchorId, publishSnapGuides, commitSelection, selectSource } = selection;
  const dragging = useRef<SourceCanvasDrag | null>(null);

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>, scene: StreamScene) => {
    if (event.button !== 0) return;
    publishSnapGuides([]);
    const rect = event.currentTarget.getBoundingClientRect();
    const output = { width: project?.output.width ?? 1920, height: project?.output.height ?? 1080 };
    const canvas = { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 };
    const point = canvasPointFromOutputPoint({
      x: ((event.clientX - rect.left) / rect.width) * output.width,
      y: ((event.clientY - rect.top) / rect.height) * output.height,
    }, canvas, output);
    const { x, y } = point;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const resizeHandle = target?.closest('[data-resize-handle]')?.getAttribute('data-resize-handle') ?? null;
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
    if (!source) {
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey) selectSource(null);
      dragging.current = null;
      return;
    }

    const currentSelected = selectedSourceIds;
    let nextSelected = currentSelected;
    let nextAnchor = selectionAnchorId.current;
    if (!resizeHandle) {
      const modifiers: SelectionModifiers = { shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey };
      const clickedAlreadySelected = currentSelected.includes(source.id);
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        const selectableIds = sourceRowOrder(scene.sources);
        const next = resolveSelection(sourceCanvasSelectionOrder(scene.sources), currentSelected, selectionAnchorId.current, source.id, modifiers, selectableIds);
        nextSelected = next.selectedIds;
        nextAnchor = next.anchorId;
        commitSelection(nextSelected, nextSelected.includes(source.id) ? source.id : null, nextAnchor);
      } else if (!clickedAlreadySelected) {
        nextSelected = [source.id];
        nextAnchor = source.id;
        commitSelection(nextSelected, source.id, nextAnchor);
      } else {
        // A plain press on any selected member starts a group drag without
        // collapsing the selection. Make that member the active inspector target.
        commitSelection(currentSelected, source.id, nextAnchor);
      }
    }

    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    // Toggling an already selected item off must not immediately re-add it by
    // starting a drag that would implicitly select it again.
    if (!nextSelected.includes(source.id) || !canTransformSource(source.locked) || !isSourceTransformableInTree(scene.sources, source.id)) {
      dragging.current = null;
      return;
    }
    const canResize = resizeHandle !== null && nextSelected.length === 1
      && isSourceTransformableInTree(scene.sources, source.id) && canResizeSourceTree(source);
    const transformSource = source;
    if (!transformSource || !canTransformSource(transformSource.locked)) {
      dragging.current = null;
      return;
    }
    const movableSourceIds = flatSources.filter((item) => isSourceTransformableInTree(scene.sources, item.id)).map((item) => item.id);
    const affectedSnapIds = sourceIdsAffectedBySelection(scene.sources, canResize ? [source.id] : nextSelected);
    const cropRequested = canResize && (api.platform === 'darwin' ? event.metaKey : event.ctrlKey);
    const cropSize = cropRequested ? cropDimensionsForSource(source, videoElements.current, imageElements.current) : null;
    const cropMode = cropRequested && cropSize !== null;
    const movableTransforms = canResize
      ? [source.transform]
      : selectedMovableTransforms(scene.sources, nextSelected, movableSourceIds);
    dragging.current = {
      historyGroup: crypto.randomUUID(),
      pointerId: event.pointerId,
      sourceId: source.id,
      sourceIds: nextSelected,
      movableSourceIds,
      sceneId: scene.id,
      startX: x,
      startY: y,
      appliedMoveX: 0,
      appliedMoveY: 0,
      originX: source.transform.x,
      originY: source.transform.y,
      originWidth: source.transform.width,
      originHeight: source.transform.height,
      originRotation: source.transform.rotation ?? 0,
      originCrop: { ...DEFAULT_SOURCE_CROP, ...source.crop },
      cropSize,
      originBounds: canResize ? sourceBounds(source.transform) : sourceBoundsForSelection(movableTransforms),
      snapExcludedSourceIds: [...affectedSnapIds],
      originIsGroup: source.kind === 'group',
      resizeHandle: canResize ? resizeHandle : null,
      aspectLocked: canResize && event.shiftKey && !cropMode,
      cropMode,
    };
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const activeDrag = dragging.current;
    if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const output = { width: project?.output.width ?? 1920, height: project?.output.height ?? 1080 };
    const canvas = { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 };
    const { x, y } = canvasPointFromOutputPoint({
      x: ((event.clientX - rect.left) / rect.width) * output.width,
      y: ((event.clientY - rect.top) / rect.height) * output.height,
    }, canvas, output);
    const dx = x - activeDrag.startX;
    const dy = y - activeDrag.startY;
    const currentScene = projectRef.current?.scenes.find((scene) => scene.id === activeDrag.sceneId);
    const excludedIds = new Set(activeDrag.snapExcludedSourceIds);
    const snapTargets = currentScene ? snapTargetsForScene(currentScene, excludedIds, canvas) : { x: [], y: [] };
    const viewport = fitCanvasToOutput(canvas, output);
    const canvasDisplayWidth = rect.width * (viewport.width / output.width);
    const canvasDisplayHeight = rect.height * (viewport.height / output.height);
    const tolerance: SourceSnapTolerance = {
      x: canvasDisplayWidth > 0 ? SNAP_TOLERANCE_CSS_PX * canvas.width / canvasDisplayWidth : 0,
      y: canvasDisplayHeight > 0 ? SNAP_TOLERANCE_CSS_PX * canvas.height / canvasDisplayHeight : 0,
    };
    if (!activeDrag.resizeHandle) {
      const snap = !event.altKey && activeDrag.originBounds
        ? snapSourceTranslation(activeDrag.originBounds, dx, dy, snapTargets, tolerance)
        : { deltaX: dx, deltaY: dy, guides: [] };
      publishSnapGuides(snap.guides);
      const totalMoveX = Math.round(snap.deltaX);
      const totalMoveY = Math.round(snap.deltaY);
      const moveX = totalMoveX - activeDrag.appliedMoveX;
      const moveY = totalMoveY - activeDrag.appliedMoveY;
      if (moveX === 0 && moveY === 0) return;
      activeDrag.appliedMoveX = totalMoveX;
      activeDrag.appliedMoveY = totalMoveY;
      setProjectValue((current) => {
        let changed = false;
        const scenes = current.scenes.map((scene) => {
          if (scene.id !== activeDrag.sceneId) return scene;
          const sources = translateSourceSelection(scene.sources, activeDrag.sourceIds, moveX, moveY, activeDrag.movableSourceIds);
          if (sources.every((source, index) => source === scene.sources[index])) return scene;
          changed = true;
          return { ...scene, sources };
        });
        return changed ? { ...current, scenes } : current;
      }, { historyGroup: activeDrag.historyGroup, historyLabel: 'move source' });
      return;
    }
    const originTransform = {
      x: activeDrag.originX,
      y: activeDrag.originY,
      width: activeDrag.originWidth,
      height: activeDrag.originHeight,
      rotation: activeDrag.originIsGroup ? 0 : activeDrag.originRotation,
    };
    const resizeDelta = !event.altKey
      ? snapResizePointerDelta(originTransform, activeDrag.resizeHandle, dx, dy, snapTargets, tolerance,
        activeDrag.aspectLocked, activeDrag.cropMode ? 1 : 16)
      : { deltaX: dx, deltaY: dy, guides: [] };
    let cropResult = activeDrag.cropMode && activeDrag.cropSize
      ? sourceCropFromPointer(originTransform, activeDrag.originCrop, activeDrag.cropSize, activeDrag.resizeHandle, resizeDelta.deltaX, resizeDelta.deltaY)
      : null;
    let guides = resizeDelta.guides;
    if (cropResult && guides.length > 0) {
      const handlePoint = sourceResizeHandlePosition(cropResult.transform, activeDrag.resizeHandle);
      const aligned = guides.every((guide) => Math.abs(handlePoint[guide.axis] - guide.position)
        <= tolerance[guide.axis] / SNAP_TOLERANCE_CSS_PX + 1e-6);
      if (!aligned) {
        cropResult = sourceCropFromPointer(originTransform, activeDrag.originCrop, activeDrag.cropSize!, activeDrag.resizeHandle, dx, dy);
        guides = [];
      }
    }
    publishSnapGuides(guides);
    const resized = cropResult?.transform ?? resizeSourceFromPointer(
      originTransform, activeDrag.resizeHandle, resizeDelta.deltaX, resizeDelta.deltaY, 16, activeDrag.aspectLocked,
    );
    resized.rotation = activeDrag.originRotation;
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === activeDrag.sceneId
        ? { ...scene, sources: mapSourceTreeById(scene.sources, activeDrag.sourceId, (source) => ({
          ...source,
          transform: resized,
          ...(cropResult ? { crop: cropResult.crop } : {}),
        })) }
        : scene),
    }), { historyGroup: activeDrag.historyGroup, historyLabel: activeDrag.cropMode ? 'crop source' : 'resize source' });
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current?.pointerId === event.pointerId) {
      dragging.current = null;
      publishSnapGuides([]);
    }
  };

  return { handleStagePointerDown, handleStagePointerMove, handleStagePointerUp };
}
