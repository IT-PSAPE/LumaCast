import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import { isCanvasElementCroppable } from './scene-stage-editor-utils';
import type { SceneStageElementsPort } from './use-scene-stage-editor';
import { useSceneStageGestureKeys } from './use-scene-stage-gesture-keys';
import { findElementMedia, readSourceDrawRect, type useSceneStageMediaCrop } from './use-scene-stage-media-crop';

/** Name of the shape that takes presses inside the frame, whatever lies on top of the picture. */
export const CROP_FRAME_NAME = 'crop-frame';
/** These use Enter and Escape themselves. */
const KEY_OWNERS = 'input, textarea, select, [contenteditable], [role="dialog"], [role="menu"]';

interface SceneStageCropModeParams {
  editable: boolean;
  stageRef: RefObject<Konva.Stage | null>;
  nodeRefs: RefObject<Map<Id, Konva.Group>>;
  effectiveElements: SlideElement[];
  selectedElementIds: Id[];
  mediaCrop: ReturnType<typeof useSceneStageMediaCrop>;
  discardDrafts: (ids: readonly Id[]) => void;
  elements: Pick<SceneStageElementsPort, 'selectElement' | 'setCanvasInteracting'>;
}

/** Crop mode for one picture: its handles crop without a key and dragging inside the frame moves the picture. */
export function useSceneStageCropMode({
  editable, stageRef, nodeRefs, effectiveElements, selectedElementIds, mediaCrop, discardDrafts,
  elements: { selectElement, setCanvasInteracting },
}: SceneStageCropModeParams) {
  const [modeId, setModeId] = useState<Id | null>(null);
  const croppingElement = editable && modeId !== null && selectedElementIds.length === 1 && selectedElementIds[0] === modeId
    ? effectiveElements.find((element) => element.id === modeId && isCanvasElementCroppable(element)) ?? null
    : null;
  const cropping = croppingElement !== null;
  const pressedAtRef = useRef<{ x: number; y: number } | null>(null);
  const panRef = useRef<{ elementId: Id; frame: Konva.Node } | null>(null);
  const { beginPan, cancelTransform, handleTransform, handleTransformEnd } = mediaCrop;

  // Selecting, unlocking or restoring the element later must not bring the mode back.
  useEffect(() => { if (!cropping) setModeId(null); }, [cropping, modeId]);

  const enterCropMode = useCallback((id: Id) => {
    if (!readSourceDrawRect(findElementMedia(nodeRefs.current.get(id)))) return;
    selectElement(id);
    setModeId(id);
  }, [nodeRefs, selectElement]);

  useEffect(() => {
    if (!cropping) return;
    function onKeyDown(event: KeyboardEvent) {
      if ((event.key !== 'Enter' && event.key !== 'Escape') || event.isComposing) return;
      // Escape cancels a running drag first.
      if (Konva.isDragging() || Konva.isTransforming()) return;
      const owners = event.key === 'Enter' ? `button, ${KEY_OWNERS}` : KEY_OWNERS;
      if (event.target instanceof Element && event.target.closest(owners)) return;
      event.preventDefault();
      event.stopPropagation();
      // The Enter that started the mode can still be held.
      if (!event.repeat) setModeId(null);
    }
    function onMouseDown(event: MouseEvent) {
      const stage = stageRef.current;
      if (stage && event.target instanceof Node && stage.container().contains(event.target)) {
        // Konva hits nothing between a drag and the next frame, when the second press of a double-click can come.
        for (const layer of stage.getLayers()) layer.drawHit();
        stage.setPointersPositions(event);
        const point = stage.getPointerPosition();
        const hit = point && stage.getIntersection(point);
        if (hit?.hasName(CROP_FRAME_NAME) || hit?.hasName('_anchor')) return;
      }
      setModeId(null);
    }
    // Capture runs before the canvas and the app's shortcuts.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [cropping, stageRef]);

  const { startGestureKeys, stopGestureKeys } = useSceneStageGestureKeys({
    onKeys: () => undefined,
    onCancel: () => {
      const pan = panRef.current;
      panRef.current = null;
      stopGestureKeys();
      if (!pan) return;
      cancelTransform();
      discardDrafts([pan.elementId]);
      setCanvasInteracting(false);
      // Ends the drag in Konva, which reports it to handlePanEnd.
      pan.frame.stopDrag();
    },
  });

  const handlePanPress = useCallback((event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    pressedAtRef.current = event.target.getStage()?.getPointerPosition() ?? null;
  }, []);

  const handlePanStart = useCallback((event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const elementId = beginPan(pressedAtRef.current);
    if (elementId === null) return;
    panRef.current = { elementId, frame: event.target };
    startGestureKeys(event.evt);
  }, [beginPan, startGestureKeys]);

  const handlePanMove = useCallback(() => { if (panRef.current) handleTransform(); }, [handleTransform]);

  const handlePanEnd = useCallback(async () => {
    if (!panRef.current) return;
    panRef.current = null;
    stopGestureKeys();
    await handleTransformEnd();
  }, [handleTransformEnd, stopGestureKeys]);

  return { croppingElement, enterCropMode, handlePanPress, handlePanStart, handlePanMove, handlePanEnd };
}
