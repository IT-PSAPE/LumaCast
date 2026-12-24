import { useCallback, useRef, useState, type RefObject } from 'react';
import type Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { GuideLine, RenderScene, SlideElement } from '@lumacast/composition';
import { createDragSession, type DragSession } from './scene-stage-drag-session';
import { resolveSnap } from './snap-guides';
import type { SceneStageElementsPort } from './use-scene-stage-editor';
import { readGestureKeys, useSceneStageGestureKeys, type GestureKeys } from './use-scene-stage-gesture-keys';

interface Point { x: number; y: number }

interface DragGesture {
  session: DragSession;
  /** The element under the pointer. Konva drags the rest of a selection along with it. */
  leader: SlideElement;
  keys: GestureKeys;
  /** Where the pointer puts the leader, and where snapping and held keys put it. */
  raw: Point;
  applied: Point;
  /** Where a dragged copy would land, relative to its original. */
  copyOffset: Point | null;
}

interface SceneStageDragParams {
  scene: RenderScene;
  editable: boolean;
  nodeRefs: RefObject<Map<Id, Konva.Group>>;
  effectiveElementsRef: RefObject<SlideElement[]>;
  selectedElementIdsRef: RefObject<Id[]>;
  movableElementIds: ReadonlySet<Id>;
  setGuideLines: (guides: GuideLine[]) => void;
  applyDraftPatch: (id: Id, patch: Partial<SlideElement>) => void;
  discardDrafts: (ids: readonly Id[]) => void;
  commitSelectionFromNodes: (ids: Id[]) => Promise<void>;
  elements: Pick<SceneStageElementsPort, 'selectElements' | 'setCanvasInteracting' | 'duplicateSelection'>;
}

/** Moves the selection: Shift keeps to one axis, Alt ignores snapping, Ctrl (Command on a Mac) places a copy and Escape cancels. */
export function useSceneStageDrag({
  scene, editable, nodeRefs, effectiveElementsRef, selectedElementIdsRef, movableElementIds,
  setGuideLines, applyDraftPatch, discardDrafts, commitSelectionFromNodes,
  elements: { selectElements, setCanvasInteracting, duplicateSelection },
}: SceneStageDragParams) {
  const gestureRef = useRef<DragGesture | null>(null);
  const [copyOutlines, setCopyOutlines] = useState<SlideElement[]>([]);

  // Every step is worked out from the elements as they were at the start.
  const applyDrag = useCallback((gesture: DragGesture) => {
    const { leader, raw, keys, session } = gesture;
    const alongX = !keys.shift || Math.abs(raw.x - leader.x) >= Math.abs(raw.y - leader.y);
    const alongY = !keys.shift || !alongX;
    const target = { x: alongX ? raw.x : leader.x, y: alongY ? raw.y : leader.y };
    const snap = keys.alt ? { ...target, guides: [] } : resolveSnap(
      { id: leader.id, ...target, width: leader.width, height: leader.height }, session.snapBoxes, scene.width, scene.height,
    );
    const offset = { x: alongX ? snap.x - leader.x : 0, y: alongY ? snap.y - leader.y : 0 };
    setGuideLines(snap.guides.filter((guide) => guide.orientation === 'vertical' ? alongX : alongY));

    // The original stays put until its copy is dropped.
    gesture.copyOffset = keys.primary && (offset.x !== 0 || offset.y !== 0) ? offset : null;
    const moved = gesture.copyOffset ? { x: 0, y: 0 } : offset;
    gesture.applied = { x: leader.x + moved.x, y: leader.y + moved.y };
    const outlines: SlideElement[] = [];
    for (const id of session.selectedIds) {
      const element = session.elementById.get(id);
      if (!element) continue;
      const position = { x: element.x + moved.x, y: element.y + moved.y };
      nodeRefs.current.get(id)?.position(position);
      applyDraftPatch(id, position);
      if (gesture.copyOffset) outlines.push({ ...element, x: element.x + offset.x, y: element.y + offset.y });
    }
    setCopyOutlines((current) => current.length === 0 && outlines.length === 0 ? current : outlines);
  }, [applyDraftPatch, nodeRefs, scene.height, scene.width, setGuideLines]);

  const finishGesture = useCallback((stopKeys: () => void) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    stopKeys();
    setGuideLines([]);
    setCopyOutlines((current) => current.length === 0 ? current : []);
    return gesture;
  }, [setGuideLines]);

  const { startGestureKeys, stopGestureKeys } = useSceneStageGestureKeys({
    onKeys: (keys, restingAt) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gesture.keys = keys;
      if (restingAt) applyDrag(gesture);
    },
    onCancel: () => {
      const gesture = finishGesture(stopGestureKeys);
      if (!gesture) return;
      for (const id of gesture.session.selectedIds) {
        const element = gesture.session.elementById.get(id);
        if (element) nodeRefs.current.get(id)?.position({ x: element.x, y: element.y });
      }
      discardDrafts(gesture.session.selectedIds);
      // Ends the drag in Konva, which reports it to handleNodeDragEnd.
      nodeRefs.current.get(gesture.leader.id)?.stopDrag();
    },
  });

  const handleNodeDragStart = useCallback((id: Id, event?: MouseEvent | TouchEvent) => {
    if (!editable || !movableElementIds.has(id)) return;
    const running = gestureRef.current;
    if (running && running.leader.id !== id && running.session.selectedSet.has(id)) {
      applyDrag(running);
      return;
    }
    const leader = effectiveElementsRef.current.find((element) => element.id === id);
    if (!leader) return;
    setCanvasInteracting(true);
    const selectedIds = selectedElementIdsRef.current;
    const nextSelection = selectedIds.includes(id) ? selectedIds : [id];
    const movingIds = nextSelection.filter((selectedId) => movableElementIds.has(selectedId));
    selectElements(nextSelection);
    gestureRef.current = {
      session: createDragSession(effectiveElementsRef.current, movingIds),
      leader,
      keys: readGestureKeys(event),
      raw: { x: leader.x, y: leader.y },
      applied: { x: leader.x, y: leader.y },
      copyOffset: null,
    };
    startGestureKeys(event);
  }, [applyDrag, editable, effectiveElementsRef, movableElementIds, selectElements, selectedElementIdsRef, setCanvasInteracting, startGestureKeys]);

  const handleNodeDragMove = useCallback((id: Id) => {
    const gesture = gestureRef.current;
    const node = nodeRefs.current.get(id);
    if (!editable || !node || gesture?.leader.id !== id) return;
    // Konva leaves the node alone while the pointer has not moved, so it can still be where the last step put it.
    if (node.x() !== gesture.applied.x || node.y() !== gesture.applied.y) gesture.raw = { x: node.x(), y: node.y() };
    applyDrag(gesture);
  }, [applyDrag, editable, nodeRefs]);

  const handleNodeDragEnd = useCallback(async () => {
    const gesture = finishGesture(stopGestureKeys);
    const movedIds = gesture?.session.selectedIds ?? [];
    if (gesture?.copyOffset) {
      discardDrafts(movedIds);
      // A failed save has already been reported.
      await duplicateSelection(movedIds, gesture.copyOffset).catch(() => undefined);
      setCanvasInteracting(false);
    } else if (movedIds.length > 0) await commitSelectionFromNodes(movedIds);
    else setCanvasInteracting(false);
  }, [commitSelectionFromNodes, discardDrafts, duplicateSelection, finishGesture, setCanvasInteracting, stopGestureKeys]);

  return { copyOutlines, handleNodeDragStart, handleNodeDragMove, handleNodeDragEnd };
}
