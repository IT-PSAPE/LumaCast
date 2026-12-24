import { computeGroupBoundingTransform, flattenSourceNodes, transformGroupChildren } from '@lumacast/stream-model';
import type { SourceTransform, StreamSource } from '@lumacast/stream-model';

/** Source ids in the same front-to-back order shown by the Sources dock. */
export function sourceRowOrder(sources: readonly StreamSource[], collapsedGroupIds: readonly string[] = []): string[] {
  const ids: string[] = [];
  for (const source of [...sources].reverse()) {
    ids.push(source.id);
    if (source.kind === 'group' && !collapsedGroupIds.includes(source.id)) {
      ids.push(...sourceRowOrder(source.children ?? [], collapsedGroupIds));
    }
  }
  return ids;
}

/** Canvas range order excludes hidden descendants and audio-only layer rows. */
export function sourceCanvasSelectionOrder(sources: readonly StreamSource[]): string[] {
  const byId = new Map(flattenSourceNodes(sources).map((source) => [source.id, source] as const));
  return sourceRowOrder(sources).filter((id) => {
    const source = byId.get(id);
    return source !== undefined && isSourceVisibleInTree(sources, id) && supportsTransform(source);
  });
}

/** Return only selected nodes whose selected ancestors do not already own the subtree. */
export function selectedSourceRoots(sources: readonly StreamSource[], selectedIds: readonly string[]): StreamSource[] {
  const selected = new Set(selectedIds);
  const roots: StreamSource[] = [];
  const visit = (nodes: readonly StreamSource[], selectedAncestor: boolean) => {
    for (const source of nodes) {
      const isSelected = selected.has(source.id);
      if (isSelected && !selectedAncestor) roots.push(source);
      if (source.kind === 'group') visit(source.children ?? [], selectedAncestor || isSelected);
    }
  };
  visit(sources, false);
  return roots;
}

/** True when the source is visible through every containing group. */
export function isSourceVisibleInTree(sources: readonly StreamSource[], sourceId: string): boolean {
  const visit = (nodes: readonly StreamSource[], ancestorsVisible: boolean): boolean => {
    for (const source of nodes) {
      const visible = ancestorsVisible && source.visible !== false;
      if (source.id === sourceId) return visible;
      if (source.kind === 'group' && visit(source.children ?? [], visible)) return true;
    }
    return false;
  };
  return visit(sources, true);
}

function supportsTransform(source: StreamSource): boolean {
  return source.kind !== 'microphone' && source.kind !== 'desktop-audio' && source.kind !== 'application-audio'
    && !(source.kind === 'media' && source.mediaKind === 'audio');
}

/** Group resize transforms every transformable descendant, so it is safe only when none are protected. */
export function canResizeSourceTree(source: StreamSource): boolean {
  if (source.visible === false || source.locked) return false;
  if (source.kind !== 'group') return supportsTransform(source);
  return (source.children ?? []).every(canResizeSourceTree);
}

/** Canvas transforms are disabled when this source or any containing group is protected. */
export function isSourceTransformableInTree(sources: readonly StreamSource[], sourceId: string): boolean {
  const visit = (nodes: readonly StreamSource[], ancestorsTransformable: boolean): boolean => {
    for (const source of nodes) {
      const transformable = ancestorsTransformable && source.visible !== false && !source.locked;
      if (source.id === sourceId) return transformable && supportsTransform(source);
      if (source.kind === 'group' && visit(source.children ?? [], transformable)) return true;
    }
    return false;
  };
  return visit(sources, true);
}

function translateTransform(transform: SourceTransform, dx: number, dy: number): SourceTransform {
  return { ...transform, x: Math.round(transform.x + dx), y: Math.round(transform.y + dy) };
}

/**
 * Translate selected source roots as one canvas gesture. A selected group moves
 * its visible, unlocked transformable descendants; protected descendants and
 * descendants beneath protected groups stay in place.
 */
export function translateSourceSelection(
  sources: readonly StreamSource[],
  selectedIds: readonly string[],
  dx: number,
  dy: number,
  movableIds?: readonly string[],
): StreamSource[] {
  if (dx === 0 && dy === 0 || selectedIds.length === 0) return [...sources];
  const selected = new Set(selectedIds);
  const movable = movableIds ? new Set(movableIds) : null;
  const translateNodes = (
    nodes: readonly StreamSource[],
    ancestorsMovable: boolean,
    selectedAncestor: boolean,
  ): StreamSource[] => nodes.map((source) => {
    if (!ancestorsMovable || source.visible === false || source.locked) return source;
    const ownsSubtree = selectedAncestor || selected.has(source.id);
    if (source.kind === 'group') {
      const children = translateNodes(source.children ?? [], true, ownsSubtree);
      if (children.every((child, index) => child === source.children?.[index])) return source;
      const bounds = computeGroupBoundingTransform(children);
      const transform = bounds
        ? { ...bounds, ...(source.transform.rotation === undefined ? {} : { rotation: source.transform.rotation }) }
        : source.transform;
      return { ...source, children, transform };
    }
    if (!ownsSubtree || (movable !== null && !movable.has(source.id)) || !supportsTransform(source)) return source;
    return { ...source, transform: translateTransform(source.transform, dx, dy) };
  });

  return translateNodes(sources, true, false);
}

