import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { GroupElementPayload, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { resolveSnap, resolveTransformSnap } from './snap-guides';
import { type RichBody, richBodyToText, isRichBody, type GuideLine, type RenderScene } from '@lumacast/composition';
import { createDragSession, type DragSession } from './scene-stage-drag-session';
import { isCanvasElementMovable, mapSnapBoxes, scaleGroupChildren } from './scene-stage-editor-utils';
import { useSceneStageShift } from './use-scene-stage-shift';
import { useSceneStageMarquee } from './use-scene-stage-marquee';
import { useSceneStageDraftBuffer } from './use-scene-stage-draft-buffer';
import { bindFixedClientRect } from './scene-node-bounds';
import { fitTextElementToBody } from './inline-text-editor-utils';
import { useSceneStageMediaCrop } from './use-scene-stage-media-crop';

// The narrow slice of the app-shell's element context this editor actually
// touches. The app (contexts/canvas/canvas-context.tsx) owns the full
// context and passes this port in — the package never reaches for the
// context itself, so it stays free of an app-shell dependency.
export interface SceneStageElementsPort {
  effectiveElements: SlideElement[];
  baseElements: SlideElement[];
  selectedElementIds: Id[];
  selectElements: (ids: Id[]) => void;
  toggleElementSelection: (id: Id) => void;
  selectElement: (id: Id | null) => void;
  clearSelection: () => void;
  setDraftElements: React.Dispatch<React.SetStateAction<Record<Id, Partial<SlideElement>>>>;
  commitElementUpdates: (updates: ElementUpdateInput[], withHistory?: boolean) => Promise<void>;
  setCanvasInteracting: React.Dispatch<React.SetStateAction<boolean>>;
}

interface UseSceneStageEditorParams {
  scene: RenderScene;
  editable: boolean;
  elements: SceneStageElementsPort;
}

export function useSceneStageEditor({ scene, editable, elements }: UseSceneStageEditorParams) {
  const {
    effectiveElements,
    baseElements,
    selectedElementIds,
    selectElements,
    toggleElementSelection,
    selectElement,
    clearSelection,
    setDraftElements,
    commitElementUpdates,
    setCanvasInteracting,
  } = elements;

  const stageRef = useRef<Konva.Stage | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const nodeRefs = useRef<Map<Id, Konva.Group>>(new Map());
  const dragStartByIdRef = useRef<Map<Id, { x: number; y: number }>>(new Map());
  const dragSessionRef = useRef<DragSession | null>(null);
  const effectiveElementsRef = useRef(effectiveElements);
  const selectedElementIdsRef = useRef(selectedElementIds);
  const baseElementsRef = useRef(baseElements);
  effectiveElementsRef.current = effectiveElements;
  selectedElementIdsRef.current = selectedElementIds;
  baseElementsRef.current = baseElements;

  const [guideLines, setGuideLines] = useState<GuideLine[]>([]);
  const [editingTextId, setEditingTextId] = useState<Id | null>(null);
  const shiftPressed = useSceneStageShift(editable);
  const selectedIdsSet = useMemo(() => new Set(selectedElementIds), [selectedElementIds]);
  const movableElementIds = useMemo(
    () => new Set(effectiveElements.filter(isCanvasElementMovable).map((element) => element.id)),
    [effectiveElements],
  );
  const movableSelectionIds = useMemo(
    () => selectedElementIds.filter((id) => movableElementIds.has(id)),
    [movableElementIds, selectedElementIds],
  );
  const { applyDraftPatch, flushDraftBuffer } = useSceneStageDraftBuffer({ setDraftElements });
  const mediaCrop = useSceneStageMediaCrop({
    editable, stageRef, transformerRef, nodeRefs, effectiveElementsRef, baseElementsRef,
    selectedElementIdsRef, applyDraftPatch, flushDraftBuffer,
    elements: { commitElementUpdates, setDraftElements, setCanvasInteracting },
  });
  const { handleTransform: handleMediaCropTransform, handleTransformEnd: handleMediaCropTransformEnd } = mediaCrop;
  const marquee = useSceneStageMarquee({
    editable,
    stageRef,
    nodeRefs,
    selectedElementIds,
    movableElementIds,
    selectElements,
    clearSelection,
  });

  const setNodeRef = useCallback((id: Id, node: Konva.Group | null) => {
    if (!node) {
      nodeRefs.current.delete(id);
      return;
    }
    bindFixedClientRect(node);
    nodeRefs.current.set(id, node);
  }, []);

  useEffect(() => {
    if (!editable) return;
    const transformer = transformerRef.current;
    if (!transformer) return;
    const nodes = movableSelectionIds
      .map((id) => nodeRefs.current.get(id))
      .filter((node): node is Konva.Group => Boolean(node));
    transformer.nodes(nodes);
    transformer.forceUpdate();
    transformer.getLayer()?.batchDraw();
  }, [editable, movableSelectionIds]);

  // Group resize (#111 group rendering): a group's live transform never
  // touches its Konva children or the draft state (see handleNodeTransform
  // below) — Konva's own transform stack already previews the whole subtree
  // scaling correctly for free, since scale/rotate/translate compose
  // naturally through nested Konva Groups. So by the time this reads the
  // node, `node.width()`/`node.height()` are still the PRE-transform box
  // (never baked mid-drag) while `node.scaleX()`/`scaleY()` carry the
  // gesture's cumulative scale — this bakes that scale into the group's own
  // geometry and, recursively, into every child's geometry (and non-autoFit
  // text font size) exactly once, from the untouched base element.
  const readGroupNodeUpdate = useCallback((id: Id, node: Konva.Group, element: SlideElement): ElementUpdateInput => {
    const width = Math.max(1, element.width * Math.abs(node.scaleX()));
    const height = Math.max(1, element.height * Math.abs(node.scaleY()));
    const scaleX = element.width > 0 ? width / element.width : 1;
    const scaleY = element.height > 0 ? height / element.height : 1;
    const payload = element.payload as GroupElementPayload;
    return {
      id,
      x: node.x(),
      y: node.y(),
      width,
      height,
      rotation: node.rotation(),
      payload: { ...payload, children: scaleGroupChildren(payload.children ?? [], scaleX, scaleY) },
    };
  }, []);

  const readNodeUpdate = useCallback((id: Id): ElementUpdateInput | null => {
    const node = nodeRefs.current.get(id);
    if (!node) return null;
    const element = effectiveElementsRef.current.find((el) => el.id === id);
    if (element?.type === 'group') return readGroupNodeUpdate(id, node, element);
    return {
      id,
      x: node.x(),
      y: node.y(),
      width: node.width(),
      height: node.height(),
      rotation: node.rotation(),
    };
  }, [readGroupNodeUpdate]);

  const commitSelectionFromNodes = useCallback(async (elementIds: Id[] = movableSelectionIds) => {
    flushDraftBuffer();
    try {
      const updates = elementIds
        .map((id) => readNodeUpdate(id))
        .filter((update): update is ElementUpdateInput => Boolean(update));
      // commitElementUpdates → updateElementsBatch rejects when an element no
      // longer exists (#214), which a drag/transform end can race with a
      // concurrent delete. mutatePatch has already reported the failure, so
      // absorb the rethrow here.
      await commitElementUpdates(updates).catch(() => undefined);
    } finally {
      setCanvasInteracting(false);
    }
  }, [readNodeUpdate, commitElementUpdates, flushDraftBuffer, movableSelectionIds, setCanvasInteracting]);

  const handleNodeSelect = useCallback((id: Id, toggle: boolean) => {
    if (!editable) return;
    if (toggle) toggleElementSelection(id);
    else if (!selectedElementIdsRef.current.includes(id)) selectElement(id);
  }, [editable, selectElement, toggleElementSelection]);

  const handleNodeDoubleClick = useCallback((id: Id) => {
    if (!editable) return;
    const element = effectiveElementsRef.current.find((el) => el.id === id);
    if (!element || element.type !== 'text') return;
    selectElement(id);
    setEditingTextId(id);
  }, [editable, selectElement]);

  // Drop the live-edit draft for an element so the canvas falls back to its
  // committed (base) payload.
  const clearTextDraft = useCallback((id: Id) => {
    setDraftElements((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, [setDraftElements]);

  // A text box grows to hold what is typed into it and keeps that height when
  // the edit is committed; it never shrinks below its authored height. The
  // growth is computed from the BASE geometry each time so it tracks the live
  // body exactly, and the grown box is placed where the canvas already draws
  // the overflowing text (see fitTextElementToBody), so nothing moves on commit.
  const textGeometryFor = useCallback((element: SlideElement, payload: TextElementPayload, body: RichBody): Pick<ElementUpdateInput, 'y' | 'height'> => {
    const fit = fitTextElementToBody(element, payload, body);
    return fit ? { y: fit.y, height: fit.height } : { y: element.y, height: element.height };
  }, []);

  // Live edit: push the in-progress body (and the box height it needs) into the
  // draft. The inline editor renders the text itself while editing; the draft
  // keeps the element's geometry, the inspector, and any output in step.
  const liveUpdateTextEdit = useCallback((body: RichBody) => {
    if (!editingTextId) return;
    const element = baseElementsRef.current.find((el) => el.id === editingTextId);
    if (!element || element.type !== 'text') return;
    const payload = element.payload as TextElementPayload;
    const nextPayload: TextElementPayload = { ...payload, format: 'rich', richBody: body, text: richBodyToText(body) };
    applyDraftPatch(editingTextId, { payload: nextPayload, ...textGeometryFor(element, payload, body) });
  }, [editingTextId, applyDraftPatch, textGeometryFor]);

  const commitTextEdit = useCallback(async (body: RichBody) => {
    if (!editingTextId) return;
    const targetId = editingTextId;
    // Compare against the BASE (persisted) payload, not the draft-merged one the
    // live edit already pushed, so we don't mistake the live preview for "no change".
    const element = baseElementsRef.current.find((el) => el.id === targetId);
    if (!element || element.type !== 'text') {
      clearTextDraft(targetId);
      setEditingTextId(null);
      return;
    }
    const payload = element.payload as TextElementPayload;
    const text = richBodyToText(body);
    // Write-on-first-rich-edit: only persist a rich body when the user actually
    // applied a run override or a list; otherwise keep the element plain (text
    // only) so it stays byte-identical to before and lazy read-tolerance handles it.
    const rich = isRichBody(body);
    const nextPayload: TextElementPayload = rich
      ? { ...payload, format: 'rich', richBody: body, text }
      : { ...payload, format: 'plain', richBody: undefined, text };
    const changed = text !== payload.text
      || payload.format !== nextPayload.format
      || JSON.stringify(payload.richBody) !== JSON.stringify(nextPayload.richBody);
    if (changed) {
      const fit = fitTextElementToBody(element, payload, body);
      await commitElementUpdates([{ id: targetId, payload: nextPayload, ...(fit ? { y: fit.y, height: fit.height } : {}) }]);
    }
    clearTextDraft(targetId);
    setEditingTextId(null);
  }, [editingTextId, commitElementUpdates, clearTextDraft]);

  const cancelTextEdit = useCallback(() => {
    if (editingTextId) clearTextDraft(editingTextId);
    setEditingTextId(null);
  }, [editingTextId, clearTextDraft]);

  const handleNodeDragStart = useCallback((id: Id) => {
    if (!editable || !movableElementIds.has(id)) return;
    setCanvasInteracting(true);
    const selectedIds = selectedElementIdsRef.current;
    const selectedIdsSet = new Set(selectedIds);
    const nextSelection = selectedIdsSet.has(id) ? selectedIds : [id];
    const movingIds = nextSelection.filter((selectedId) => movableElementIds.has(selectedId));
    const session = createDragSession(effectiveElementsRef.current, movingIds);
    selectElements(nextSelection);
    dragStartByIdRef.current.clear();
    for (const selectedId of movingIds) {
      const element = session.elementById.get(selectedId);
      if (!element) continue;
      dragStartByIdRef.current.set(selectedId, { x: element.x, y: element.y });
    }
    dragSessionRef.current = session;
  }, [editable, movableElementIds, selectElements, setCanvasInteracting]);

  const handleNodeDragMove = useCallback((id: Id) => {
    if (!editable) return;
    const node = nodeRefs.current.get(id);
    if (!node) return;
    const session = dragSessionRef.current;
    const selectedIds = session?.selectedSet.has(id) ? session.selectedIds : [id];
    const activeElement = session?.elementById.get(id) ?? effectiveElementsRef.current.find((element) => element.id === id);
    if (!activeElement) return;

    const rawX = node.x();
    const rawY = node.y();

    const snap = resolveSnap(
      { id, x: rawX, y: rawY, width: activeElement.width, height: activeElement.height },
      session?.snapBoxes ?? mapSnapBoxes(effectiveElementsRef.current, new Set(selectedIds)),
      scene.width,
      scene.height,
    );

    node.position({ x: snap.x, y: snap.y });
    setGuideLines(snap.guides);

    const anchorStart = dragStartByIdRef.current.get(id);
    if (!anchorStart) return;
    const dx = snap.x - anchorStart.x;
    const dy = snap.y - anchorStart.y;

    for (const selectedId of selectedIds) {
      const start = dragStartByIdRef.current.get(selectedId);
      if (!start) continue;
      const selectedNode = nodeRefs.current.get(selectedId);
      selectedNode?.position({ x: start.x + dx, y: start.y + dy });
      applyDraftPatch(selectedId, { x: start.x + dx, y: start.y + dy });
    }
  }, [applyDraftPatch, editable, scene.height, scene.width]);

  const handleNodeDragEnd = useCallback(async () => {
    setGuideLines([]);
    const movedIds = dragSessionRef.current?.selectedIds ?? [];
    dragSessionRef.current = null;
    if (movedIds.length > 0) await commitSelectionFromNodes(movedIds);
    else setCanvasInteracting(false);
  }, [commitSelectionFromNodes, setCanvasInteracting]);

  const handleNodeTransform = useCallback(() => {
    if (handleMediaCropTransform()) { setGuideLines([]); return; }
    setCanvasInteracting(true);
    let nextGuides: GuideLine[] = [];
    const activeAnchor = transformerRef.current?.getActiveAnchor() ?? null;
    const canSnapTransform = activeAnchor !== null && activeAnchor !== 'rotater';
    const selectedIds = movableSelectionIds;

    for (const id of selectedIds) {
      const node = nodeRefs.current.get(id);
      if (!node) continue;
      const activeElement = effectiveElementsRef.current.find((element) => element.id === id);
      if (!activeElement) continue;
      // Group resize (#111): leave the Konva node's live scale alone instead
      // of baking it into width/height on every tick. Konva already composes
      // scale/rotate/translate through the whole nested-Group subtree, so
      // the group's children preview the resize correctly for free without
      // any of this tick touching them; readGroupNodeUpdate bakes the
      // cumulative scale into the group's (and its children's) geometry
      // exactly once, at transform end. The tradeoffs: no resize-to-guide
      // snapping and no live numeric feedback (inspector fields) while
      // dragging a group's handles — only rotation/position read live for
      // everything else, and the final committed layout is what a group
      // resize snaps to.
      if (activeElement.type === 'group') continue;
      const shouldSnapTransform = canSnapTransform;

      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      let width = Math.max(1, node.width() * Math.abs(scaleX));
      let height = Math.max(1, node.height() * Math.abs(scaleY));
      let x = node.x();
      let y = node.y();

      if (shouldSnapTransform) {
        const snap = resolveTransformSnap(
          { id, x, y, width, height },
          mapSnapBoxes(effectiveElementsRef.current, new Set(selectedIds)),
          scene.width,
          scene.height,
          activeAnchor,
        );
        x = snap.x;
        y = snap.y;
        width = snap.width;
        height = snap.height;
        nextGuides = snap.guides;
      }

      node.setAttrs({
        x,
        y,
        scaleX: scaleX < 0 ? -1 : 1,
        scaleY: scaleY < 0 ? -1 : 1,
        width,
        height,
        offsetX: scaleX < 0 ? width : 0,
        offsetY: scaleY < 0 ? height : 0,
      });

      for (const child of node.children ?? []) {
        if (activeElement.type === 'text' && !child.hasName('element-bounds')) {
          child.setAttrs({ width });
          continue;
        }
        child.setAttrs({ width, height });
      }

      applyDraftPatch(id, {
        x: node.x(),
        y: node.y(),
        width,
        height,
        rotation: node.rotation(),
      });
    }
    setGuideLines(nextGuides);
  }, [applyDraftPatch, movableSelectionIds, scene.height, scene.width, setCanvasInteracting, handleMediaCropTransform]);

  const handleNodeTransformEnd = useCallback(async () => {
    setGuideLines([]);
    if (await handleMediaCropTransformEnd()) return;
    await commitSelectionFromNodes(movableSelectionIds);
  }, [commitSelectionFromNodes, handleMediaCropTransformEnd, movableSelectionIds]);

  return {
    stageRef,
    transformerRef,
    selectionBox: marquee.selectionBox,
    guideLines,
    shiftPressed,
    selectedIdsSet,
    editingTextId,
    effectiveElements,
    setNodeRef,
    handleNodeSelect,
    handleNodeDoubleClick,
    commitTextEdit,
    cancelTextEdit,
    liveUpdateTextEdit,
    handleNodeDragStart,
    handleNodeDragMove,
    handleNodeDragEnd,
    handleNodeTransform,
    handleNodeTransformStart: mediaCrop.handleTransformStart,
    handleNodeTransformEnd,
    handleStageMouseDown: marquee.handleStageMouseDown,
    handleStageMouseMove: marquee.handleStageMouseMove,
    handleStageMouseUp: marquee.handleStageMouseUp,
  };
}
