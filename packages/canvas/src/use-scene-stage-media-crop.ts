import { useCallback, useRef, type RefObject } from 'react';
import type Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import { readMediaCrop } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import {
  computeMediaCropGesture, mapFrameToCrop, panMediaSource, type CropTransformHandle, type CropTransformRect,
} from './media-crop-transform';
import { isCanvasElementCroppable } from './scene-stage-editor-utils';
import type { HandleSide } from './scene-stage-transform';
import type { SceneStageElementsPort } from './use-scene-stage-editor';

interface Point { x: number; y: number }

interface CropSession {
  /** Whether the gesture is a crop right now, by a held key or in crop mode. */
  active: boolean;
  element: SlideElement;
  node: Konva.Group;
  initialAttrs: Record<string, unknown>;
  /** Null while the picture moves inside its frame. */
  handle: CropTransformHandle | null;
  inverse: Konva.Transform;
  transform: Konva.Transform;
  pointer: Point;
  sourceDrawRect: CropTransformRect | null;
  media: Konva.Image | null;
  mediaAttrs: Record<string, unknown> | null;
  initialMediaCrop: CropTransformRect | null;
  rects: Array<{ node: Konva.Node; attrs: Record<string, unknown> }>;
  sourceWidth: number;
  sourceHeight: number;
  update: ElementUpdateInput | null;
  previewed: boolean;
  /** Second press of a double-click, which shows the whole picture again unless it becomes a drag. */
  resets: boolean;
}

interface MediaCropParams {
  editable: boolean;
  stageRef: RefObject<Konva.Stage | null>;
  transformerRef: RefObject<Konva.Transformer | null>;
  nodeRefs: RefObject<Map<Id, Konva.Group>>;
  effectiveElementsRef: RefObject<SlideElement[]>;
  baseElementsRef: RefObject<SlideElement[]>;
  selectedElementIdsRef: RefObject<Id[]>;
  applyDraftPatch: (id: Id, patch: Partial<SlideElement>) => void;
  flushDraftBuffer: () => void;
  elements: Pick<SceneStageElementsPort, 'commitElementUpdates' | 'setDraftElements' | 'setCanvasInteracting'>;
}

/** Cropping can take over one transformer gesture and hand it back,
 * using its initial source mapping throughout. Repeated preview ticks never
 * accumulate scale errors. */
