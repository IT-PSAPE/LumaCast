import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeSlideBackgroundJson, decodeSlideElementPayloadJson } from '@lumacast/protocol';
import type { MediaAssetCreateInput, SnapshotPatch } from '@lumacast/protocol';
import type { SlideBackground, SlideElementType, SlideElementPayload, GroupElementPayload, ImageElementPayload, VideoElementPayload, MediaAsset, MediaAssetType } from '@lumacast/composition';
import { defineMethods } from './define';
import { SQLITE_IN_QUERY_CHUNK_SIZE, MEDIA_ASSET_TABLES, escapeLikePattern, chunkValues, persistedContext, byListOrder } from './support';
import type { BuildPatchSpec } from './support';
import type { SqliteDatabase } from '../sqlite';

/** Named SQL statements for this module. */
const SQL = {
  selectSlideElementsByTypeAndPayloadJson: `SELECT e.id, e.type, e.payload_json, s.id AS slide_id,
      s.presentation_theme_id, s.lyric_theme_id, s.overlay_theme_id, s.overlay_id, s.stage_id
    FROM slide_elements e JOIN slides s ON s.id = e.slide_id
    WHERE e.type IN ('image', 'video', 'group') AND (e.payload_json LIKE ? ESCAPE '\\' OR e.payload_json LIKE ? ESCAPE '\\')`,
  updateSlideElementsById: `UPDATE slide_elements SET payload_json = ?, updated_at = ? WHERE id = ?`,
  selectSlidesByBackgroundJson: `SELECT id AS slide_id, background_json, presentation_theme_id, lyric_theme_id, overlay_theme_id, overlay_id, stage_id
    FROM slides WHERE background_json IS NOT NULL AND (background_json LIKE ? ESCAPE '\\' OR background_json LIKE ? ESCAPE '\\')`,
  updateSlidesById: `UPDATE slides SET background_json = ?, updated_at = ? WHERE id = ?`,
  updatePresentationThemesById: `UPDATE presentation_themes SET updated_at = ? WHERE id = ?`,
  updateLyricThemesById: `UPDATE lyric_themes SET updated_at = ? WHERE id = ?`,
  updateOverlayThemesById: `UPDATE overlay_themes SET updated_at = ? WHERE id = ?`,
  updateOverlaysById: `UPDATE overlays SET updated_at = ? WHERE id = ?`,
  updateStagesById: `UPDATE stages SET updated_at = ? WHERE id = ?`,
  selectImageAssets: `SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'image' AS type FROM image_assets
    UNION ALL
    SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'video' AS type FROM video_assets
    UNION ALL
    SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'audio' AS type FROM audio_assets
    ORDER BY order_index ASC, created_at ASC, id ASC`,
  insertImageAssets: `INSERT INTO image_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertVideoAssets: `INSERT INTO video_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertAudioAssets: `INSERT INTO audio_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
} as const;

interface MediaSlideOwner {
  slide_id: Id;
  presentation_theme_id: Id | null;
  lyric_theme_id: Id | null;
  overlay_theme_id: Id | null;
  overlay_id: Id | null;
  stage_id: Id | null;
}

/** Container slides are represented by their owners in snapshots, including their elements and backgrounds. */
function recordChangedContainer(db: SqliteDatabase, spec: BuildPatchSpec, slide: MediaSlideOwner, now: string): boolean {
  const owners = [
    [slide.presentation_theme_id, 'upsertPresentationThemeIds', SQL.updatePresentationThemesById],
    [slide.lyric_theme_id, 'upsertLyricThemeIds', SQL.updateLyricThemesById],
    [slide.overlay_theme_id, 'upsertOverlayThemeIds', SQL.updateOverlayThemesById],
    [slide.overlay_id, 'upsertOverlayIds', SQL.updateOverlaysById],
    [slide.stage_id, 'upsertStageIds', SQL.updateStagesById],
  ] as const;
  for (const [id, key, update] of owners) {
    if (!id) continue;
    db.prepare(update).run(now, id);
    (spec[key] ??= []).push(id);
    return true;
  }
  return false;
}

// Match the source's JSON string representation before applying LIKE escaping.
function mediaSourceLikePattern(src: string): string {
  return `%${escapeLikePattern(JSON.stringify(src).slice(1, -1))}%`;
}

/** An explicit asset link takes precedence over a shared source string. */
function matchesMediaReference(media: { src: string; mediaAssetId?: Id | null }, assetId: Id, previousSrc: string): boolean {
  return media.mediaAssetId != null ? media.mediaAssetId === assetId : media.src === previousSrc;
}

/**
 * Rewrites `payload.src` on an image/video element from `previousSrc` to
 * `nextSrc`, recursing into `group` children (a group can nest image/video
 * elements arbitrarily deep — see `maskElement` in app/main/media-capability.ts
 * for the sibling walk this mirrors). Returns the same `payload` reference
 * when nothing matched, so callers can skip a write with `!==`.
 */
function rewriteElementPayloadMediaSource(
  type: SlideElementType,
  payload: SlideElementPayload,
  assetId: Id,
  previousSrc: string,
  nextSrc: string,
): SlideElementPayload {
  if (type === 'group') {
    const group = payload as GroupElementPayload;
    let changed = false;
    const children = group.children.map((childElement) => {
      const nextChildPayload = rewriteElementPayloadMediaSource(childElement.type, childElement.payload, assetId, previousSrc, nextSrc);
      if (nextChildPayload === childElement.payload) return childElement;
      changed = true;
      return { ...childElement, payload: nextChildPayload };
    });
    return changed ? { ...group, children } : payload;
  }
  if (type !== 'image' && type !== 'video') return payload;
  const media = payload as ImageElementPayload | VideoElementPayload;
  return matchesMediaReference(media, assetId, previousSrc) && media.src !== nextSrc ? { ...media, src: nextSrc } : payload;
}

/**
 * Rewrites an image/video background's `src` from `previousSrc` to
 * `nextSrc`. An explicit asset link takes precedence over the source string.
 * Returns the same reference when nothing matched.
 */
function rewriteBackgroundMediaSource(
  background: SlideBackground,
  assetId: Id,
  previousSrc: string,
  nextSrc: string,
): SlideBackground {
  if (background.type !== 'image' && background.type !== 'video') return background;
  return matchesMediaReference(background, assetId, previousSrc) && background.src !== nextSrc
    ? { ...background, src: nextSrc }
    : background;
}

export interface MediaApi {
  createMediaAsset(asset: MediaAssetCreateInput): SnapshotPatch;
  deleteMediaAsset(id: Id): SnapshotPatch;
  /**
   * Replaces a media asset's `src` and repoints every stored reference to
   * the *previous* source over to the new one, in one transaction. Fixes
   * "Replace source" leaving every slide/theme/overlay/stage that already
   * used the asset pointing at the missing file. Linked references match by
   * asset ID, while references without an ID match by source string.
   *
   * `preserveMetadata` defaults to false, keeping the historical behaviour
   * of clearing width/height/duration/codec on the asset row (a
   * genuinely different file must not inherit stale metadata). Pass `true`
   * only when the caller knows the new source is a byte-identical copy of
   * the old one (e.g. a repointed library migration), so the persisted
   * metadata is still truthful.
   *
   * `expectedSrc` makes the update conditional. If the asset was deleted or
   * its source changed, the returned patch is empty.
   */
  updateMediaAssetSrc(id: Id, src: string, options?: { preserveMetadata?: boolean; expectedSrc?: string }): SnapshotPatch;
  getMediaAsset(id: Id): MediaAsset | null;
  /** Every media row, for callers that would otherwise read the whole project to get them. */
  getMediaAssets(): MediaAsset[];
  buildMediaAssetPatch(id: Id): SnapshotPatch;
  updateMediaAssetMetadata(
      id: Id,
      src: string,
      metadata: Pick<MediaAsset, 'width' | 'height' | 'duration' | 'codec'>,
    ): SnapshotPatch | null;
}

export interface MediaInternals {
  repointElementMediaSources(assetId: Id, previousSrc: string, nextSrc: string, now: string): BuildPatchSpec;
  repointBackgroundMediaSources(assetId: Id, previousSrc: string, nextSrc: string, now: string): BuildPatchSpec;
  mediaAssetTable(type: MediaAssetType): 'image_assets' | 'video_assets' | 'audio_assets';
  assertMediaSource(src: string): void;
  getMediaAssetsByIds(ids: Id[]): MediaAsset[];
  upsertMediaAssetRows(rows: readonly MediaAsset[] | undefined): void;
}

export const mediaApi = defineMethods<MediaApi>({
  createMediaAsset(asset: MediaAssetCreateInput): SnapshotPatch {
    this.assertMediaSource(asset.src);
    const now = nowIso();
    const assetId = createId();
    const table = this.mediaAssetTable(asset.type);
    const currentOrder = this.getNextMediaAssetOrderIndex() - 1;
    this.db
      .prepare(
        `INSERT INTO ${table} (id, name, src, width, height, duration, codec, order_index, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(assetId, asset.name, asset.src, null, null, null, null, currentOrder + 1, now, now);
    return this.buildPatch({ upsertMediaAssetIds: [assetId] });
  },

  deleteMediaAsset(id: Id): SnapshotPatch {
    for (const table of MEDIA_ASSET_TABLES) {
      const info = this.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(id) as { id: string } | undefined;
      if (info) {
        this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
        return this.buildPatch({ deletedMediaAssetIds: [id] });
      }
    }
    throw new Error(`Media asset not found: ${id}`);
  },

  /**
   * Replaces a media asset's `src` and repoints every stored reference to
   * the *previous* source over to the new one, in one transaction. Fixes
   * "Replace source" leaving every slide/theme/overlay/stage that already
   * used the asset pointing at the missing file. Linked references match by
   * asset ID, while references without an ID match by source string.
   *
   * `preserveMetadata` defaults to false, keeping the historical behaviour
   * of clearing width/height/duration/codec on the asset row (a
   * genuinely different file must not inherit stale metadata). Pass `true`
   * only when the caller knows the new source is a byte-identical copy of
   * the old one (e.g. a repointed library migration), so the persisted
   * metadata is still truthful.
   */
  updateMediaAssetSrc(id: Id, src: string, options?: { preserveMetadata?: boolean; expectedSrc?: string }): SnapshotPatch {
    this.assertMediaSource(src);
    const preserveMetadata = options?.preserveMetadata ?? false;

    let assetTable: (typeof MEDIA_ASSET_TABLES)[number] | undefined;
    let previousSrc: string | undefined;
    for (const table of MEDIA_ASSET_TABLES) {
      const row = this.db.prepare(`SELECT src FROM ${table} WHERE id = ?`).get(id) as { src: string } | undefined;
      if (row) {
        assetTable = table;
        previousSrc = row.src;
        break;
      }
    }
    // Background adoption can finish after an explicit replacement or deletion.
    // An expected source makes that operation conditional on the original row.
    if (options?.expectedSrc !== undefined && previousSrc !== options.expectedSrc) return this.buildPatch({});
    if (!assetTable || previousSrc === undefined) throw new Error(`Media asset not found: ${id}`);

    const now = nowIso();
    const patchSpec: BuildPatchSpec = { upsertMediaAssetIds: [id] };

    const changed = this.db.transaction(() => {
      if (preserveMetadata) {
        const result = this.db.prepare(`UPDATE ${assetTable} SET src = ?, updated_at = ? WHERE id = ? AND src = ?`).run(src, now, id, previousSrc);
        if (result.changes === 0) return false;
      } else {
        const result = this.db
          .prepare(`UPDATE ${assetTable} SET src = ?, width = NULL, height = NULL, duration = NULL, codec = NULL, updated_at = ? WHERE id = ? AND src = ?`)
          .run(src, now, id, previousSrc);
        if (result.changes === 0) return false;
      }

      // Only content is repointed by string match — sibling asset rows that
      // happen to share the same old `src` are untouched: they are keyed by
      // id, not by source string, and this call was only asked to replace
      // the one asset identified by `id`.
      if (previousSrc !== src) {
        this.mergeBuildPatchSpec(patchSpec, this.repointElementMediaSources(id, previousSrc, src, now));
        this.mergeBuildPatchSpec(patchSpec, this.repointBackgroundMediaSources(id, previousSrc, src, now));
        // A container may have both a matching element and a matching background.
        for (const key of Object.keys(patchSpec) as Array<keyof BuildPatchSpec>) {
          if (patchSpec[key]) patchSpec[key] = [...new Set(patchSpec[key])];
        }
      }
      return true;
    })();

    if (!changed) return this.buildPatch({});
    return this.buildPatch(patchSpec);
  },

  getMediaAsset(id: Id): MediaAsset | null {
    return this.getMediaAssetsByIds([id])[0] ?? null;
  },

  getMediaAssets(): MediaAsset[] {
    const rows = this.db
      .prepare(
        SQL.selectImageAssets
      )
      .all() as Array<{
      id: string;
      name: string;
      type: MediaAssetType;
      src: string;
      width: number | null;
      height: number | null;
      duration: number | null;
      codec: string | null;
      order_index: number;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      src: row.src,
      width: row.width,
      height: row.height,
      duration: row.duration,
      codec: row.codec,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  },

  buildMediaAssetPatch(id: Id): SnapshotPatch {
    if (!this.getMediaAsset(id)) throw new Error(`Media asset not found: ${id}`);
    return this.buildPatch({ upsertMediaAssetIds: [id] });
  },

  updateMediaAssetMetadata(
    id: Id,
    src: string,
    metadata: Pick<MediaAsset, 'width' | 'height' | 'duration' | 'codec'>,
  ): SnapshotPatch | null {
    const now = nowIso();
    for (const table of MEDIA_ASSET_TABLES) {
      const result = this.db
        .prepare(
          `UPDATE ${table}
           SET width = ?, height = ?, duration = ?, codec = ?, updated_at = ?
           WHERE id = ? AND src = ?
             AND (
               width IS NOT ?
               OR height IS NOT ?
               OR duration IS NOT ?
               OR codec IS NOT ?
             )`
        )
        .run(
          metadata.width ?? null,
          metadata.height ?? null,
          metadata.duration ?? null,
          metadata.codec ?? null,
          now,
          id,
          src,
          metadata.width ?? null,
          metadata.height ?? null,
          metadata.duration ?? null,
          metadata.codec ?? null,
        );
      if (result.changes > 0) {
        return this.buildPatch({ upsertMediaAssetIds: [id] });
      }
    }
    return null;
  },
});

