import type { Id } from '@lumacast/kernel';
import { asTypedSlideElement, parsePlaylistItemReference } from '@lumacast/composition';
import type { SlideElement, PlaylistItemReference } from '@lumacast/composition';
import type { BundleItem, BundleManifest, BundleMediaReference, BundleOverlay, BundlePlaylist, BundlePlaylistItemEntry, BundleSlide, BundleStage, BundleTheme } from './deck-bundle-manifest';
import { decodeBundleManifest } from './codecs';
import type { CodecContext } from './codecs';


interface MediaReferenceAccumulator {
  elementTypes: Set<'image' | 'video'>;
  occurrenceCount: number;
}

export function cloneBundleManifest(manifest: BundleManifest): BundleManifest {
  return JSON.parse(JSON.stringify(manifest)) as BundleManifest;
}

interface BundleMediaUse {
  source: string;
  elementType: 'image' | 'video';
}

interface BundleMediaOwner {
  itemTitle?: string;
  themeName?: string;
  overlayName?: string;
  stageName?: string;
}

export function readElementMediaReference(element: SlideElement): BundleMediaUse | null {
  const typed = asTypedSlideElement(element);
  if (typed.type !== 'image' && typed.type !== 'video') return null;
  const source = typed.payload.src;
  return typeof source === 'string' && source ? { source, elementType: typed.type } : null;
}

/**
 * Visits each stored reference, including nested children. Returning nothing
 * keeps it unchanged. On an import working copy a visitor may return a new
 * source or null to remove that use.
 */
export function visitBundleMedia(
  manifest: Pick<BundleManifest, 'items' | 'themes' | 'overlays' | 'stages'>,
  visit: (reference: BundleMediaUse, owner: BundleMediaOwner) => string | null | void,
): void {
  function walkElements(elements: SlideElement[], owner: BundleMediaOwner) {
    // Walk backwards so removals leave unvisited siblings in place.
    for (let i = elements.length - 1; i >= 0; i--) {
      const element = asTypedSlideElement(elements[i]);
      if (element.type === 'group') {
        const children = element.payload.children;
        if (children.length === 0) continue;
        walkElements(children, owner);
        if (children.length === 0) elements.splice(i, 1);
        continue;
      }
      const reference = readElementMediaReference(element);
      if (!reference) continue;
      const nextSource = visit(reference, owner);
      if (nextSource === null) elements.splice(i, 1);
      else if (nextSource !== undefined) {
        element.payload = {
          ...element.payload,
          src: nextSource,
          ...('mediaAssetId' in element.payload && nextSource !== reference.source ? { mediaAssetId: null } : {}),
        };
      }
    }
  }

  function walkSlide(slide: Pick<BundleSlide, 'background' | 'elements'>, owner: BundleMediaOwner) {
    const background = slide.background;
    if ((background?.type === 'image' || background?.type === 'video') && background.src) {
      const nextSource = visit({ source: background.src, elementType: background.type }, owner);
      if (nextSource === null) slide.background = null;
      else if (nextSource !== undefined) slide.background = { ...background, src: nextSource, mediaAssetId: null };
    }
    walkElements(slide.elements, owner);
  }

  for (const item of manifest.items) {
    for (const slide of item.slides) walkSlide(slide, { itemTitle: item.title });
  }
  for (const theme of manifest.themes) walkSlide(theme, { themeName: theme.name });
  for (const overlay of manifest.overlays ?? []) walkSlide(overlay, { overlayName: overlay.name });
  for (const stage of manifest.stages ?? []) walkSlide(stage, { stageName: stage.name });
}

export function collectBundleMediaReferences(
  items: BundleItem[],
  themes: BundleTheme[],
  overlays: BundleOverlay[] = [],
  stages: BundleStage[] = [],
): BundleMediaReference[] {
  const references = new Map<string, MediaReferenceAccumulator>();

  visitBundleMedia({ items, themes, overlays, stages }, ({ source, elementType }) => {
    const current = references.get(source) ?? {
      elementTypes: new Set<'image' | 'video'>(),
      occurrenceCount: 0,
    };
    current.elementTypes.add(elementType);
    current.occurrenceCount += 1;
    references.set(source, current);
  });

  return Array.from(references.entries())
    .map(([source, reference]) => ({
      source,
      elementTypes: Array.from(reference.elementTypes).sort(),
      occurrenceCount: reference.occurrenceCount,
    }))
    .sort((left, right) => left.source.localeCompare(right.source));
}

