import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { resolveSelection, type ResolvedSelection } from '@lumacast/selection';
import { hitTestSource, hitTestSources } from '../../canvas/hit-test';
import { canvasPointFromOutputPoint, fitCanvasToOutput } from '../../canvas/output-scaling';
import { canTransformSource, pictureTransform, resizeSourceFromPointer, rotationFromPointer, snapResizePointerDelta, snapSourceTranslation, sourceBounds, sourceBoundsForSelection, sourceContainsPoint, sourceCropFromPan, sourceCropFromPointer, sourceResizeHandlePosition, transformWithoutCrop, type RotateHandleSide, type SourceBounds, type SourcePoint, type SourceSnapTolerance } from '../../source/source-transform';
import { flattenSourceNodes, mapSourceTreeById, type SourceCrop, type SourceTransform, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { DEFAULT_SOURCE_CROP } from '../../shared/source-factory';
import { isSourceTransformableInTree, selectedSourceRoots, sourceCanvasSelectionOrder, sourceRowOrder, sourceSelectionBox, transformSourceSelection, translateSourceSelection } from '../../source/source-selection';
import { DRAG_THRESHOLD_CSS_PX, SNAP_TOLERANCE_CSS_PX, cropDimensionsForSource, heldKeys, marqueeBounds, restoreSourceOrigins, selectedMovableTransforms, snapTargetsForScene, sourceIdsAffectedBySelection, sourceOrigins, sourcesInBounds, type SourceCanvasDrag, type SourceMarquee } from './source-stage-geometry';
import type { UseSourcesParams } from './types';
import type { useCanvasEdit } from './use-canvas-edit';
import type { SourceSelection } from './use-source-selection';

const MODIFIER_KEYS = ['Shift', 'Alt', 'Control', 'Meta'];

const sameRect = (a: SourceTransform, b: SourceTransform) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const sameCrop = (a: SourceCrop, b: SourceCrop) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

/**
 * Monitor-stage pointer interactions: hit-testing, selection on press, box selection, drag-to-move, resizing, rotating,
 * cropping and snapping.
 *
 * Keys mean the same as on the Show canvas and are read all through a drag, also while the pointer rests. Corners keep
 * the aspect ratio. Shift does the same for sides, holds a move to one axis and steps a rotation. Alt ignores snapping
 * and resizes from the centre. Ctrl (⌘ on a Mac) crops or drags a copy, and Escape cancels.
 */
export function useStagePointer(
  params: UseSourcesParams,
  selection: SourceSelection,
  placeSourceCopies: (originals: StreamSource[], offset: SourcePoint) => Promise<void>,
  { canvasEdit, beginCanvasEdit }: Pick<ReturnType<typeof useCanvasEdit>, 'canvasEdit' | 'beginCanvasEdit'>,
) {
  const { api, project, projectRef, activeScene, setProjectValue, videoElements, imageElements } = params;
  const { selectedSourceId, selectedSourceIds, selectionAnchorId, publishSnapGuides, commitSelection, selectSource } = selection;
  const croppingSourceId = canvasEdit?.kind === 'crop' ? canvasEdit.source.id : null;
  const dragging = useRef<SourceCanvasDrag | null>(null);
  const selecting = useRef<SourceMarquee | null>(null);
  const stopKeys = useRef<(() => void) | null>(null);
  const pressedHandle = useRef<string | null>(null);
  const [copyOffset, setCopyOffset] = useState<SourcePoint | null>(null);
  const [marquee, setMarquee] = useState<SourceBounds | null>(null);
  const [rotating, setRotating] = useState<{ transform: SourceTransform; side: RotateHandleSide } | null>(null);
  useEffect(() => () => stopKeys.current?.(), []);

  const primaryHeld = (keys: { ctrlKey: boolean; metaKey: boolean }) => api.platform === 'darwin' ? keys.metaKey : keys.ctrlKey;

  const stagePoint = (event: ReactMouseEvent<HTMLDivElement>): { point: SourcePoint; tolerance: SourceSnapTolerance } => {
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

  /** Puts one step of a drag into the project, always worked out from its origin. A null step is the origin itself. */
  const applyStep = (drag: SourceCanvasDrag, historyLabel: string, step: string | null, changeSources?: (sources: StreamSource[]) => StreamSource[]) => {
    if (step === drag.applied) return;
    drag.applied = step;
    const change = step === null ? undefined : changeSources;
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

  const resizeSource = (drag: SourceCanvasDrag, targets: ReturnType<typeof snapTargetsForScene>, dx: number, dy: number) => {
    const { originCrop, tolerance, resizeHandle: handle } = drag;
    const cropSize = primaryHeld(drag.keys) || drag.cropMode ? drag.cropSize : null;
    const origin = cropSize ? drag.cropOrigin : drag.origin;
    const historyLabel = cropSize ? 'crop source' : 'resize source';
    if (dx === 0 && dy === 0) {
      publishSnapGuides([]);
      applyStep(drag, historyLabel, null);
      return;
    }
    const lockAspectRatio = drag.keys.shiftKey || (!cropSize && handle.length === 2);
    const snap = snapResizePointerDelta(origin, handle, dx, dy, targets, tolerance, { lockAspectRatio, minimumSize: cropSize ? 1 : 16 });
    if (!cropSize) {
      publishSnapGuides(snap.guides);
      const transform = resizeSourceFromPointer(origin, handle, snap.deltaX, snap.deltaY, { lockAspectRatio, fromCenter: drag.keys.altKey });
      applyStep(drag, historyLabel, sameRect(transform, origin) ? null : JSON.stringify(transform),
        (sources) => transformSourceSelection(sources, drag.sourceIds, origin, transform));
      return;
    }
    let result = sourceCropFromPointer(origin, originCrop, cropSize, handle, snap.deltaX, snap.deltaY, lockAspectRatio);
    let guides = snap.guides;
    const handlePoint = sourceResizeHandlePosition(result.transform, handle);
    if (guides.some((guide) => Math.abs(handlePoint[guide.axis] - guide.position) > tolerance[guide.axis] / SNAP_TOLERANCE_CSS_PX + 1e-6)) {
      result = sourceCropFromPointer(origin, originCrop, cropSize, handle, dx, dy, lockAspectRatio);
      guides = [];
    }
    publishSnapGuides(guides);
    applyStep(drag, historyLabel, sameRect(result.transform, origin) && sameCrop(result.crop, originCrop) ? null : JSON.stringify(result),
      (sources) => mapSourceTreeById(sources, drag.sourceId, (source) => ({ ...source, ...result })));
  };

  const rotateSource = (drag: SourceCanvasDrag) => {
    const { origin } = drag;
    const transform = { ...origin, rotation: rotationFromPointer(origin, drag.start, drag.point, drag.keys.shiftKey) };
    setRotating({ transform, side: drag.rotateSide });
    if (transform.rotation === (origin.rotation ?? 0)) applyStep(drag, 'rotate source', null);
    else applyStep(drag, 'rotate source', `rotate ${transform.rotation}`, (sources) => transformSourceSelection(sources, drag.sourceIds, origin, transform));
  };

  const panPicture = (drag: SourceCanvasDrag, dx: number, dy: number) => {
    if (!drag.cropSize) return;
    const crop = sourceCropFromPan(drag.cropOrigin, drag.originCrop, drag.cropSize, dx, dy);
    if (crop.left === drag.originCrop.left && crop.top === drag.originCrop.top) applyStep(drag, 'crop source', null);
    else applyStep(drag, 'crop source', JSON.stringify(crop), (sources) => mapSourceTreeById(sources, drag.sourceId, (source) => ({ ...source, crop })));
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
    if (drag.kind === 'rotate') rotateSource(drag);
    else if (drag.kind === 'pan') panPicture(drag, dx, dy);
    else if (drag.kind === 'resize') resizeSource(drag, targets, dx, dy);
    else moveSources(drag, targets, dx, dy);
  };

  const endDrag = () => {
    dragging.current = null;
    selecting.current = null;
    stopKeys.current?.();
    publishSnapGuides([]);
    setCopyOffset(null);
    setMarquee(null);
    setRotating(null);
  };

  // Another scene can come up during a drag, by a hotkey or a remote. What was dragged stays with the scene it began in.
  const activeSceneId = activeScene?.id;
  const endDragRef = useRef(endDrag);
  endDragRef.current = endDrag;
  useLayoutEffect(() => {
    const gesture = dragging.current ?? selecting.current;
    if (gesture && gesture.sceneId !== activeSceneId) endDragRef.current();
  }, [activeSceneId]);

  const handleDragKey = (event: KeyboardEvent) => {
    const drag = dragging.current;
    if (!drag && !selecting.current) return;
    if (event.type === 'keydown' && event.key === 'Escape') {
      // Escape belongs to the drag, so it must not also clear the selection.
      event.preventDefault();
      event.stopPropagation();
      if (drag) applyStep(drag, 'move source', null);
      endDrag();
    } else if (drag && MODIFIER_KEYS.includes(event.key)) {
      // Alt on its own would move the focus to the window's menu.
      if (event.key === 'Alt') event.preventDefault();
      drag.keys = heldKeys(event);
      updateDrag(drag);
    }
  };
  const latestDragKey = useRef(handleDragKey);
  latestDragKey.current = handleDragKey;

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>, drag: SourceCanvasDrag | null, box: SourceMarquee | null = null) => {
    stopKeys.current?.();
    dragging.current = drag;
    selecting.current = box;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    const stage = event.currentTarget;
    const view = stage.ownerDocument.defaultView ?? window;
    // The monitor can be taken away during a drag, by a page or Studio mode switch. The release never reaches it then.
    const endWithoutStage = () => { if (!stage.isConnected) endDragRef.current(); };
    const onKey = (keyEvent: KeyboardEvent) => {
      endWithoutStage();
      latestDragKey.current(keyEvent);
    };
    view.addEventListener('keydown', onKey, true);
    view.addEventListener('keyup', onKey, true);
    view.addEventListener('lostpointercapture', endWithoutStage, true);
    stopKeys.current = () => {
      view.removeEventListener('keydown', onKey, true);
      view.removeEventListener('keyup', onKey, true);
      view.removeEventListener('lostpointercapture', endWithoutStage, true);
      stopKeys.current = null;
    };
  };

  /** The source a press at this point means. What is selected already wins over what covers it. */
  const sourceAtPoint = (scene: StreamScene, { x, y }: SourcePoint): StreamSource | null => {
    const flatSources = flattenSourceNodes(scene.sources);
    const selected = flatSources.find((source) => source.id === selectedSourceId);
    if (selected) {
      const { transform } = selected;
      if (selected.kind === 'group') {
        if (x >= transform.x && x <= transform.x + transform.width && y >= transform.y && y <= transform.y + transform.height) return selected;
      } else if (sourceContainsPoint(transform, x, y) && (selected.id === croppingSourceId
        || flatSources.some((source) => source.kind === 'group' && flattenSourceNodes(source.children ?? []).some((child) => child.id === selected.id)))) return selected;
    }
    const canvas = { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 };
    const hit = x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height ? hitTestSource(scene, x, y) : null;
    return hit && (selectedSourceRoots(scene.sources, selectedSourceIds).find((root) => flattenSourceNodes([root]).includes(hit)) ?? hit);
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>, scene: StreamScene) => {
    // On a Mac, Ctrl with a press is a right click.
    if (event.button !== 0 || (api.platform === 'darwin' && event.ctrlKey)) return;
    publishSnapGuides([]);
    const { point, tolerance } = stagePoint(event);
    const target = event.target instanceof HTMLElement ? event.target : null;
    const resizeHandle = target?.closest('[data-resize-handle]')?.getAttribute('data-resize-handle') ?? null;
    const rotateSide = target?.closest('[data-rotate-handle]')?.getAttribute('data-rotate-handle') as RotateHandleSide | null | undefined ?? null;
    pressedHandle.current = resizeHandle ?? (rotateSide && 'rotate');
    const flatSources = flattenSourceNodes(scene.sources);
    const clickOrigin = { x: event.clientX, y: event.clientY };
    const drag = {
      historyGroup: crypto.randomUUID(), pointerId: event.pointerId, sceneId: scene.id, start: point, point, tolerance,
      clickOrigin: null, clickSelection: null, keys: heldKeys(event), applied: null, copyOffset: null,
      movableSourceIds: flatSources.filter((item) => isSourceTransformableInTree(scene.sources, item.id)).map((item) => item.id),
      resizeHandle: resizeHandle ?? '', rotateSide: rotateSide ?? 'top', cropMode: croppingSourceId !== null,
    } satisfies Partial<SourceCanvasDrag>;

    if (resizeHandle || rotateSide) {
      const box = sourceSelectionBox(scene.sources, selectedSourceIds);
      if (!box) return;
      const only = box.sourceIds.length === 1 ? flatSources.find((source) => source.id === box.sourceIds[0]) : undefined;
      const affectedIds = sourceIdsAffectedBySelection(scene.sources, box.sourceIds);
      const cropSize = only ? cropDimensionsForSource(only, videoElements.current, imageElements.current) : null;
      startDrag(event, {
        ...drag, kind: rotateSide ? 'rotate' : 'resize', sourceId: box.sourceIds[0]!, sourceIds: box.sourceIds,
        origin: box.transform, originBounds: sourceBounds(box.transform), originCrop: { ...DEFAULT_SOURCE_CROP, ...only?.crop },
        origins: sourceOrigins(scene.sources, affectedIds), snapExcludedSourceIds: [...affectedIds],
        cropSize, cropOrigin: only && cropSize ? pictureTransform(only, cropSize) : box.transform,
      });
      return;
    }

    const source = sourceAtPoint(scene, point);
    const selectionKeyHeld = event.shiftKey || event.ctrlKey || event.metaKey;
    const box: SourceMarquee = { pointerId: event.pointerId, sceneId: scene.id, start: point, clickOrigin, keptIds: selectionKeyHeld ? selectedSourceIds : [] };
    if (!source) {
      if (!selectionKeyHeld) selectSource(null);
      startDrag(event, null, box);
      return;
    }

    const draggable = canTransformSource(source.locked) && isSourceTransformableInTree(scene.sources, source.id);
    let nextSelected = selectedSourceIds;
    let clickSelection: ResolvedSelection | null = null;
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

    // A source that stays put, such as a locked background, leaves the drag free to select what lies on it.
    if (!draggable) {
      startDrag(event, null, box);
      return;
    }
    // Toggling an already selected item off must not immediately re-add it by
    // starting a drag that would implicitly select it again.
    if (!nextSelected.includes(source.id)) return;
    const affectedIds = sourceIdsAffectedBySelection(scene.sources, nextSelected);
    const cropSize = cropDimensionsForSource(source, videoElements.current, imageElements.current);
    startDrag(event, {
      ...drag,
      kind: source.id === croppingSourceId ? 'pan' : 'move',
      sourceId: source.id,
      sourceIds: nextSelected,
      clickOrigin,
      clickSelection,
      origin: source.transform,
      originCrop: { ...DEFAULT_SOURCE_CROP, ...source.crop },
      originBounds: sourceBoundsForSelection(selectedMovableTransforms(scene.sources, nextSelected, drag.movableSourceIds)),
      origins: sourceOrigins(scene.sources, affectedIds),
      snapExcludedSourceIds: [...affectedIds],
      cropSize,
      cropOrigin: cropSize ? pictureTransform(source, cropSize) : source.transform,
    });
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = dragging.current ?? selecting.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.clickOrigin && Math.max(Math.abs(event.clientX - gesture.clickOrigin.x), Math.abs(event.clientY - gesture.clickOrigin.y)) >= DRAG_THRESHOLD_CSS_PX) {
      gesture.clickOrigin = null;
    }
    const drag = dragging.current;
    if (!drag) {
      if (!gesture.clickOrigin) setMarquee(marqueeBounds(gesture.start, stagePoint(event).point));
      return;
    }
    Object.assign(drag, stagePoint(event));
    drag.keys = heldKeys(event);
    updateDrag(drag);
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragging.current;
    const box = selecting.current;
    if ((drag ?? box)?.pointerId !== event.pointerId) return;
    endDrag();
    // An interrupted press is neither a click nor a drop.
    if (event.type === 'pointercancel' || event.type === 'lostpointercapture') return;
    if (!drag) {
      const scene = projectRef.current?.scenes.find((candidate) => candidate.id === box?.sceneId);
      if (!box || box.clickOrigin || !scene) return;
      const found = sourcesInBounds(scene, marqueeBounds(box.start, stagePoint(event).point));
      const ids = [...new Set([...box.keptIds, ...found])];
      commitSelection(ids, found[0] ?? null, found[0] ?? null);
      return;
    }
    if (drag.clickOrigin) {
      const next = drag.clickSelection;
      if (next) commitSelection(next.selectedIds, next.selectedIds.includes(drag.sourceId) ? drag.sourceId : null, next.anchorId);
    } else if (drag.copyOffset) {
      const scene = projectRef.current?.scenes.find((candidate) => candidate.id === drag.sceneId);
      const originals = selectedSourceRoots(scene?.sources ?? [], drag.sourceIds).filter((source) => drag.movableSourceIds.includes(source.id));
      void placeSourceCopies(originals, drag.copyOffset);
    }
  };

  /**
   * Opens the text or the picture under the pointer. On a handle it shows the whole picture again, while cropping or
   * with Ctrl (⌘ on a Mac).
   */
  const handleStageDoubleClick = (event: ReactMouseEvent<HTMLDivElement>, scene: StreamScene) => {
    if (pressedHandle.current === 'rotate') return;
    if (!pressedHandle.current) {
      const { point } = stagePoint(event);
      const hit = event.shiftKey || event.ctrlKey || event.metaKey ? null : hitTestSource(scene, point.x, point.y);
      if (hit && !(croppingSourceId && sourceAtPoint(scene, point)?.id === croppingSourceId)) beginCanvasEdit(hit);
      return;
    }
    const box = sourceSelectionBox(scene.sources, selectedSourceIds);
    const source = box?.sourceIds.length === 1 ? flattenSourceNodes(scene.sources).find((candidate) => candidate.id === box.sourceIds[0]) : undefined;
    if (!(croppingSourceId || primaryHeld(event)) || !source?.crop || !Object.values(source.crop).some((edge) => edge > 0)) return;
    const size = cropDimensionsForSource(source, videoElements.current, imageElements.current);
    if (!size) return;
    const transform = transformWithoutCrop(pictureTransform(source, size), source.crop, size);
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((candidate) => candidate.id === scene.id
        ? { ...candidate, sources: mapSourceTreeById(candidate.sources, source.id, (item) => ({ ...item, transform, crop: DEFAULT_SOURCE_CROP })) }
        : candidate),
    }), { historyLabel: 'reset crop' });
  };

  /**
   * A right click acts on the selection, and first selects what it lands on. Returns every source under the pointer,
   * front to back. The menu key has no place on the canvas.
   */
  const handleStageContextMenu = (event: ReactMouseEvent<HTMLDivElement>, scene: StreamScene): StreamSource[] => {
    endDrag();
    if (event.button < 0) return [];
    const { point } = stagePoint(event);
    const source = sourceAtPoint(scene, point);
    if (source && !selectedSourceIds.includes(source.id)) selectSource(source.id);
    return hitTestSources(scene, point.x, point.y);
  };

  return { copyOffset, marquee, rotating, handleStageContextMenu, handleStagePointerDown, handleStagePointerMove, handleStagePointerUp, handleStageDoubleClick };
}
