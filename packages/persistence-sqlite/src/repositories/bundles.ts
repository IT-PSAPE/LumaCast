import path from 'node:path';
import { cloneBundleManifest, collectBundleMediaReferences, collectBundlePlaylistItemIds, filterBundlePlaylistsToIncludedItems, getBundlePlaylistEntryReference, visitBundleMedia, validateBundleManifest, decodeSlideBackgroundJson } from '@lumacast/protocol';
import type { AppSnapshot, BrokenBundleReference, BundleBrokenReferenceDecision, BundleExportOptions, BundleInspection, BundleInspectionOverlay, BundleInspectionPlaylist, BundleInspectionStage, BundleInspectionTheme, BundleItem, BundleManifest, BundleOverlay, BundlePlaylist, BundlePlaylistRow, BundleSlide, BundleStage, BundleTheme } from '@lumacast/protocol';
import { asTypedSlideElement, makePlaylistItemReference, resolveLinkedSlideElements, toPlaylistItemOwnerColumns, stampExplicitOverrides } from '@lumacast/composition';
import type { ItemType, ThemeOwnerType, Lyric, SlideBackground, SlideBackgroundSource, SlideElement, SlideElementPayload, MediaAsset, MediaAssetType, Overlay, PresentationTheme, Stage } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { SqliteDatabase } from '../sqlite';
import { isBrokenMediaSource, toCastMediaSource } from '../media-source-utils';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, THEME_TABLE_BY_TYPE, ITEM_TABLE_BY_TYPE, ITEM_OWNER_COLUMN_BY_TYPE, themeContainerKind, persistedContext, INSERT_SLIDE_ELEMENT_SQL, slideElementParams, normalizeOverlayAnimation } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertPresentationThemes: `INSERT INTO presentation_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertLyricThemes: `INSERT INTO lyric_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertOverlayThemes: `INSERT INTO overlay_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertLyrics: `INSERT INTO lyrics (id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertImageAssets: `INSERT INTO image_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertVideoAssets: `INSERT INTO video_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertAudioAssets: `INSERT INTO audio_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertOverlays: `INSERT INTO overlays (id, name, enabled, animation_json, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertStages: `INSERT INTO stages (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertPlaylists: `INSERT INTO playlists (id, name, icon, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertPlaylistEntries: `INSERT INTO playlist_entries (id, playlist_id, kind, presentation_id, lyric_id, label, color_key, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectStages: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM stages`,
  selectPlaylists: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM playlists`,
  selectPresentations: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM presentations`,
  selectLyrics: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM lyrics`,
  selectPlaylistsById: `SELECT id, name, icon, order_index FROM playlists WHERE id = ?`,
} as const;

interface BrokenReferenceAccumulator {
  elementTypes: Set<'image' | 'video'>;
  occurrenceCount: number;
  itemTitles: Set<string>;
  themeNames: Set<string>;
  overlayNames: Set<string>;
  stageNames: Set<string>;
}

function toBundleTheme(theme: PresentationTheme, themeType: ThemeOwnerType): BundleTheme {
  return {
    id: theme.id,
    name: theme.name,
    themeType,
    width: theme.width,
    height: theme.height,
    order: theme.order,
    ...(theme.background ? { background: theme.background } : {}),
    elements: theme.elements,
  };
}

function toBundleOverlay(overlay: Overlay): BundleOverlay {
  // Bundle format keeps a flat summary so older importers still work; derive
  // it from the highest-z_index element each time we export.
  const summary = summarizeOverlayElements(overlay.elements);
  return {
    id: overlay.id,
    name: overlay.name,
    type: summary.type,
    x: summary.x,
    y: summary.y,
    width: summary.width,
    height: summary.height,
    opacity: summary.opacity,
    zIndex: summary.zIndex,
    enabled: overlay.enabled,
    ...(overlay.background ? { background: overlay.background } : {}),
    elements: overlay.elements,
    animation: overlay.animation,
  };
}

function toBundleStage(stage: Stage): BundleStage {
  return {
    id: stage.id,
    name: stage.name,
    width: stage.width,
    height: stage.height,
    order: stage.order,
    ...(stage.background ? { background: stage.background } : {}),
    elements: stage.elements,
  };
}

function emptyOverlayPayload(): SlideElementPayload {
  return {
    text: '',
    fontFamily: 'Avenir Next',
    fontSize: 48,
    color: '#FFFFFF',
    alignment: 'left',
    weight: '700',
  };
}

// Used only when serializing to BundleOverlay (legacy export shape that
// kept a flat summary alongside the full elements list).
interface OverlaySummary {
  type: 'text' | 'image' | 'video' | 'shape';
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  zIndex: number;
  payload: SlideElementPayload;
}

function summarizeOverlayElements(elements: SlideElement[]): OverlaySummary {
  const primary = elements
    .slice()
    .sort((a, b) => a.zIndex - b.zIndex)
    .at(-1);

  if (!primary) {
    return {
      type: 'text',
      x: 0,
      y: 0,
      width: DEFAULT_W,
      height: DEFAULT_H,
      opacity: 1,
      zIndex: 0,
      payload: emptyOverlayPayload(),
    };
  }

  return {
    type: primary.type === 'shape' ? 'shape' : primary.type === 'text' ? 'text' : primary.type === 'video' ? 'video' : 'image',
    x: primary.x,
    y: primary.y,
    width: primary.width,
    height: primary.height,
    opacity: primary.opacity,
    zIndex: primary.zIndex,
    payload: primary.payload,
  };
}

// Theme edits can leave deleted or type-changed rows in storage. Resolve on
// both sides of the archive boundary, before scanning media or remapping ids,
// so hidden rows in earlier exports cannot become local content on import.
function resolveBundleSlides(item: BundleItem, theme: BundleTheme, exportedAt: string, mode: 'export' | 'import'): void {
  const source = { elements: theme.elements, updatedAt: exportedAt };
  for (const slide of item.slides) {
    // Preserve deliberate local differences from pre-override bundles.
    const elements = mode === 'import'
      ? slide.elements.map((element) => element.themeOverrideKeys === undefined
        ? stampExplicitOverrides(source, [element])[0]
        : element)
      : slide.elements;
    slide.elements = resolveLinkedSlideElements(source, slide.id, elements);
    if (slide.backgroundSource !== 'theme') continue;
    if (mode === 'import' && theme.background === undefined && slide.background) {
      // Older exports omitted the theme background. Keep the surviving copy.
      slide.backgroundSource = 'local';
    } else {
      slide.background = theme.background ?? null;
    }
  }
}

interface ImportedMediaAssets {
  bySource: Map<string, Id>;
  byId: Map<Id, Pick<MediaAsset, 'type' | 'src'>>;
}

// A bundle carries sources and optional links, but no library rows. Preserve a
// link when it still names the same local asset, otherwise resolve by source.
function importMediaLink<T extends { src: string }>(
  media: T & { mediaAssetId?: Id | null }, type: 'image' | 'video', assets: ImportedMediaAssets,
) {
  const linked = media.mediaAssetId ? assets.byId.get(media.mediaAssetId) : undefined;
  const mediaAssetId = linked?.type === type && linked.src === media.src
    ? media.mediaAssetId
    : assets.bySource.get(`${type}:${media.src}`) ?? null;
  return { ...media, mediaAssetId };
}

// Children are stored inline, but have their own ids and theme links just
// like top-level rows. Keep the mapping scoped to the item's imported theme.
function importElement(
  element: SlideElement,
  slideId: Id,
  id: Id,
  now: string,
  assets: ImportedMediaAssets,
  themeIds?: { record: Map<Id, Id> } | { resolve: ReadonlyMap<Id, Id> },
): SlideElement {
  if (themeIds && 'record' in themeIds) themeIds.record.set(element.id, id);
  const sourceThemeElementId = themeIds && 'resolve' in themeIds && element.sourceThemeElementId
    ? themeIds.resolve.get(element.sourceThemeElementId) ?? null
    : null;
  const typed = asTypedSlideElement(element);
  let payload = typed.payload;
  if (typed.type === 'group') {
    payload = {
      ...typed.payload,
      children: typed.payload.children.map((child, index) =>
        importElement(child, slideId, `${id}:child:${index}`, now, assets, themeIds)),
    };
  } else if ((typed.type === 'image' || typed.type === 'video') && 'mediaAssetId' in typed.payload) {
    payload = importMediaLink(typed.payload, typed.type, assets);
  }
  return {
    ...element, id, slideId, payload, sourceThemeElementId,
    themeOverrideKeys: sourceThemeElementId ? element.themeOverrideKeys : null,
    createdAt: now,
    updatedAt: now,
  };
}

export interface BundlesApi {
  exportBundle(itemIds: Id[], options?: BundleExportOptions): BundleManifest;
  inspectImportBundle(manifest: BundleManifest): BundleInspection;
  finalizeImportBundle(manifest: BundleManifest, decisions: BundleBrokenReferenceDecision[]): AppSnapshot;
}

export interface BundlesInternals {
  getBundleItemById(itemId: Id): BundleItem | null;
  getBundlePlaylistById(playlistId: Id): BundlePlaylist | null;
  getBundleThemeById(themeId: Id, themeType: ThemeOwnerType): BundleTheme | null;
  prepareImportBundle(manifest: BundleManifest, operation: string): BundleManifest;
  collectBrokenBundleReferences(manifest: BundleManifest): BrokenBundleReference[];
  inferImportedMediaAssetType(
      elementTypes: Array<'image' | 'video'>,
      src: string,
    ): MediaAsset['type'];
}

export const bundlesApi = defineMethods<BundlesApi>({
  exportBundle(itemIds: Id[], options: BundleExportOptions = {}): BundleManifest {
    const playlistIds = Array.from(new Set(options.playlistIds ?? []));
    const playlists = playlistIds
      .map((playlistId) => this.getBundlePlaylistById(playlistId))
      .filter((playlist): playlist is BundlePlaylist => playlist !== null)
      .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));

    const playlistItemIds = collectBundlePlaylistItemIds(playlists);

    const uniqueIds = Array.from(new Set([...itemIds, ...playlistItemIds]));
    const items = uniqueIds
      .map((itemId) => this.getBundleItemById(itemId))
      .filter((item): item is BundleItem => item !== null)
      .sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));

    const includedItemIds = new Set(items.map((item) => item.id));
    const filteredPlaylists: BundlePlaylist[] = filterBundlePlaylistsToIncludedItems(playlists, includedItemIds);

    let themes: BundleTheme[];
    if (options.includeAllThemes) {
      themes = [
        ...this.getThemeRows('presentation_themes').map((theme) => toBundleTheme(theme, 'presentation')),
        ...this.getThemeRows('lyric_themes').map((theme) => toBundleTheme(theme, 'lyric')),
        ...this.getThemeRows('overlay_themes').map((theme) => toBundleTheme(theme, 'overlay')),
      ];
    } else {
      const themeRefs = new Map<Id, ThemeOwnerType>();
      for (const item of items) {
        if (item.themeId) themeRefs.set(item.themeId, item.type);
      }
      themes = Array.from(themeRefs.entries())
        .map(([themeId, themeType]) => this.getBundleThemeById(themeId, themeType))
        .filter((theme): theme is BundleTheme => theme !== null)
        .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
    }

    const exportedAt = nowIso();
    const themesById = new Map(themes.map((theme) => [theme.id, theme]));
    for (const item of items) {
      const theme = item.themeId ? themesById.get(item.themeId) : undefined;
      if (theme) resolveBundleSlides(item, theme, exportedAt, 'export');
    }

    const overlays = options.includeOverlays
      ? this.getOverlays().map(toBundleOverlay)
      : [];

    const stages = options.includeStages
      ? this.getStages().map(toBundleStage)
      : [];

    return {
      format: 'cast-deck-bundle',
      version: 3,
      exportedAt,
      items,
      themes,
      overlays,
      stages,
      playlists: filteredPlaylists,
      mediaReferences: collectBundleMediaReferences(items, themes, overlays, stages),
    };
  },

  inspectImportBundle(manifest: BundleManifest): BundleInspection {
    const normalizedManifest = this.prepareImportBundle(manifest, 'inspectImportBundle');
    const overlays = normalizedManifest.overlays ?? [];
    const stages = normalizedManifest.stages ?? [];
    const playlists = normalizedManifest.playlists ?? [];
    const mediaReferences = collectBundleMediaReferences(
      normalizedManifest.items,
      normalizedManifest.themes,
      overlays,
      stages,
    );
    const brokenReferences = this.collectBrokenBundleReferences(normalizedManifest);

    return {
      exportedAt: normalizedManifest.exportedAt,
      itemCount: normalizedManifest.items.length,
      themeCount: normalizedManifest.themes.length,
      mediaReferenceCount: mediaReferences.length,
      overlayCount: overlays.length,
      stageCount: stages.length,
      playlistCount: playlists.length,
      items: normalizedManifest.items
        .map((item) => ({
          id: item.id,
          title: item.title,
          type: item.type,
          slideCount: item.slides.length,
          themeId: item.themeId,
        }))
        .sort((left, right) => left.title.localeCompare(right.title)),
      themes: normalizedManifest.themes
        .map((theme): BundleInspectionTheme => ({
          id: theme.id,
          name: theme.name,
          themeType: theme.themeType,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      overlays: overlays
        .map((overlay): BundleInspectionOverlay => ({ id: overlay.id, name: overlay.name, type: overlay.type }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      stages: stages
        .map((stage): BundleInspectionStage => ({ id: stage.id, name: stage.name }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      playlists: playlists
        .map((playlist): BundleInspectionPlaylist => ({
          id: playlist.id,
          name: playlist.name,
          separatorCount: playlist.rows.filter((row) => row.kind === 'separator').length,
          entryCount: playlist.rows.filter((row) => row.kind === 'item').length,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      mediaReferences,
      brokenReferences,
    };
  },

  finalizeImportBundle(manifest: BundleManifest, decisions: BundleBrokenReferenceDecision[]): AppSnapshot {
    const workingManifest = this.prepareImportBundle(manifest, 'finalizeImportBundle');
    const brokenReferences = this.collectBrokenBundleReferences(workingManifest);
    const decisionMap = new Map(decisions.map((decision) => [decision.source, decision]));

    const sourceChanges = new Map<string, string | null>();
    const replacements: Array<{ rawPath: string; src: string; type: MediaAssetType }> = [];
    for (const reference of brokenReferences) {
      const decision = decisionMap.get(reference.source);
      if (!decision) {
        throw new Error(`Missing import decision for broken source: ${reference.source}`);
      }
      if (decision.action === 'remove') {
        sourceChanges.set(reference.source, null);
      } else if (decision.action === 'replace') {
        if (!decision.replacementPath) throw new Error(`Replacement path is required for ${reference.source}`);
        const src = toCastMediaSource(decision.replacementPath);
        if (!src) throw new Error(`Invalid replacement path for ${reference.source}`);
        sourceChanges.set(reference.source, src);
        replacements.push({
          rawPath: decision.replacementPath,
          src,
          type: this.inferImportedMediaAssetType(reference.elementTypes, src),
        });
      }
    }
    if (sourceChanges.size > 0) visitBundleMedia(workingManifest, ({ source }) => sourceChanges.get(source));

    const now = nowIso();
    const nextMediaAssetOrder = this.getNextMediaAssetOrderIndex();

    const insertPresentationTheme = this.db.prepare(SQL.insertPresentationThemes);
    const insertLyricTheme = this.db.prepare(SQL.insertLyricThemes);
    const insertOverlayTheme = this.db.prepare(SQL.insertOverlayThemes);
    const insertThemeStmtByType: Record<ThemeOwnerType, ReturnType<SqliteDatabase['prepare']>> = {
      presentation: insertPresentationTheme,
      lyric: insertLyricTheme,
      overlay: insertOverlayTheme,
    };
    const insertPresentation = this.db.prepare(SQL.insertPresentations);
    const insertLyric = this.db.prepare(SQL.insertLyrics);
    const insertSlide = this.db.prepare(
      SQL.insertSlides
    );
    const insertElement = this.db.prepare(INSERT_SLIDE_ELEMENT_SQL);
    const insertImageAsset = this.db.prepare(
      SQL.insertImageAssets
    );
    const insertVideoAsset = this.db.prepare(
      SQL.insertVideoAssets
    );
    const insertAudioAsset = this.db.prepare(
      SQL.insertAudioAssets
    );
    const insertMediaAsset = (
      id: Id,
      name: string,
      type: MediaAssetType,
      src: string,
      order: number,
      createdAt: string,
      updatedAt: string,
      width: number | null = null,
      height: number | null = null,
      duration: number | null = null,
      codec: string | null = null,
    ): void => {
      const stmt = type === 'image' ? insertImageAsset : type === 'video' ? insertVideoAsset : insertAudioAsset;
      stmt.run(id, name, src, width, height, duration, codec, order, createdAt, updatedAt);
    };
    const insertOverlay = this.db.prepare(SQL.insertOverlays);
    const insertStage = this.db.prepare(SQL.insertStages);
    const insertPlaylist = this.db.prepare(SQL.insertPlaylists);
    const insertPlaylistEntry = this.db.prepare(
      SQL.insertPlaylistEntries
    );

    const nextStageOrder = (this.db.prepare(SQL.selectStages).get() as { next_order: number }).next_order;
    let nextOverlayOrder = this.getNextOrderIndex('overlays');
    const nextPlaylistOrderBase = (this.db.prepare(SQL.selectPlaylists).get() as { next_order: number }).next_order;
    const nextOrderByItemType: Record<ItemType, number> = {
      presentation: (this.db.prepare(SQL.selectPresentations).get() as { next_order: number }).next_order,
      lyric: (this.db.prepare(SQL.selectLyrics).get() as { next_order: number }).next_order,
    };
    const nextOrderByThemeType: Record<ThemeOwnerType, number> = {
      presentation: this.getNextOrderIndex('presentation_themes'),
      lyric: this.getNextOrderIndex('lyric_themes'),
      overlay: this.getNextOrderIndex('overlay_themes'),
    };

    const tx = this.db.transaction(() => {
      const themeIdMap = new Map<Id, Id>();
      const itemIdMap = new Map<Id, Id>();
      const themeElementIds = new Map<Id, Map<Id, Id>>();

      const localAssets = this.getMediaAssets();
      const assets: ImportedMediaAssets = {
        bySource: new Map(localAssets.map((asset) => [`${asset.type}:${asset.src}`, asset.id])),
        byId: new Map(localAssets.map((asset) => [asset.id, asset])),
      };
      let nextOrder = nextMediaAssetOrder;
      for (const { rawPath, src, type } of replacements) {
        const key = `${type}:${src}`;
        if (assets.bySource.has(key)) continue;
        const assetId = createId();
        insertMediaAsset(assetId, path.basename(rawPath), type, src, nextOrder++, now, now);
        assets.bySource.set(key, assetId);
        assets.byId.set(assetId, { type, src });
      }
      function importBackground(background?: SlideBackground | null): SlideBackground | null {
        if (background?.type !== 'image' && background?.type !== 'video') return background ?? null;
        return importMediaLink(background, background.type, assets);
      }

      workingManifest.themes
        .slice()
        .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))
        .forEach((theme) => {
          const newThemeId = createId();
          const newThemeSlideId = `${newThemeId}:slide`;
          themeIdMap.set(theme.id, newThemeId);
          const record = new Map<Id, Id>();
          themeElementIds.set(theme.id, record);
          const nextElements = theme.elements.map((element, index) =>
            importElement(element, newThemeSlideId, `${newThemeSlideId}:theme:${index}`, now, assets, { record }));
          const order = nextOrderByThemeType[theme.themeType]++;
          insertThemeStmtByType[theme.themeType].run(newThemeId, theme.name, theme.width, theme.height, order, now, now);
          this.upsertContainerSlide(newThemeSlideId, themeContainerKind(theme.themeType), newThemeId, theme.width, theme.height, importBackground(theme.background), now, now);
          this.replaceContainerElements(newThemeSlideId, nextElements, now);
        });

      workingManifest.items
        .slice()
        .sort((left, right) => left.order - right.order || left.title.localeCompare(right.title))
        .forEach((item) => {
          const newItemId = createId();
          itemIdMap.set(item.id, newItemId);
          const importedThemeId = item.themeId ? themeIdMap.get(item.themeId) ?? null : null;
          if (item.themeId && !importedThemeId) {
            throw new Error(`Missing imported theme for ${item.title}`);
          }
          const order = nextOrderByItemType[item.type]++;

          if (item.type === 'presentation') {
            insertPresentation.run(newItemId, item.title, importedThemeId, order, now, now);
          } else {
            insertLyric.run(newItemId, item.title, importedThemeId, item.blankSlideMode ?? 'none', order, now, now);
          }

          const resolve = item.themeId ? themeElementIds.get(item.themeId) : undefined;
          item.slides
            .slice()
            .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
            .forEach((slide, slideIndex) => {
              const newSlideId = createId();
              const backgroundJson = slide.background ? JSON.stringify(importBackground(slide.background)) : null;
              const backgroundSource = slide.backgroundSource ?? 'local';
              insertSlide.run(
                newSlideId,
                item.type === 'presentation' ? newItemId : null,
                item.type === 'lyric' ? newItemId : null,
                item.type,
                slide.width,
                slide.height,
                slide.notes,
                backgroundJson,
                backgroundSource,
                slideIndex,
                now,
                now,
              );

              slide.elements.forEach((element, elementIndex) => {
                const nextElement = importElement(
                  element, newSlideId, `${newSlideId}:element:${elementIndex}`, now, assets, resolve ? { resolve } : undefined,
                );
                insertElement.run(...slideElementParams(nextElement));
              });
            });
        });

      (workingManifest.overlays ?? []).forEach((overlay) => {
        const newOverlayId = createId();
        const newOverlaySlideId = `${newOverlayId}:slide`;
        insertOverlay.run(newOverlayId, overlay.name, overlay.enabled ? 1 : 0, JSON.stringify(normalizeOverlayAnimation(overlay.animation)), nextOverlayOrder++, now, now);
        this.upsertContainerSlide(newOverlaySlideId, 'overlay', newOverlayId, DEFAULT_W, DEFAULT_H, importBackground(overlay.background), now, now);
        const importedOverlayElements = overlay.elements.map((element, index) =>
          importElement(element, newOverlaySlideId, `${newOverlaySlideId}:element:${index}`, now, assets));
        this.replaceContainerElements(newOverlaySlideId, importedOverlayElements, now);
      });

      (workingManifest.stages ?? []).forEach((stage, stageIndex) => {
        const newStageId = createId();
        const newStageSlideId = `${newStageId}:slide`;
        insertStage.run(newStageId, stage.name, stage.width, stage.height, nextStageOrder + stageIndex, now, now);
        this.upsertContainerSlide(newStageSlideId, 'stage', newStageId, stage.width, stage.height, importBackground(stage.background), now, now);
        const importedStageElements = stage.elements.map((element, index) =>
          importElement(element, newStageSlideId, `${newStageSlideId}:element:${index}`, now, assets));
        this.replaceContainerElements(newStageSlideId, importedStageElements, now);
      });

      const importedPlaylists = workingManifest.playlists ?? [];
      importedPlaylists
        .slice()
        .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))
        .forEach((playlist, playlistIndex) => {
          const newPlaylistId = createId();
          insertPlaylist.run(newPlaylistId, playlist.name, playlist.icon ?? null, nextPlaylistOrderBase + playlistIndex, now, now);

          playlist.rows
            .slice()
            .sort((left, right) => left.order - right.order)
            .forEach((row, rowIndex) => {
              if (row.kind === 'separator') {
                insertPlaylistEntry.run(createId(), newPlaylistId, 'separator', null, null, row.label, row.colorKey, rowIndex, now, now);
                return;
              }
              const sourceReference = getBundlePlaylistEntryReference(row);
              const importedItemId = itemIdMap.get(sourceReference.itemId);
              if (!importedItemId) return;
              const owner = toPlaylistItemOwnerColumns(makePlaylistItemReference(sourceReference.type, importedItemId));
              insertPlaylistEntry.run(createId(), newPlaylistId, 'item', owner.presentationId, owner.lyricId, null, null, rowIndex, now, now);
            });
        });
    });

    tx();
    return this.getSnapshot();
  },
});

export const bundlesInternals = defineMethods<BundlesInternals>({
  getBundleItemById(itemId: Id): BundleItem | null {
    const owner = this.resolveItemOwnerRow(itemId);
    if (!owner) return null;

    const table = ITEM_TABLE_BY_TYPE[owner.type];
    const row = this.db.prepare(`SELECT id, title, theme_id, ${owner.type === 'lyric' ? 'blank_slide_mode' : "'none' AS blank_slide_mode"}, order_index FROM ${table} WHERE id = ?`).get(itemId) as
      | { id: string; title: string; theme_id: string | null; blank_slide_mode: Lyric['blankSlideMode']; order_index: number }
      | undefined;
    if (!row) return null;

    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[owner.type];
    const slides = this.db
      .prepare(
        `SELECT id, width, height, notes, background_json, background_source, order_index
         FROM slides
         WHERE ${ownerColumn} = ?
         ORDER BY order_index ASC, created_at ASC`
      )
      .all(itemId) as Array<{ id: string; width: number; height: number; notes: string; background_json: string | null; background_source: string | null; order_index: number }>;
    const slideIds = slides.map((slide) => slide.id);
    const elementsBySlideId = this.getSlideElementsBySlideIdsMap(slideIds, 'exportBundle');

    const bundleSlides = slides.map((slide): BundleSlide => ({
      id: slide.id,
      width: slide.width,
      height: slide.height,
      notes: slide.notes,
      order: slide.order_index,
      background: slide.background_json ? decodeSlideBackgroundJson(slide.background_json, persistedContext('exportBundle', `slides.${slide.id}.background_json`)) : null,
      backgroundSource: (slide.background_source ?? 'local') as SlideBackgroundSource,
      elements: elementsBySlideId.get(slide.id) ?? [],
    }));

    return {
      id: row.id,
      type: owner.type,
      title: row.title,
      themeId: row.theme_id,
      blankSlideMode: owner.type === 'lyric' ? row.blank_slide_mode : undefined,
      order: row.order_index,
      slides: bundleSlides,
    };
  },

  getBundlePlaylistById(playlistId: Id): BundlePlaylist | null {
    const row = this.db.prepare(SQL.selectPlaylistsById).get(playlistId) as
      | { id: string; name: string; icon: string | null; order_index: number }
      | undefined;
    if (!row) return null;

    const rows: BundlePlaylistRow[] = this.getPlaylistRows(playlistId).map((entry) => {
      if (entry.kind === 'separator') {
        return { id: entry.id, kind: 'separator', label: entry.label, colorKey: entry.colorKey, order: entry.order };
      }
      const owner = toPlaylistItemOwnerColumns(entry.reference);
      return { id: entry.id, kind: 'item', presentationId: owner.presentationId, lyricId: owner.lyricId, order: entry.order };
    });

    return { id: row.id, name: row.name, ...(row.icon !== null ? { icon: row.icon } : {}), order: row.order_index, rows };
  },

  getBundleThemeById(themeId: Id, themeType: ThemeOwnerType): BundleTheme | null {
    const theme = this.getThemeRowById(THEME_TABLE_BY_TYPE[themeType], themeId);
    if (!theme) return null;
    return toBundleTheme(theme, themeType);
  },

  /**
   * Structural validation is @lumacast/protocol's single named validation
   * entry point for the bundle wire contract. It also decodes and converts a
   * legacy v1 manifest to the current v3 shape (`normalizeBundleManifestV1`,
   * wave K) — the RETURNED manifest, not the caller's original argument, is
   * the one every downstream step (inspect/finalize) must use, so a v1
   * import actually sees flat rows and `themeType`-tagged themes rather than
   * the raw pre-#219 shape. Then checks the referential domain rules that
   * don't belong in the protocol layer: theme existence/compatibility within
   * this manifest.
   */
  prepareImportBundle(manifest: BundleManifest, operation: string): BundleManifest {
    const validated = cloneBundleManifest(validateBundleManifest(manifest, { boundary: 'bundle-import', operation, path: 'manifest' }));

    const themesById = new Map(validated.themes.map((theme) => [theme.id, theme] as const));
    for (const item of validated.items) {
      if (!item.themeId) continue;
      const theme = themesById.get(item.themeId);
      if (!theme) throw new Error(`Bundle item ${item.title} references a missing theme.`);
      if (theme.themeType !== item.type) throw new Error(`Bundle item ${item.title} has an incompatible theme.`);
      resolveBundleSlides(item, theme, validated.exportedAt, 'import');
    }
    return validated;
  },

  collectBrokenBundleReferences(manifest: BundleManifest): BrokenBundleReference[] {
    const references = new Map<string, BrokenReferenceAccumulator>();

    const available = new Set<string>();
    visitBundleMedia(manifest, ({ source, elementType }, owner) => {
      if (available.has(source)) return;
      if (!references.has(source) && !isBrokenMediaSource(source)) {
        available.add(source);
        return;
      }
      const current = references.get(source) ?? {
        elementTypes: new Set<'image' | 'video'>(),
        occurrenceCount: 0,
        itemTitles: new Set<string>(),
        themeNames: new Set<string>(),
        overlayNames: new Set<string>(),
        stageNames: new Set<string>(),
      };
      current.elementTypes.add(elementType);
      current.occurrenceCount += 1;
      if (owner.itemTitle) current.itemTitles.add(owner.itemTitle);
      if (owner.themeName) current.themeNames.add(owner.themeName);
      if (owner.overlayName) current.overlayNames.add(owner.overlayName);
      if (owner.stageName) current.stageNames.add(owner.stageName);
      references.set(source, current);
    });

    return Array.from(references.entries())
      .map(([source, reference]) => ({
        source,
        elementTypes: Array.from(reference.elementTypes).sort(),
        occurrenceCount: reference.occurrenceCount,
        itemTitles: Array.from(reference.itemTitles).sort(),
        themeNames: Array.from(reference.themeNames).sort(),
        overlayNames: Array.from(reference.overlayNames).sort(),
        stageNames: Array.from(reference.stageNames).sort(),
      }))
      .sort((left, right) => left.source.localeCompare(right.source));
  },

  inferImportedMediaAssetType(
    elementTypes: Array<'image' | 'video'>,
    src: string,
  ): MediaAsset['type'] {
    // The picker validates the replacement against the required kind. Its
    // filename may have a misleading extension or no extension at all.
    if (elementTypes.length === 1) return elementTypes[0];
    const extension = path.extname(src).toLowerCase();
    if (extension === '.mp4' || extension === '.mov' || extension === '.webm' || extension === '.m4v') {
      return 'video';
    }
    return 'image';
  },
});