/** The box that carries the resize and rotate handles, and the sources that follow it. */
export interface SourceSelectionBox {
  sourceIds: string[];
  /** One source keeps its own rotation. A group and several sources start upright, around everything they hold. */
  transform: SourceTransform;
}

/** Locked, hidden and audio-only sources stay out of the box, so the rest of the selection can still be resized. */
export function sourceSelectionBox(sources: readonly StreamSource[], selectedIds: readonly string[]): SourceSelectionBox | null {
  const members = selectedSourceRoots(sources, selectedIds)
    .filter((source) => isSourceTransformableInTree(sources, source.id) && canResizeSourceTree(source));
  const [only] = members;
  const transform = members.length === 1
    ? { ...only!.transform, rotation: only!.kind === 'group' ? 0 : only!.transform.rotation ?? 0 }
    : computeGroupBoundingTransform(members);
  return transform ? { sourceIds: members.map((source) => source.id), transform } : null;
}

/** Moves, scales and turns sources along with their selection box. */
export function transformSourceSelection(
  sources: readonly StreamSource[],
  sourceIds: readonly string[],
  from: SourceTransform,
  to: SourceTransform,
): StreamSource[] {
  return sources.map((source) => {
    if (sourceIds.includes(source.id)) return transformGroupChildren([source], from, to)[0]!;
    if (source.kind !== 'group') return source;
    const children = transformSourceSelection(source.children ?? [], sourceIds, from, to);
    if (children.every((child, index) => child === source.children?.[index])) return source;
    const bounds = computeGroupBoundingTransform(children);
    return {
      ...source, children,
      transform: bounds ? { ...bounds, ...(source.transform.rotation === undefined ? {} : { rotation: source.transform.rotation }) } : source.transform,
    };
  });
}

/** Smallest width/height, in canvas pixels, that keyboard resizing can reach. */
export const MIN_KEYBOARD_RESIZE_SIZE = 8;

/**
 * Resize selected leaf sources by a width/height delta, anchored at the top-left
 * corner. Hidden, locked and group sources (and anything beneath them) are left
 * untouched, and a source never shrinks below MIN_KEYBOARD_RESIZE_SIZE.
 */
export function resizeSourceSelection(
  sources: readonly StreamSource[],
  selectedIds: readonly string[],
  dw: number,
  dh: number,
): StreamSource[] {
  if ((dw === 0 && dh === 0) || selectedIds.length === 0) return [...sources];
  const selected = new Set(selectedIds);
  const resizeNodes = (nodes: readonly StreamSource[], ancestorsOk: boolean, selectedAncestor: boolean): StreamSource[] => nodes.map((source) => {
    if (!ancestorsOk || source.visible === false || source.locked) return source;
    const owns = selectedAncestor || selected.has(source.id);
    if (source.kind === 'group') {
      const children = resizeNodes(source.children ?? [], true, owns);
      if (children.every((child, index) => child === source.children?.[index])) return source;
      const bounds = computeGroupBoundingTransform(children);
      return { ...source, children, transform: bounds ? { ...bounds, ...(source.transform.rotation === undefined ? {} : { rotation: source.transform.rotation }) } : source.transform };
    }
    if (!owns || !supportsTransform(source)) return source;
    const width = Math.max(MIN_KEYBOARD_RESIZE_SIZE, Math.round(source.transform.width + dw));
    const height = Math.max(MIN_KEYBOARD_RESIZE_SIZE, Math.round(source.transform.height + dh));
    if (width === source.transform.width && height === source.transform.height) return source;
    return { ...source, transform: { ...source.transform, width, height } };
  });
  return resizeNodes(sources, true, false);
}

/** Selected node outlines that are visible in the canvas, without duplicate child frames. */
export function visibleSelectedSourceRoots(sources: readonly StreamSource[], selectedIds: readonly string[]): StreamSource[] {
  const selected = new Set(selectedIds);
  const roots: StreamSource[] = [];
  const visit = (nodes: readonly StreamSource[], ancestorsVisible: boolean, selectedAncestor: boolean) => {
    if (!ancestorsVisible) return;
    for (const source of nodes) {
      if (source.visible === false) continue;
      const isSelected = selected.has(source.id);
      if (isSelected && !selectedAncestor) roots.push(source);
      if (source.kind === 'group') visit(source.children ?? [], true, selectedAncestor || isSelected);
    }
  };
  visit(sources, true, false);
  return roots;
}
