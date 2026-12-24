import { useCallback, useRef, type RefObject } from 'react';
import type Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { GuideLine, RenderScene, SlideElement } from '@lumacast/composition';
import { mapSnapBoxes } from './scene-stage-editor-utils';
import {
  anchorForSide, captureTransformOrigin, keepBoxRatio, readHandleSide, readTransformedBox, restoreTransformOrigin,
  type HandleSide, type TransformerBox, type TransformOrigin,
} from './scene-stage-transform';
import { resolveTransformSnap } from './snap-guides';
import type { SceneStageElementsPort } from './use-scene-stage-editor';
import { readGestureKeys, useSceneStageGestureKeys, type ClientPoint, type GestureKeys } from './use-scene-stage-gesture-keys';
import type { useSceneStageMediaCrop } from './use-scene-stage-media-crop';

const MIN_BOX_SIZE = 16;

interface TransformGesture {
  anchor: string;
  /** Null while rotating. */
  side: HandleSide | null;
  keys: GestureKeys;
  /** Crop mode was on at the press, so every handle crops without a key. */
  cropMode: boolean;
  /** The crop works from its own origin and overrides what Konva makes of a step. */
  cropping: boolean;
  /** Width by height of the selection box at the start. */
  ratio: number;
  boxRotation: number;
  origins: TransformOrigin[];
  ended: boolean;
}

interface SceneStageTransformParams {
  scene: RenderScene;
  editable: boolean;
  transformerRef: RefObject<Konva.Transformer | null>;
  nodeRefs: RefObject<Map<Id, Konva.Group>>;
  effectiveElementsRef: RefObject<SlideElement[]>;
  movableSelectionIds: Id[];
  mediaCrop: ReturnType<typeof useSceneStageMediaCrop>;
  cropMode: boolean;
  setGuideLines: (guides: GuideLine[]) => void;
  applyDraftPatch: (id: Id, patch: Partial<SlideElement>) => void;
  discardDrafts: (ids: readonly Id[]) => void;
  commitSelectionFromNodes: (ids: Id[]) => Promise<void>;
  elements: Pick<SceneStageElementsPort, 'setCanvasInteracting'>;
}