export function useSceneStageMediaCrop(params: MediaCropParams) {
  const sessionRef = useRef<CropSession | null>(null);
  const {
    editable, stageRef, transformerRef, nodeRefs, effectiveElementsRef,
    baseElementsRef, selectedElementIdsRef, applyDraftPatch, flushDraftBuffer,
    elements: { commitElementUpdates, setDraftElements, setCanvasInteracting },
  } = params;

  const createSession = useCallback((side: HandleSide | null, active: boolean, pointer: Point | null | undefined): CropSession | null => {
    const ids = selectedElementIdsRef.current;
    if (!editable || ids.length !== 1) return null;
    const element = effectiveElementsRef.current.find((entry) => entry.id === ids[0]);
    const node = nodeRefs.current.get(ids[0]);
    if (!element || !node || !pointer || !isCanvasElementCroppable(element)) return null;

    const media = findElementMedia(node);
    const { width: sourceWidth, height: sourceHeight } = sourceSize(media);
    const inverse = node.getAbsoluteTransform().copy().invert();
    return {
      active, element, node, initialAttrs: { ...node.getAttrs() }, handle: side && sourceHandle(side, node),
      inverse, transform: node.getTransform().copy(), pointer: inverse.point(pointer),
      sourceDrawRect: readSourceDrawRect(media), media, sourceWidth, sourceHeight, update: null, previewed: false, resets: false,
      mediaAttrs: media ? { ...media.getAttrs() } : null,
      initialMediaCrop: media ? { ...media.crop() } : null,
      rects: node.children.filter((child) => child.getClassName() === 'Rect')
        .map((child) => ({ node: child, attrs: { ...child.getAttrs() } })),
    };
  }, [editable, nodeRefs, effectiveElementsRef, selectedElementIdsRef]);

  const beginTransform = useCallback((side: HandleSide, cropping: boolean, pressCount: number) => {
    sessionRef.current = createSession(side, cropping, stageRef.current?.getPointerPosition());
    if (sessionRef.current) sessionRef.current.resets = cropping && pressCount === 2;
    if (sessionRef.current?.active) setCanvasInteracting(true);
    return sessionRef.current?.active ?? false;
  }, [createSession, setCanvasInteracting, stageRef]);

  /** Starts moving the picture inside its frame, from where the pointer was pressed. */
  const beginPan = useCallback((pressedAt: Point | null) => {
    sessionRef.current = createSession(null, true, pressedAt);
    if (sessionRef.current) setCanvasInteracting(true);
    return sessionRef.current?.element.id ?? null;
  }, [createSession, setCanvasInteracting]);

  /** Turns a running gesture into a crop or back, if its element can be cropped. The caller applies the next step. */
  const setCropping = useCallback((cropping: boolean) => {
    const session = sessionRef.current;
    if (!session) return false;
    if (session.active === cropping) return cropping;
    restorePreview(session);
    session.active = cropping;
    session.update = null;
    session.previewed = true;
    setCanvasInteracting(true);
    applyDraftPatch(session.element.id, { payload: session.element.payload });
    return cropping;
  }, [applyDraftPatch, setCanvasInteracting]);

  const cancelTransform = useCallback(() => {
    if (sessionRef.current) restorePreview(sessionRef.current);
    sessionRef.current = null;
  }, []);

  const handleTransform = useCallback((keepRatio = false) => {
    const session = sessionRef.current;
    if (!session?.active) return false;
    const { element, node, handle, sourceDrawRect, media } = session;
    const pointer = stageRef.current?.getPointerPosition();
    const local = pointer ? session.inverse.point(pointer) : session.pointer;
    const startFrame = { x: 0, y: 0, width: element.width, height: element.height };
    const deltaX = local.x - session.pointer.x;
    const deltaY = local.y - session.pointer.y;
    const source = sourceDrawRect && !handle ? panMediaSource(startFrame, sourceDrawRect, deltaX, deltaY) : sourceDrawRect;
    const result = !source ? null : handle
      ? computeMediaCropGesture({ frame: startFrame, handle, deltaX, deltaY, sourceDrawRect: source, keepRatio })
      : mapFrameToCrop(startFrame, source);
    // Missing metadata and empty intersections never fall back to rescaling.
    if (!result || !media || !source || !sourceDrawRect) {
      node.setAttrs(session.update ? {
        x: session.update.x, y: session.update.y,
        width: session.update.width, height: session.update.height,
        scaleX: session.initialAttrs.scaleX ?? 1, scaleY: session.initialAttrs.scaleY ?? 1,
        offsetX: Number(session.initialAttrs.scaleX) < 0 ? session.update.width : 0,
        offsetY: Number(session.initialAttrs.scaleY) < 0 ? session.update.height : 0,
      } : session.initialAttrs);
      node.setAttrs(uprightAttrs(session));
      transformerRef.current?.forceUpdate();
      return true;
    }
    const { frame, crop, cropFrame } = result;
    if (isSameRect(frame, startFrame) && isSameRect(source, sourceDrawRect)) {
      session.update = null;
      restorePreview(session);
      if (session.previewed) applyDraftPatch(element.id, {
        x: element.x, y: element.y, width: element.width, height: element.height, payload: element.payload,
      });
      transformerRef.current?.forceUpdate();
      return true;
    }
    const base = baseElementsRef.current.find((entry) => entry.id === element.id);
    if (!base) { node.setAttrs(session.initialAttrs); return true; }
    const geometry = placeFrame(session, frame);
    const payload = { ...base.payload, crop, cropFrame };
    // The frame of a moved picture is left alone, so it is not written either.
    const authoredFrame = handle ? geometry : {};
    session.update = { id: element.id, ...authoredFrame, payload, ...cropOverrides(base) };
    session.previewed = true;
    const flipX = Number(session.initialAttrs.scaleX) < 0;
    const flipY = Number(session.initialAttrs.scaleY) < 0;
    node.setAttrs({
      ...geometry, ...uprightAttrs(session), scaleX: flipX ? -1 : 1, scaleY: flipY ? -1 : 1,
      offsetX: flipX ? frame.width : 0, offsetY: flipY ? frame.height : 0,
    });
    // Apply the exact source mapping before React's buffered draft paints.
    // A proxy can be replaced by its full-resolution resource mid-gesture.
    // Keep the normalized mapping, but use the current resource's pixel units.
    const currentSource = sourceSize(media);
    const sourceWidth = currentSource.width || session.sourceWidth;
    const sourceHeight = currentSource.height || session.sourceHeight;
    media.setAttrs({
      image: media.image(),
      x: cropFrame.x * frame.width, y: cropFrame.y * frame.height,
      width: cropFrame.width * frame.width, height: cropFrame.height * frame.height,
      crop: { x: crop.x * sourceWidth, y: crop.y * sourceHeight,
        width: crop.width * sourceWidth, height: crop.height * sourceHeight },
    });
    for (const child of node.children) {
      if (child.getClassName() === 'Rect') child.setAttrs({ width: frame.width, height: frame.height });
    }
    // Draft resolved styling while only crop fields are authored on commit.
    applyDraftPatch(element.id, { ...authoredFrame, payload: { ...element.payload, crop, cropFrame } });
    transformerRef.current?.forceUpdate();
    node.getLayer()?.batchDraw();
    return true;
  }, [stageRef, transformerRef, baseElementsRef, applyDraftPatch]);

  const handleTransformEnd = useCallback(async () => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session?.active) return false;
    flushDraftBuffer();
    try {
      const base = baseElementsRef.current.find((entry) => entry.id === session.element.id);
      const update = session.update ?? (session.resets && !session.previewed && base ? withoutCrop(session, base) : null);
      if (update) await commitElementUpdates([update]);
      else if (session.previewed) setDraftElements((current) => {
        const next = { ...current };
        delete next[session.element.id];
        return next;
      });
    } catch {
      // Existing mutation reporting presents the error. Remove the failed
      // preview so the canvas returns to its last authored state.
      restorePreview(session);
      transformerRef.current?.forceUpdate();
      session.node.getLayer()?.batchDraw();
      setDraftElements((current) => {
        const next = { ...current };
        delete next[session.element.id];
        return next;
      });
    } finally {
      setCanvasInteracting(false);
    }
    return true;
  }, [baseElementsRef, flushDraftBuffer, commitElementUpdates, setDraftElements, setCanvasInteracting, transformerRef]);

  return { beginTransform, beginPan, setCropping, cancelTransform, handleTransform, handleTransformEnd };
}

