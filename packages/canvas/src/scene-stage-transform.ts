import type Konva from 'konva';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';

const NODE_ATTRS = ['x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY', 'offsetX', 'offsetY', 'skewX', 'skewY'] as const;

/** An element and its canvas node as they were when a transform began. */
export interface TransformOrigin {
  id: Id;
  element: SlideElement;
  node: Konva.Group;
  attrs: Record<string, unknown>;
  children: Array<{ node: Konva.Node; attrs: Record<string, unknown> }>;
}

export function captureTransformOrigin(element: SlideElement, node: Konva.Group): TransformOrigin {
  const attrs = node.getAttrs() as Record<string, unknown>;
  return {
    id: element.id,
    element,
    node,
    attrs: Object.fromEntries(NODE_ATTRS.map((key) => [key, attrs[key]])),
    children: node.children.map((child) => {
      const { width, height } = child.getAttrs() as Record<string, unknown>;
      return { node: child, attrs: { width, height } };
    }),
  };
}

export function restoreTransformOrigin(origin: TransformOrigin, withChildren: boolean): void {
  origin.node.setAttrs(origin.attrs);
  if (withChildren) for (const child of origin.children) child.node.setAttrs(child.attrs);
}

export interface TransformedBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** -1 where the content is mirrored inside the box. */
  scaleX: 1 | -1;
  scaleY: 1 | -1;
}

/**
 * The box a node covers after a transformer step. Konva describes a mirrored
 * node as a half turn plus one mirrored axis, so the axes are read against the
 * rotation the box is known to have: its own while resizing, and that of the
 * unmirrored content while rotating.
 */
export function readTransformedBox(node: Konva.Group, resizedRotation: number | null, mirroredX: boolean): TransformedBox {
  const transform = node.getTransform();
  const [a, b, c, d] = transform.getMatrix();
  const direction = mirroredX ? -1 : 1;
  const angle = resizedRotation === null ? Math.atan2(direction * b, direction * a) : resizedRotation * Math.PI / 180;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const scaleX = a * cosine + b * sine;
  const scaleY = d * cosine - c * sine;
  const origin = transform.point({ x: scaleX < 0 ? node.width() : 0, y: scaleY < 0 ? node.height() : 0 });
  return {
    ...origin,
    width: Math.max(1, node.width() * Math.abs(scaleX)),
    height: Math.max(1, node.height() * Math.abs(scaleY)),
    rotation: resizedRotation ?? angle * 180 / Math.PI,
    scaleX: scaleX < 0 ? -1 : 1,
    scaleY: scaleY < 0 ? -1 : 1,
  };
}

/** The sides of a box that a handle moves: -1 for left or top, 1 for right or bottom and 0 for neither. */
export interface HandleSide {
  x: number;
  y: number;
}

/**
 * Reads the sides from where the handle is. Its name does not tell, because
 * Konva turns and mirrors the handles along with a mirrored node.
 */
export function readHandleSide(transformer: Konva.Transformer, anchor: string, rotation: number): HandleSide | null {
  const handle = transformer.findOne(`.${anchor}`)?.getAbsolutePosition();
  const start = transformer.findOne('.top-left')?.getAbsolutePosition();
  const end = transformer.findOne('.bottom-right')?.getAbsolutePosition();
  if (anchor === 'rotater' || !handle || !start || !end) return null;
  const x = handle.x - (start.x + end.x) / 2;
  const y = handle.y - (start.y + end.y) / 2;
  const angle = rotation * Math.PI / 180;
  const side = (distance: number) => Math.abs(distance) < 1 ? 0 : Math.sign(distance);
  return {
    x: side(x * Math.cos(angle) + y * Math.sin(angle)),
    y: side(y * Math.cos(angle) - x * Math.sin(angle)),
  };
}

export function anchorForSide({ x, y }: HandleSide): string {
  const vertical = y < 0 ? 'top' : y > 0 ? 'bottom' : 'middle';
  return `${vertical}-${x < 0 ? 'left' : x > 0 ? 'right' : 'center'}`;
}

export interface TransformerBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Radians. */
  rotation: number;
}

/** Gives a box resized from the middle of one side its original ratio, keeping that side's centre line in place. */
export function keepBoxRatio(box: TransformerBox, anchor: string, ratio: number): TransformerBox {
  const sideways = anchor === 'middle-left' || anchor === 'middle-right';
  if (!sideways && anchor !== 'top-center' && anchor !== 'bottom-center') return box;
  const cosine = Math.cos(box.rotation);
  const sine = Math.sin(box.rotation);
  if (sideways) {
    const height = Math.sign(box.height) * Math.abs(box.width) / ratio;
    const shift = (box.height - height) / 2;
    return { ...box, height, x: box.x - sine * shift, y: box.y + cosine * shift };
  }
  const width = Math.sign(box.width) * Math.abs(box.height) * ratio;
  const shift = (box.width - width) / 2;
  return { ...box, width, x: box.x + cosine * shift, y: box.y + sine * shift };
}
