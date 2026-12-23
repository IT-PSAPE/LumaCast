import type { ResolvedSelection } from '@lumacast/selection';
import { sourceBounds, type SourceBounds, type SourcePoint, type SourceSnapGuide, type SourceSnapTargets, type SourceSnapTolerance } from '../../source/source-transform';
import { currentSourceSlideIndex, slideshowImageElementKey, sourceSlideImages } from '../../source/slideshow';
import { flattenSourceNodes, type SourceCrop, type SourceTransform, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { selectedSourceRoots, sourceCanvasSelectionOrder } from '../../source/source-selection';

export const SNAP_TOLERANCE_CSS_PX = 6;

/** How far a press with a selection key travels before it is a drag instead of a click. */
export const DRAG_THRESHOLD_CSS_PX = 3;

type ModifierKeys = { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };

export interface SourceCanvasDrag {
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
  /** The press in window pixels while it can still be a click with a selection key; null once it is a drag. */
  clickOrigin: SourcePoint | null;
  /** The selection that click makes. */
  clickSelection: ResolvedSelection | null;
  /** Keys held now. They can change at any time during the drag. */
  keys: ModifierKeys;
  origin: SourceTransform;
  originCrop: SourceCrop;
  originBounds: SourceBounds | null;
  /** Everything the drag can change, as it was at the press. Each step starts from here. */
  origins: ReadonlyMap<string, Pick<StreamSource, 'transform' | 'crop'>>;
  snapExcludedSourceIds: string[];
  resizeHandle: string | null;
  /** Null when the source's picture cannot be cropped. */
  cropSize: { width: number; height: number } | null;
  /** Identifies the step in the project now; null while that is still the origin. */
  applied: string | null;
  /** Where a dragged copy would land, relative to its original. */
  copyOffset: SourcePoint | null;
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

export function cropDimensionsForSource(
  source: StreamSource,
  videoElements: Map<string, HTMLVideoElement>,
  imageElements: Map<string, HTMLImageElement>,
): { width: number; height: number } | null {
  let width = 0;
  let height = 0;
  if (source.kind === 'image' || source.kind === 'browser') {
    const image = imageElements.get(source.id);
    width = image?.naturalWidth ?? 0;
    height = image?.naturalHeight ?? 0;
  } else if (source.kind === 'slideshow' || source.kind === 'presentation') {
    const slides = sourceSlideImages(source);
    const index = currentSourceSlideIndex(source);
    const image = imageElements.get(slideshowImageElementKey(source.id, slides, index));
    width = image?.naturalWidth ?? 0;
    height = image?.naturalHeight ?? 0;
  } else if (source.kind === 'display' || source.kind === 'window' || source.kind === 'camera' || source.kind === 'ndi' || source.kind === 'host-feed'
    || (source.kind === 'media' && source.mediaKind === 'video')) {
    const video = videoElements.get(source.id);
    width = video?.videoWidth ?? 0;
    height = video?.videoHeight ?? 0;
  }
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : null;
}

export function sameSnapGuides(left: readonly SourceSnapGuide[], right: readonly SourceSnapGuide[]): boolean {
  return left.length === right.length && left.every((guide, index) => guide.axis === right[index]?.axis
    && guide.position === right[index]?.position);
}