export function normalizeBundleManifest(manifest: BundleManifest): BundleManifest {
  return {
    ...manifest,
    mediaReferences: collectBundleMediaReferences(
      manifest.items,
      manifest.themes,
      manifest.overlays ?? [],
      manifest.stages ?? [],
    ),
  };
}

/**
 * The single named validation entry point for the deck-bundle wire contract.
 * Delegates to the structural codec in app/contracts (the authoritative
 * boundary), then applies the domain referential rules this module owns:
 * playlist item-entry rows must reference exactly one owner. Pure: never
 * mutates. Separator rows own no item and are skipped (decision D5) —
 * `getBundlePlaylistEntryReference` must never be called on one.
 */
export function validateBundleManifest(input: unknown, context?: CodecContext): BundleManifest {
  const ctx: CodecContext = context ?? { boundary: 'bundle-import', operation: 'validateBundleManifest', path: 'manifest' };
  const manifest = decodeBundleManifest(input, ctx);
  for (const playlist of manifest.playlists ?? []) {
    for (const row of playlist.rows) {
      if (row.kind !== 'item') continue;
      // Rejects zero or multiple populated owner columns.
      getBundlePlaylistEntryReference(row);
    }
  }
  return manifest;
}

/**
 * Parses a bundle playlist item-entry row's legacy owner columns into the
 * canonical reference, rejecting entries with zero or multiple populated
 * owners. This is the single interpretation point for
 * `BundlePlaylistItemEntry` — callers must not re-derive the referenced
 * item id with an inline `??` chain. Never call this on a
 * separator row — discriminate on `kind` first.
 */
export function getBundlePlaylistEntryReference(entry: BundlePlaylistItemEntry): PlaylistItemReference {
  return parsePlaylistItemReference(
    { presentationId: entry.presentationId, lyricId: entry.lyricId },
    `playlist entry ${entry.id}`,
  );
}

/** Collects every distinct item id referenced by any item-entry row across the given playlists. */
export function collectBundlePlaylistItemIds(playlists: BundlePlaylist[]): Set<Id> {
  const ids = new Set<Id>();
  for (const playlist of playlists) {
    for (const row of playlist.rows) {
      if (row.kind !== 'item') continue;
      ids.add(getBundlePlaylistEntryReference(row).itemId);
    }
  }
  return ids;
}

/**
 * Filters each playlist's rows down to item entries referencing an included
 * item id, preserving row identity and order. Separator rows are structural,
 * not item-referencing, so they are never subject to this filter — they are
 * always kept.
 */
export function filterBundlePlaylistsToIncludedItems(
  playlists: BundlePlaylist[],
  includedItemIds: ReadonlySet<Id>,
): BundlePlaylist[] {
  return playlists.map((playlist) => ({
    ...playlist,
    rows: playlist.rows.filter((row) =>
      row.kind === 'separator' || includedItemIds.has(getBundlePlaylistEntryReference(row).itemId),
    ),
  }));
}

export { PROJECT_BACKUP_COLUMN_SPECS, PROJECT_BACKUP_FORMAT, PROJECT_BACKUP_VERSION, PROJECT_BACKUP_PREVIOUS_VERSION, PROJECT_BACKUP_LEGACY_VERSION, PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION, PROJECT_BACKUP_PREVIOUS_SCHEMA_VERSION, PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION, PROJECT_BACKUP_LEGACY_SCHEMA_VERSION, ProjectBackupValidationError } from './project-backup-specs';
export type { ProjectBackupTableKey } from './project-backup-specs';
export { validateProjectBackup, validateProjectBackupAsync } from './project-backup-validation';
export type { ProjectBackupValidationProgress, ValidateProjectBackupAsyncOptions } from './project-backup-validation';
export { isLegacyProjectBackup, validateLegacyProjectBackup } from './project-backup-legacy';
