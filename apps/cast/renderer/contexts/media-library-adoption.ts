import {
  asTypedSlideElement,
  type MediaAsset,
  type SlideBackground,
  type SlideElement,
} from '@lumacast/composition';
import type { SnapshotPatch } from '@lumacast/protocol';

/** Keep unchanged tables (including shared history arrays) by reference. */
function mapChanged<T>(rows: T[], update: (row: T) => T): T[] {
  let changed: T[] | undefined;
  for (const [index, row] of rows.entries()) {
    const next = update(row);
    if (next !== row) (changed ??= rows.slice())[index] = next;
  }
  return changed ?? rows;
}

/**
 * A background copy only moves a media source. Migrate that source in the
 * rows we still have, including older versions stored in undo and redo.
 * Replaying complete rows from the copy would overwrite subsequent edits.
 */
export function rebaseMediaRows<T extends SnapshotPatch['upserts']>(
  rows: T,
  previousSrc: string,
  adopted: MediaAsset,
  liveChanges?: SnapshotPatch['upserts'],
): T {
  // History can contain a reference that has since been deleted or replaced.
  // For the live state, only visit rows touched by the repository transaction.
  function updateRows<R extends { id: string }>(current: R[], touched: R[] | undefined, update: (row: R) => R): R[] {
    if (!liveChanges) return mapChanged(current, update);
    if (!touched?.length) return current;
    const ids = new Set(touched.map((row) => row.id));
    return mapChanged(current, (row) => ids.has(row.id) ? update(row) : row);
  }

  function stamp<R extends { updatedAt: string }>(row: R): R {
    return liveChanges && row.updatedAt < adopted.updatedAt ? { ...row, updatedAt: adopted.updatedAt } : row;
  }

  const canRepairLinks = liveChanges && rows.mediaAssets?.some((asset) => (
    asset.id === adopted.id && (asset.src === previousSrc || asset.src === adopted.src)
  ));

  function matches(media: { src: string; mediaAssetId?: string | null }, updatedAt: string): boolean {
    if (media.mediaAssetId == null) return media.src === previousSrc;
    // SQLite also repairs stale links to this asset. Keep a newer edit or
    // an older history version that explicitly selected a different source.
    return media.mediaAssetId === adopted.id && media.src !== adopted.src
      && (media.src === previousSrc || (canRepairLinks === true && updatedAt <= adopted.updatedAt));
  }

  function updateElement(element: SlideElement): SlideElement {
    const typed = asTypedSlideElement(element);
    if (typed.type === 'group') {
      const children = mapChanged(typed.payload.children, updateElement);
      if (children !== typed.payload.children) return { ...element, payload: { ...typed.payload, children } };
    } else if ((typed.type === 'image' || typed.type === 'video') && matches(typed.payload, element.updatedAt)) {
      return { ...element, payload: { ...typed.payload, src: adopted.src } };
    }
    return element;
  }

  function updateStoredElement(element: SlideElement): SlideElement {
    const updated = updateElement(element);
    return updated === element ? element : stamp(updated);
  }

  function updateOwner<R extends { background?: SlideBackground | null; elements?: SlideElement[]; updatedAt: string }>(row: R): R {
    const { background, elements } = row;
    const replaceBackground = (background?.type === 'image' || background?.type === 'video') && matches(background, row.updatedAt);
    const updated = elements && mapChanged(elements, updateStoredElement);
    if (!replaceBackground && updated === elements) return row;
    return stamp({
      ...row,
      ...(replaceBackground ? { background: { ...background, src: adopted.src } } : {}),
      ...(updated !== elements ? { elements: updated } : {}),
    });
  }

  const next = { ...rows };
  if (rows.mediaAssets) {
    next.mediaAssets = mapChanged(rows.mediaAssets, (row) => {
      if (row.id !== adopted.id || row.src !== previousSrc) return row;
      const asset = stamp({ ...row, src: adopted.src });
      delete asset.thumbnailSrc;
      return asset;
    });
  }
  if (rows.slides) next.slides = updateRows(rows.slides, liveChanges?.slides, updateOwner);
  if (rows.slideElements) next.slideElements = updateRows(rows.slideElements, liveChanges?.slideElements, updateStoredElement);
  if (rows.presentationThemes) next.presentationThemes = updateRows(rows.presentationThemes, liveChanges?.presentationThemes, updateOwner);
  if (rows.lyricThemes) next.lyricThemes = updateRows(rows.lyricThemes, liveChanges?.lyricThemes, updateOwner);
  if (rows.overlayThemes) next.overlayThemes = updateRows(rows.overlayThemes, liveChanges?.overlayThemes, updateOwner);
  if (rows.overlays) next.overlays = updateRows(rows.overlays, liveChanges?.overlays, updateOwner);
  if (rows.stages) next.stages = updateRows(rows.stages, liveChanges?.stages, updateOwner);
  return next;
}
