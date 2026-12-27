import type { ResolvedSelection } from '@lumacast/selection';
import { sourceBounds, type RotateHandleSide, type SourceBounds, type SourcePoint, type SourceSnapGuide, type SourceSnapTargets, type SourceSnapTolerance } from '../../source/source-transform';
import { currentSourceSlideIndex, slideshowImageElementKey, sourceSlideImages } from '../../source/slideshow';
import { flattenSourceNodes, isPageSource, type SourceCrop, type SourceTransform, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { movableSelection } from '../../source/source-arrange';
import { selectedSourceRoots, sourceCanvasSelectionOrder } from '../../source/source-selection';

export const SNAP_TOLERANCE_CSS_PX = 6;

/** How far a press travels before it is a drag instead of a click. */
export const DRAG_THRESHOLD_CSS_PX = 3;

type ModifierKeys = { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };

export interface SourceCanvasDrag {
  /** `pan` moves a picture inside its crop. */
  kind: 'move' | 'resize' | 'rotate' | 'pan';
  historyGroup: string;
  pointerId: number;
  sourceId: string;
  sourceIds: string[];
  movableSourceIds: string[];
  sceneId: string;
  /** Pointer position in canvas pixels, at the press and now. */
  start: SourcePoint;
  point: SourcePoint;
  tolerance: SourceSnapTolerance;
  /** The press in window pixels while it can still be a click; null once it is a drag. */
  clickOrigin: SourcePoint | null;
  /** The selection that click makes, when it changes it. */
  clickSelection: ResolvedSelection | null;
  /** Keys held now. They can change at any time during the drag. */
  keys: ModifierKeys;
  origin: SourceTransform;
  originCrop: SourceCrop;
  originBounds: SourceBounds | null;
  /** Everything the drag can change, as it was at the press. Each step starts from here. */
  origins: ReadonlyMap<string, Pick<StreamSource, 'transform' | 'crop'>>;
  snapExcludedSourceIds: string[];
  resizeHandle: string;
  rotateSide: RotateHandleSide;
  /** Null when the source's picture cannot be cropped. */
  cropSize: { width: number; height: number } | null;
  /** Where the visible part of the picture was at the press. */
  cropOrigin: SourceTransform;
  /** Crop mode was on at the press, so the handles crop without a key. */
  cropMode: boolean;
  /** Identifies the step in the project now; null while that is still the origin. */
  applied: string | null;
  /** Where a dragged copy would land, relative to its original. */
  copyOffset: SourcePoint | null;
}

/** A box dragged over empty canvas to select what it touches. */
export interface SourceMarquee {
  pointerId: number;
  sceneId: string;
  start: SourcePoint;
  /** The press in window pixels until the box is large enough to be meant; null after that. */
  clickOrigin: SourcePoint | null;
  /** What was already selected and stays so, with a selection key held. */
  keptIds: string[];
}

export function marqueeBounds(start: SourcePoint, end: SourcePoint): SourceBounds {
  return {
    left: Math.min(start.x, end.x), top: Math.min(start.y, end.y), right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y),
  };
}

/** Sources a marquee touches, front to back. A group counts as one. */
export function sourcesInBounds(scene: StreamScene, area: SourceBounds): string[] {
  return movableSelection(scene.sources, scene.sources.map((source) => source.id))
    .filter(({ bounds }) => bounds.left < area.right && bounds.right > area.left && bounds.top < area.bottom && bounds.bottom > area.top)
    .map(({ id }) => id).reverse();
}

export function heldKeys({ shiftKey, altKey, ctrlKey, metaKey }: ModifierKeys): ModifierKeys {
  return { shiftKey, altKey, ctrlKey, metaKey };
}

export function sourceOrigins(sources: readonly StreamSource[], affectedIds: ReadonlySet<string>): SourceCanvasDrag['origins'] {
  return new Map(flattenSourceNodes(sources).filter((source) => affectedIds.has(source.id))
    .map(({ id, transform, crop }) => [id, { transform, crop }]));
}

/** Puts dragged sources back where they were, leaving any other change made to them since. */
export function restoreSourceOrigins(sources: readonly StreamSource[], origins: SourceCanvasDrag['origins']): StreamSource[] {
  return sources.map((source) => {
    const origin = origins.get(source.id);
    if (!origin) return source;
    return {
      ...source,
      transform: origin.transform,
      ...(source.crop === origin.crop ? {} : { crop: origin.crop }),
      ...(source.kind === 'group' ? { children: restoreSourceOrigins(source.children ?? [], origins) } : {}),
    };
  });
}