export const mediaInternals = defineMethods<MediaInternals>({
  /**
   * Scans `image`/`video`/`group` elements for references to this asset
   * or unlinked references to its previous source, including group children.
   * Reports content elements directly and container elements through their
   * owners, whose snapshot records include the complete element lists.
   *
   * A background pass (`adoptExistingAssets`) can call this once per media
   * asset across a whole project, so decoding every image/video/group row
   * to compare its `src` would be O(assets × elements). The `LIKE` clause
   * is a cheap SQL-side prefilter — it can only over-match (a coincidental
   * substring hit), never under-match, since it's a superset check on the
   * same raw JSON text the decoder will read. The decode-and-compare below
   * stays the authoritative check; a `LIKE` hit that isn't a real structural
   * match still results in no write.
   */
  repointElementMediaSources(assetId: Id, previousSrc: string, nextSrc: string, now: string): BuildPatchSpec {
    const rows = this.db
      .prepare(SQL.selectSlideElementsByTypeAndPayloadJson)
      .all(mediaSourceLikePattern(previousSrc), mediaSourceLikePattern(assetId)) as Array<MediaSlideOwner & { id: string; type: SlideElementType; payload_json: string }>;
    if (rows.length === 0) return {};

    const update = this.db.prepare(SQL.updateSlideElementsById);
    const spec: BuildPatchSpec = {};
    const touchedContainers = new Set<Id>();
    for (const row of rows) {
      const payload = decodeSlideElementPayloadJson(row.payload_json, row.type, persistedContext('updateMediaAssetSrc', `slide_elements.${row.id}.payload_json`));
      const nextPayload = rewriteElementPayloadMediaSource(row.type, payload, assetId, previousSrc, nextSrc);
      if (nextPayload === payload) continue;
      update.run(JSON.stringify(nextPayload), now, row.id);
      if (touchedContainers.has(row.slide_id)) continue;
      // Record each container once, even when several of its elements changed.
      if (recordChangedContainer(this.db, spec, row, now)) touchedContainers.add(row.slide_id);
      else (spec.upsertSlideElementIds ??= []).push(row.id);
    }
    return spec;
  },

  /**
   * Scans slide backgrounds for links to this asset or unlinked references to
   * its previous source. Slide/theme/overlay/stage backgrounds
   * all live on the single `slides` table (theme/overlay/stage each own one
   * container slide row, `${ownerId}:slide`).
   *
   * Mirrors `updateSlideBackground`'s patch convention: a plain item slide
   * reports its own id, while a themed/overlay/stage container slide reports
   * (and touches `updated_at` on) its owner row instead.
   *
   * Same `LIKE` prefilter rationale as `repointElementMediaSources`: a
   * SQL-side substring check keeps a per-asset call from decoding every
   * slide's background when only a handful can possibly match.
   */
  repointBackgroundMediaSources(assetId: Id, previousSrc: string, nextSrc: string, now: string): BuildPatchSpec {
    const rows = this.db
      .prepare(
        SQL.selectSlidesByBackgroundJson
      )
      .all(mediaSourceLikePattern(previousSrc), mediaSourceLikePattern(assetId)) as Array<MediaSlideOwner & { background_json: string }>;
    if (rows.length === 0) return {};

    const updateSlide = this.db.prepare(SQL.updateSlidesById);
    const spec: BuildPatchSpec = {};
    for (const row of rows) {
      const background = decodeSlideBackgroundJson(row.background_json, persistedContext('updateMediaAssetSrc', `slides.${row.slide_id}.background_json`));
      const nextBackground = rewriteBackgroundMediaSource(background, assetId, previousSrc, nextSrc);
      if (nextBackground === background) continue;
      updateSlide.run(JSON.stringify(nextBackground), now, row.slide_id);
      if (!recordChangedContainer(this.db, spec, row, now)) (spec.upsertSlideIds ??= []).push(row.slide_id);
    }
    return spec;
  },

  mediaAssetTable(type: MediaAssetType): 'image_assets' | 'video_assets' | 'audio_assets' {
    return type === 'image' ? 'image_assets' : type === 'video' ? 'video_assets' : 'audio_assets';
  },

  assertMediaSource(src: string): void {
    if (src.startsWith('blob:')) {
      throw new Error('Transient blob media sources are not allowed. Import from a local file path.');
    }
  },

  getMediaAssetsByIds(ids: Id[]): MediaAsset[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids, Math.floor(SQLITE_IN_QUERY_CHUNK_SIZE / 3)).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'image' AS type FROM image_assets WHERE id IN (${placeholders})
           UNION ALL
           SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'video' AS type FROM video_assets WHERE id IN (${placeholders})
           UNION ALL
           SELECT id, name, src, width, height, duration, codec, order_index, created_at, updated_at, 'audio' AS type FROM audio_assets WHERE id IN (${placeholders})
           ORDER BY order_index ASC, created_at ASC, id ASC`
        )
        .all(...idChunk, ...idChunk, ...idChunk) as Array<{
          id: string;
          name: string;
          type: MediaAssetType;
          src: string;
          width: number | null;
          height: number | null;
          duration: number | null;
          codec: string | null;
          order_index: number;
          created_at: string;
          updated_at: string;
        }>;
    }).sort(byListOrder);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      src: row.src,
      width: row.width,
      height: row.height,
      duration: row.duration,
      codec: row.codec,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  upsertMediaAssetRows(rows: readonly MediaAsset[] | undefined): void {
    if (!rows || rows.length === 0) return;
    this.deleteMediaAssetRowsByIds(rows.map((row) => row.id));
    const insertImage = this.db.prepare(
      SQL.insertImageAssets
    );
    const insertVideo = this.db.prepare(
      SQL.insertVideoAssets
    );
    const insertAudio = this.db.prepare(
      SQL.insertAudioAssets
    );
    for (const row of rows) {
      const insert = row.type === 'image' ? insertImage : row.type === 'video' ? insertVideo : insertAudio;
      insert.run(
        row.id,
        row.name,
        row.src,
        row.width ?? null,
        row.height ?? null,
        row.duration ?? null,
        row.codec ?? null,
        row.order,
        row.createdAt,
        row.updatedAt,
      );
    }
  },
});
