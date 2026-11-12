import type { Id } from '@lumacast/kernel';
import type { Overlay, SceneSourcePolicy, SceneSurface, SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';

export const EMPTY_SLIDE_ELEMENTS: SlideElement[] = [];

export function thumbnailSourcePolicy(surface: SceneSurface, isCurrentSlide: boolean): SceneSourcePolicy {
  if (surface === 'deck-editor') return 'draft';
  if (surface === 'show' || surface === 'list') return 'persisted';
  if (isCurrentSlide) return 'draft';
  return 'persisted';
}

export function selectThumbnailElements(policy: SceneSourcePolicy, effectiveElements: SlideElement[], persistedElements: SlideElement[]): SlideElement[] {
  if (policy === 'draft') return effectiveElements;
  return persistedElements;
}

export function applyElementUpdates(elements: SlideElement[], updates: ElementUpdateInput[]): SlideElement[] {
  if (updates.length === 0) return elements;
  const updatesById = new Map(updates.map((update) => [update.id, update]));
  return elements.map((element) => {
    const update = updatesById.get(element.id);
    if (!update) return element;
    return {
      ...element,
      x: update.x ?? element.x, y: update.y ?? element.y,
      width: update.width ?? element.width, height: update.height ?? element.height,
      rotation: update.rotation ?? element.rotation, opacity: update.opacity ?? element.opacity,
      zIndex: update.zIndex ?? element.zIndex, layer: update.layer ?? element.layer,
      payload: update.payload ?? element.payload,
    };
  });
}

export function isOverlaySelectionValid(overlay: Overlay, selectedElementId: Id | null): boolean {
  if (!selectedElementId) return false;
  if (overlay.elements.length === 0) return overlay.id === selectedElementId;
  return overlay.elements.some((el) => el.id === selectedElementId);
}

export function getProtectedLyricTextSelectionIds(effectiveElements: SlideElement[], selectedElementIds: Id[], isLyricsPresentation: boolean): Id[] {
  if (!isLyricsPresentation) return [];
  return effectiveElements.filter((el) => selectedElementIds.includes(el.id)).filter((el) => el.type === 'text').map((el) => el.id);
}

export function getUnlockedSelectedElementIds(effectiveElements: SlideElement[], selectedElementIds: Id[]): Id[] {
  return effectiveElements.filter((el) => selectedElementIds.includes(el.id)).filter((el) => !el.payload.locked).map((el) => el.id);
}

export function removeDraftPatchesForElements(draftElements: Record<Id, Partial<SlideElement>>, elements: SlideElement[]): Record<Id, Partial<SlideElement>> {
  const nextDrafts = { ...draftElements };
  let changed = false;
  for (const element of elements) {
    if (!(element.id in nextDrafts)) continue;
    delete nextDrafts[element.id];
    changed = true;
  }
  return changed ? nextDrafts : draftElements;
}
