import { frameToImage, imageToFrame, shownCrop, type Point, type Recipe, type Size } from '@lumacast/photo-model';
import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { Box } from './view';

/** Takes places on the photo to places on the stage and back. */
export interface Place {
  box: Box;
  toStage: (point: Point) => [number, number];
  toImage: (x: number, y: number) => [number, number];
  /** A length given as a share of the photo's longer edge, in CSS pixels. */
  length: (share: number) => number;
}

export function placeOf(photo: Size, recipe: Recipe, box: Box, picture: Size, uncropped = false): Place {
  const crop = uncropped ? { x: 0, y: 0, width: 1, height: 1 } : shownCrop(photo, recipe);
  const scale = box.width / picture.width;
  return {
    box,
    toStage(point) {
      const [x, y] = imageToFrame(point, photo, recipe);
      return [box.left + ((x - crop.x) / crop.width) * box.width, box.top + ((y - crop.y) / crop.height) * box.height];
    },
    toImage(x, y) {
      const [px, py] = frameToImage([crop.x + ((x - box.left) / box.width) * crop.width, crop.y + ((y - box.top) / box.height) * crop.height], photo, recipe);
      return [px, py];
    },
    length: (share) => share * Math.max(photo.width, photo.height) * scale,
  };
}

export interface DragPoint { x: number; y: number; dx: number; dy: number; shift: boolean; alt: boolean }
interface DragHandlers { onMove: (point: DragPoint) => void; onEnd?: (point: DragPoint, moved: boolean) => void; onCancel?: () => void }

/**
 * One pointer gesture, from press to release, in the coordinates of the stage, or of the element itself outside it. Escape and a lost pointer take it back.
 * `begin` returns what the gesture does, or null to leave the press alone.
 */
export function useDrag(begin: (point: DragPoint, event: ReactPointerEvent) => DragHandlers | null) {
  const end = useRef<(() => void) | null>(null);
  return (event: ReactPointerEvent<Element>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const stage = event.currentTarget.closest('[data-stage]') ?? event.currentTarget;
    const rect = stage.getBoundingClientRect(), from = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const read = (now: { clientX: number; clientY: number; shiftKey: boolean; altKey: boolean }): DragPoint => {
      const x = now.clientX - rect.left, y = now.clientY - rect.top;
      return { x, y, dx: x - from.x, dy: y - from.y, shift: now.shiftKey, alt: now.altKey };
    };
    const handlers = begin(read(event), event);
    if (!handlers) return;
    event.preventDefault();
    event.stopPropagation();
    end.current?.();
    const element = event.currentTarget, pointer = event.pointerId;
    let moved = false;
    element.setPointerCapture(pointer);
    const move = (now: Event) => {
      if (!(now instanceof PointerEvent) || now.pointerId !== pointer) return;
      const point = read(now);
      if (!moved && Math.hypot(point.dx, point.dy) < 3) return;
      moved = true;
      handlers.onMove(point);
    };
    const up = (now: Event) => { if (now instanceof PointerEvent && now.pointerId === pointer) { stop(); handlers.onEnd?.(read(now), moved); } };
    const cancel = () => { stop(); handlers.onCancel?.(); };
    const key = (now: KeyboardEvent) => { if (now.key === 'Escape') { now.stopPropagation(); now.preventDefault(); cancel(); } };
    function stop() {
      end.current = null;
      for (const [name, listener] of [['pointermove', move], ['pointerup', up], ['pointercancel', cancel], ['lostpointercapture', cancel]] as const) element.removeEventListener(name, listener);
      window.removeEventListener('keydown', key, true);
      if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer);
    }
    end.current = cancel;
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', cancel);
    element.addEventListener('lostpointercapture', cancel);
    window.addEventListener('keydown', key, true);
  };
}