/** Konva describes a step of a mirrored picture as a half turn. */
function uprightAttrs(session: CropSession) {
  return { rotation: session.element.rotation, skewX: 0, skewY: 0 };
}

/** Where a frame given in the picture's own space sits on the slide. */
function placeFrame(session: CropSession, frame: CropTransformRect): CropTransformRect {
  const origin = session.transform.point({
    x: frame.x + (Number(session.initialAttrs.scaleX) < 0 ? frame.width : 0),
    y: frame.y + (Number(session.initialAttrs.scaleY) < 0 ? frame.height : 0),
  });
  return { x: origin.x, y: origin.y, width: frame.width, height: frame.height };
}

/** The whole picture, with the part already visible left where it is. */
function withoutCrop(session: CropSession, base: SlideElement): ElementUpdateInput | null {
  const { element, sourceDrawRect: source } = session;
  if (!source) return null;
  // A picture that fills a frame of another shape is cut off without a stored crop.
  const cutOff = source.x < -0.01 || source.y < -0.01
    || source.x + source.width > element.width + 0.01 || source.y + source.height > element.height + 0.01;
  if (!cutOff && !('crop' in element.payload && readMediaCrop(element.payload))) return null;
  return {
    id: base.id, ...placeFrame(session, source),
    payload: { ...base.payload, crop: null, cropFrame: null }, ...cropOverrides(base),
  };
}

function cropOverrides(base: SlideElement): Pick<ElementUpdateInput, 'themeOverrideKeys'> {
  return base.sourceThemeElementId
    ? { themeOverrideKeys: [...new Set([...(base.themeOverrideKeys ?? []), 'crop', 'cropFrame'])].sort() }
    : {};
}

function restorePreview(session: CropSession) {
  session.node.setAttrs(session.initialAttrs);
  if (session.media && session.mediaAttrs) {
    const image = session.media.image();
    const size = sourceSize(session.media);
    session.media.setAttrs({ ...session.mediaAttrs, image });
    const crop = session.initialMediaCrop;
    if (crop && crop.width > 0 && crop.height > 0 && session.sourceWidth > 0 && session.sourceHeight > 0) {
      session.media.crop({
        x: crop.x * size.width / session.sourceWidth, y: crop.y * size.height / session.sourceHeight,
        width: crop.width * size.width / session.sourceWidth, height: crop.height * size.height / session.sourceHeight,
      });
    }
  }
  for (const rect of session.rects) rect.node.setAttrs(rect.attrs);
  session.node.getLayer()?.batchDraw();
}

/** Source coordinates use the unflipped media axes, while the side is that of the displayed box. */
function sourceHandle(side: HandleSide, node: Konva.Group): CropTransformHandle {
  const x = node.scaleX() < 0 ? -side.x : side.x;
  const y = node.scaleY() < 0 ? -side.y : side.y;
  return `${y < 0 ? 'n' : y > 0 ? 's' : ''}${x < 0 ? 'w' : x > 0 ? 'e' : ''}` as CropTransformHandle;
}

function isSameRect(a: CropTransformRect, b: CropTransformRect): boolean {
  return Math.abs(a.x - b.x) < 1e-8 && Math.abs(a.y - b.y) < 1e-8
    && Math.abs(a.width - b.width) < 1e-8 && Math.abs(a.height - b.height) < 1e-8;
}

export function findElementMedia(node: Konva.Group | undefined): Konva.Image | null {
  return node?.findOne<Konva.Image>('.element-media') ?? null;
}

/** Where the whole picture would be drawn, in the element's own space. Null until its size is known. */
export function readSourceDrawRect(media: Konva.Image | null): CropTransformRect | null {
  const { width: sourceWidth, height: sourceHeight } = sourceSize(media);
  if (!media || !(sourceWidth > 0 && sourceHeight > 0 && media.width() > 0 && media.height() > 0)) return null;
  const region = media.crop();
  const crop = region && region.width > 0 && region.height > 0
    ? region : { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
  const width = media.width() * sourceWidth / crop.width;
  const height = media.height() * sourceHeight / crop.height;
  return { x: media.x() - crop.x / sourceWidth * width, y: media.y() - crop.y / sourceHeight * height, width, height };
}

function sourceSize(media: Konva.Image | null) {
  const resource = media?.image() as {
    naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number;
  } | undefined;
  return {
    width: resource?.naturalWidth || resource?.videoWidth || 0,
    height: resource?.naturalHeight || resource?.videoHeight || 0,
  };
}
