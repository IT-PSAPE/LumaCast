import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { GroupElementPayload, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { type RichBody, richBodyToText, isRichBody, type GuideLine, type RenderScene } from '@lumacast/composition';
import { isCanvasElementCroppable, isCanvasElementMovable, scaleGroupChildren } from './scene-stage-editor-utils';
import { useSceneStageDrag } from './use-scene-stage-drag';
import { useSceneStageShift } from './use-scene-stage-shift';
import { useSceneStageTransform } from './use-scene-stage-transform';
import { useSceneStageMarquee } from './use-scene-stage-marquee';
import { useSceneStageDraftBuffer } from './use-scene-stage-draft-buffer';
import { bindFixedClientRect } from './scene-node-bounds';
import { fitTextElementToBody } from './inline-text-editor-utils';
import { useSceneStageMediaCrop } from './use-scene-stage-media-crop';
import { useSceneStageCropMode } from './use-scene-stage-crop-mode';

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
  duplicateSelection: (elementIds: readonly Id[], offset: { x: number; y: number }) => Promise<void>;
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
    duplicateSelection,
    setCanvasInteracting,
  } = elements;

  const stageRef = useRef<Konva.Stage | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const nodeRefs = useRef<Map<Id, Konva.Group>>(new Map());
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
  const { applyDraftPatch, flushDraftBuffer, discardDrafts } = useSceneStageDraftBuffer({ setDraftElements });
  const mediaCrop = useSceneStageMediaCrop({
    editable, stageRef, transformerRef, nodeRefs, effectiveElementsRef, baseElementsRef,
    selectedElementIdsRef, applyDraftPatch, flushDraftBuffer,
    elements: { commitElementUpdates, setDraftElements, setCanvasInteracting },
  });
  const { enterCropMode, ...cropMode } = useSceneStageCropMode({
    editable, stageRef, nodeRefs, effectiveElements, selectedElementIds, mediaCrop, discardDrafts,
    elements: { selectElement, setCanvasInteracting },
  });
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
    if (!element) return;
    if (isCanvasElementCroppable(element)) enterCropMode(id);
    if (element.type !== 'text') return;
    selectElement(id);
    setEditingTextId(id);
  }, [editable, enterCropMode, selectElement]);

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

  const drag = useSceneStageDrag({
    scene, editable, nodeRefs, effectiveElementsRef, selectedElementIdsRef, movableElementIds,
    setGuideLines, applyDraftPatch, discardDrafts, commitSelectionFromNodes,
    elements: { selectElements, setCanvasInteracting, duplicateSelection },
  });
  const transform = useSceneStageTransform({
    scene, editable, transformerRef, nodeRefs, effectiveElementsRef, movableSelectionIds, mediaCrop,
    cropMode: cropMode.croppingElement !== null,
    setGuideLines, applyDraftPatch, discardDrafts, commitSelectionFromNodes,
    elements: { setCanvasInteracting },
  });

  return {
    stageRef,
    transformerRef,
    nodeRefs,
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
    ...cropMode,
    ...drag,
    ...transform,
    handleStageMouseDown: marquee.handleStageMouseDown,
    handleStageMouseMove: marquee.handleStageMouseMove,
    handleStageMouseUp: marquee.handleStageMouseUp,
  };
}