export function sourceIdsAffectedBySelection(sources: readonly StreamSource[], selectedIds: readonly string[]): Set<string> {
  const rootIds = new Set(selectedSourceRoots(sources, selectedIds).map((source) => source.id));
  const affected = new Set<string>();
  const visit = (nodes: readonly StreamSource[], selectedAncestor: boolean): boolean => {
    let containsSelection = false;
    for (const source of nodes) {
      const selected = rootIds.has(source.id);
      const childContainsSelection = source.kind === 'group'
        ? visit(source.children ?? [], selectedAncestor || selected)
        : false;
      const isAffected = selectedAncestor || selected || childContainsSelection;
      if (isAffected) affected.add(source.id);
      containsSelection ||= selected || childContainsSelection;
    }
    return containsSelection;
  };
  visit(sources, false);
  return affected;
}

export function selectedMovableTransforms(
  sources: readonly StreamSource[],
  selectedIds: readonly string[],
  movableIds: readonly string[],
): StreamSource['transform'][] {
  const roots = selectedSourceRoots(sources, selectedIds);
  const movable = new Set(movableIds);
  const transforms: StreamSource['transform'][] = [];
  const visit = (source: StreamSource) => {
    if (source.kind === 'group') {
      for (const child of source.children ?? []) visit(child);
    } else if (movable.has(source.id)) transforms.push(source.transform);
  };
  roots.forEach(visit);
  return transforms;
}

export function snapTargetsForScene(scene: StreamScene, excludedIds: ReadonlySet<string>, canvas: { width: number; height: number }): SourceSnapTargets {
  const byId = new Map(flattenSourceNodes(scene.sources).map((source) => [source.id, source] as const));
  const x = [0, canvas.width / 2, canvas.width];
  const y = [0, canvas.height / 2, canvas.height];
  for (const sourceId of sourceCanvasSelectionOrder(scene.sources)) {
    if (excludedIds.has(sourceId)) continue;
    const source = byId.get(sourceId);
    if (!source) continue;
    const bounds = sourceBounds(source.transform);
    x.push(bounds.left, (bounds.left + bounds.right) / 2, bounds.right);
    y.push(bounds.top, (bounds.top + bounds.bottom) / 2, bounds.bottom);
  }
  return {
    x: [...new Set(x)].sort((left, right) => left - right),
    y: [...new Set(y)].sort((top, bottom) => top - bottom),
  };
}

/** The element holding a source's whole picture. */
export function pictureForSource(
  source: StreamSource,
  videoElements: ReadonlyMap<string, HTMLVideoElement>,
  imageElements: ReadonlyMap<string, HTMLImageElement>,
): HTMLImageElement | HTMLVideoElement | undefined {
  if (source.kind === 'image' || isPageSource(source)) return imageElements.get(source.id);
  if (source.kind === 'slideshow' || source.kind === 'presentation') {
    return imageElements.get(slideshowImageElementKey(source.id, sourceSlideImages(source), currentSourceSlideIndex(source)));
  }
  if (source.kind === 'display' || source.kind === 'window' || source.kind === 'camera' || source.kind === 'ndi' || source.kind === 'host-feed'
    || (source.kind === 'media' && source.mediaKind === 'video')) return videoElements.get(source.id);
  return undefined;
}

export function cropDimensionsForSource(
  source: StreamSource,
  videoElements: ReadonlyMap<string, HTMLVideoElement>,
  imageElements: ReadonlyMap<string, HTMLImageElement>,
): { width: number; height: number } | null {
  const picture = pictureForSource(source, videoElements, imageElements);
  if (!picture) return null;
  const { width, height } = 'videoWidth' in picture
    ? { width: picture.videoWidth, height: picture.videoHeight } : { width: picture.naturalWidth, height: picture.naturalHeight };
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : null;
}

export function sameSnapGuides(left: readonly SourceSnapGuide[], right: readonly SourceSnapGuide[]): boolean {
  return left.length === right.length && left.every((guide, index) => guide.axis === right[index]?.axis
    && guide.position === right[index]?.position);
}