/** Resizes and rotates the selection: Shift keeps the ratio, Alt resizes from the centre, Ctrl (Command on a Mac) crops and Escape cancels. */
export function useSceneStageTransform({
  scene, editable, transformerRef, nodeRefs, effectiveElementsRef, movableSelectionIds, mediaCrop, cropMode,
  setGuideLines, applyDraftPatch, discardDrafts, commitSelectionFromNodes, elements: { setCanvasInteracting },
}: SceneStageTransformParams) {
  const gestureRef = useRef<TransformGesture | null>(null);
  const {
    beginTransform: beginCrop, setCropping, cancelTransform: cancelCrop,
    handleTransform: handleCropTransform, handleTransformEnd: handleCropTransformEnd,
  } = mediaCrop;

  /** Konva works from the current nodes, so put them back before a step. No step then builds on the one before. */
  const returnToOrigin = useCallback((gesture: TransformGesture, withChildren: boolean) => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    for (const origin of gesture.origins) {
      restoreTransformOrigin(origin, withChildren);
      const { x, y, width, height, rotation, type } = origin.element;
      if (type !== 'group') applyDraftPatch(origin.id, { x, y, width, height, rotation });
    }
    transformer.rotation(gesture.boxRotation);
    transformer._movingAnchorName = gesture.anchor;
    transformer.forceUpdate();
  }, [applyDraftPatch, transformerRef]);

  const applyKeys = useCallback((gesture: TransformGesture, restingAt: ClientPoint | null) => {
    gesture.cropping = setCropping(gesture.cropMode || gesture.keys.primary);
    returnToOrigin(gesture, true);
    if (restingAt) transformerRef.current?._handleMouseMove(new MouseEvent('mousemove', {
      ...restingAt, shiftKey: gesture.keys.shift, altKey: gesture.keys.alt,
    }));
  }, [returnToOrigin, setCropping, transformerRef]);

  const { startGestureKeys, stopGestureKeys } = useSceneStageGestureKeys({
    onKeys: (keys, restingAt) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gesture.keys = keys;
      // The rotation steps for Shift reach the transformer with the next render.
      if (restingAt) requestAnimationFrame(() => { if (!gesture.ended) applyKeys(gesture, restingAt); });
      else applyKeys(gesture, null);
    },
    onMove: () => {
      const gesture = gestureRef.current;
      if (gesture && !gesture.cropping) returnToOrigin(gesture, false);
    },
    onCancel: () => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gesture.ended = true;
      stopGestureKeys();
      cancelCrop();
      returnToOrigin(gesture, true);
      discardDrafts(gesture.origins.map((origin) => origin.id));
      setGuideLines([]);
      transformerRef.current?.stopTransform();
      setCanvasInteracting(false);
    },
  });

  const handleNodeTransformStart = useCallback((event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const transformer = transformerRef.current;
    const anchor = transformer?.getActiveAnchor();
    if (!editable || !transformer || !anchor) return;
    const keys = readGestureKeys(event.evt);
    const only = movableSelectionIds.length === 1
      ? effectiveElementsRef.current.find((entry) => entry.id === movableSelectionIds[0]) : undefined;
    const side = readHandleSide(transformer, anchor, only?.rotation ?? 0);
    gestureRef.current = {
      anchor, side, keys, cropMode, ended: false,
      cropping: side !== null && beginCrop(side, cropMode || keys.primary, event.evt.detail),
      ratio: Math.abs(transformer.width() / transformer.height()),
      boxRotation: transformer.rotation(),
      origins: movableSelectionIds.flatMap((id) => {
        const node = nodeRefs.current.get(id);
        const element = effectiveElementsRef.current.find((entry) => entry.id === id);
        return node && element ? [captureTransformOrigin(element, node)] : [];
      }),
    };
    startGestureKeys(event.evt);
  }, [beginCrop, cropMode, editable, effectiveElementsRef, movableSelectionIds, nodeRefs, startGestureKeys, transformerRef]);

  const boundTransformBox = useCallback((oldBox: TransformerBox, newBox: TransformerBox): TransformerBox => {
    const gesture = gestureRef.current;
    const box = gesture?.keys.shift && !gesture.ended ? keepBoxRatio(newBox, gesture.anchor, gesture.ratio) : newBox;
    return Math.abs(box.width) < MIN_BOX_SIZE || Math.abs(box.height) < MIN_BOX_SIZE ? oldBox : box;
  }, []);

  const handleNodeTransform = useCallback(() => {
    const gesture = gestureRef.current;
    if (gesture?.ended) return;
    if (handleCropTransform(gesture?.keys.shift)) { setGuideLines([]); return; }
    setCanvasInteracting(true);
    let nextGuides: GuideLine[] = [];

    for (const id of movableSelectionIds) {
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

      const origin = gesture?.origins.find((entry) => entry.id === id);
      const alone = movableSelectionIds.length === 1;
      const box = readTransformedBox(node, alone && gesture?.side && origin ? origin.element.rotation : null, Number(origin?.attrs.scaleX) < 0);
      let { x, y, width, height } = box;

      // Guides are straight, so the sides of a turned box have nothing to line up with.
      if (gesture?.side && !gesture.keys.alt && Math.abs(box.rotation % 360) < 0.01) {
        // Dragging a handle past the opposite side swaps the side it moves.
        const side = {
          x: gesture.side.x * box.scaleX * (Number(origin?.attrs.scaleX) < 0 ? -1 : 1),
          y: gesture.side.y * box.scaleY * (Number(origin?.attrs.scaleY) < 0 ? -1 : 1),
        };
        const snap = resolveTransformSnap(
          { id, x, y, width, height },
          mapSnapBoxes(effectiveElementsRef.current, new Set(movableSelectionIds)),
          scene.width,
          scene.height,
          anchorForSide(side),
          gesture.keys.shift || (side.x !== 0 && side.y !== 0),
        );
        ({ x, y, width, height } = snap);
        nextGuides = snap.guides;
      }

      node.setAttrs({
        x,
        y,
        rotation: box.rotation,
        skewX: 0,
        skewY: 0,
        scaleX: box.scaleX,
        scaleY: box.scaleY,
        width,
        height,
        offsetX: box.scaleX < 0 ? width : 0,
        offsetY: box.scaleY < 0 ? height : 0,
      });

      for (const child of node.children ?? []) {
        if (activeElement.type === 'text' && !child.hasName('element-bounds')) {
          child.setAttrs({ width });
          continue;
        }
        child.setAttrs({ width, height });
      }

      applyDraftPatch(id, { x, y, width, height, rotation: box.rotation });
    }
    setGuideLines(nextGuides);
  }, [applyDraftPatch, effectiveElementsRef, handleCropTransform, movableSelectionIds, nodeRefs, scene.height, scene.width, setCanvasInteracting, setGuideLines]);

  const handleNodeTransformEnd = useCallback(async () => {
    const gesture = gestureRef.current;
    // Konva reports the end once for every selected node.
    if (gesture?.ended) return;
    if (gesture) gesture.ended = true;
    stopGestureKeys();
    setGuideLines([]);
    if (await handleCropTransformEnd()) return;
    await commitSelectionFromNodes(movableSelectionIds);
  }, [commitSelectionFromNodes, handleCropTransformEnd, movableSelectionIds, setGuideLines, stopGestureKeys]);

  return { boundTransformBox, handleNodeTransformStart, handleNodeTransform, handleNodeTransformEnd };
}
