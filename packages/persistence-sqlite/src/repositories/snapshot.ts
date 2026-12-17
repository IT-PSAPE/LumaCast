import { toPlaylistItemOwnerColumns } from '@lumacast/composition';
import type { ThemeOwnerType, SlideBackgroundSource, PresentationTheme } from '@lumacast/composition';
import { nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, MEDIA_ASSET_TABLES, THEME_CONTAINER_KIND_BY_TABLE, chunkValues, encodeOverrideKeysColumn, normalizeDelayMs } from './support';
import type { ThemeTableName, BuildPatchSpec } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertSlideTags: `INSERT INTO slide_tags (id, name, color_key, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertTimers: `INSERT INTO timers (id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertLyrics: `INSERT INTO lyrics (id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, tag_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertSlideElements: `INSERT INTO slide_elements
    (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertPlaylists: `INSERT INTO playlists (id, name, icon, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertPlaylistEntries: `INSERT INTO playlist_entries (id, playlist_id, kind, presentation_id, lyric_id, label, color_key, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertImageAssets: `INSERT INTO image_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertVideoAssets: `INSERT INTO video_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertAudioAssets: `INSERT INTO audio_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertOverlays: `INSERT INTO overlays (id, name, enabled, animation_json, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertStages: `INSERT INTO stages (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertCues: `INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertActions: `INSERT INTO actions (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertActionSteps: `INSERT INTO action_steps
    (id, action_id, cue_id, kind, order_index, payload_json, failure_policy, delay_before_ms, delay_after_ms, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertTriggerBindings: `INSERT INTO trigger_bindings
    (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertPlaybackSchedules: `INSERT INTO playback_schedules
     (id, item_ref_json, enabled, kind, steps_json, audio_asset_id, markers_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
} as const;

export interface SnapshotApi {
  getSnapshot(): AppSnapshot;
  /**
   * Applies a targeted snapshot patch without rebuilding untouched tables.
   * Used by routine undo/redo for patch-backed history entries; full-snapshot
   * restore remains the backup/recovery and snapshot-history fallback path.
   *
   * Foreign-key checks are deferred to commit so mixed-table patches can
   * legally express "child row stops referencing parent" and "parent row is
   * deleted" in the same transaction. The actual mutation order still follows
   * the canonical discipline from full restore: child-before-parent deletes,
   * parent-before-child upserts.
   */
  applyPatch(patch: SnapshotPatch): void;
  /**
   * Wipe every data table and re-insert the rows described by `snapshot`.
   * Used by global undo/redo: the renderer holds the pre-mutation snapshot
   * and asks the repo to swap the on-disk state to match. Wrapped in a
   * single transaction so a partial failure rolls back to the prior state.
   * Tables are deleted child-before-parent and re-inserted parent-before-
   * child — the same discipline `clearProjectBackupTables`/
   * `insertProjectBackupRows` use for the project-backup restore path.
   */
  restoreFromSnapshot(snapshot: AppSnapshot): AppSnapshot;
}

export interface SnapshotInternals {
  mergeBuildPatchSpec(target: BuildPatchSpec, additions: BuildPatchSpec): void;
  themeUpsertSpec(themeType: ThemeOwnerType, ids: Id[]): BuildPatchSpec;
  themeDeleteSpec(themeType: ThemeOwnerType, ids: Id[]): BuildPatchSpec;
  nextPatchVersion(): number;
  applySnapshotPatchDeletes(patch: SnapshotPatch): void;
  applySnapshotPatchUpserts(patch: SnapshotPatch): void;
  deleteRowsByIds(table: string, ids: readonly Id[] | undefined): void;
  deleteRowsByColumn(table: string, column: string, ids: readonly Id[] | undefined): void;
  deleteContainerOwnerRows(
      table: 'overlays' | 'stages',
      ids: readonly Id[] | undefined,
    ): void;
  deleteThemeRowsByIds(table: ThemeTableName, ids: readonly Id[] | undefined): void;
  deleteContainerSlidesByIds(slideIds: readonly Id[]): void;
  deleteMediaAssetRowsByIds(ids: readonly Id[] | undefined): void;
  updateSlidesBackgroundByIds(
      slideIds: readonly Id[],
      backgroundJson: string | null,
      backgroundSource: SlideBackgroundSource,
      now: string,
    ): void;
  buildPatch(spec: BuildPatchSpec): SnapshotPatch;
}

export const snapshotApi = defineMethods<SnapshotApi>({
  getSnapshot(): AppSnapshot {
    return {
      presentations: this.getPresentations(),
      lyrics: this.getLyrics(),
      slides: this.getSlides(),
      slideElements: this.getSlideElements(),
      mediaAssets: this.getMediaAssets(),
      overlays: this.getOverlays(),
      presentationThemes: this.getThemeRows('presentation_themes'),
      lyricThemes: this.getThemeRows('lyric_themes'),
      overlayThemes: this.getThemeRows('overlay_themes'),
      stages: this.getStages(),
      playlists: this.getPlaylists(),
      playlistEntries: this.getAllPlaylistRows(),
      cues: this.listCues(),
      macros: this.listMacros(),
      triggerBindings: this.listTriggerBindings(),
      playbackSchedules: this.listPlaybackSchedules(),
      slideTags: this.listSlideTags(),
      timers: this.listTimers(),
    };
  },

  /**
   * Applies a targeted snapshot patch without rebuilding untouched tables.
   * Used by routine undo/redo for patch-backed history entries; full-snapshot
   * restore remains the backup/recovery and snapshot-history fallback path.
   *
   * Foreign-key checks are deferred to commit so mixed-table patches can
   * legally express "child row stops referencing parent" and "parent row is
   * deleted" in the same transaction. The actual mutation order still follows
   * the canonical discipline from full restore: child-before-parent deletes,
   * parent-before-child upserts.
   */
  applyPatch(patch: SnapshotPatch): void {
    const tx = this.db.transaction(() => {
      this.db.pragma('defer_foreign_keys = ON');
      this.applySnapshotPatchDeletes(patch);
      this.applySnapshotPatchUpserts(patch);
    });
    tx();
  },

  /**
   * Wipe every data table and re-insert the rows described by `snapshot`.
   * Used by global undo/redo: the renderer holds the pre-mutation snapshot
   * and asks the repo to swap the on-disk state to match. Wrapped in a
   * single transaction so a partial failure rolls back to the prior state.
   * Tables are deleted child-before-parent and re-inserted parent-before-
   * child — the same discipline `clearProjectBackupTables`/
   * `insertProjectBackupRows` use for the project-backup restore path.
   */
  restoreFromSnapshot(snapshot: AppSnapshot): AppSnapshot {
    const tx = this.db.transaction(() => {
      this.db.exec(`
        DELETE FROM trigger_bindings;
        DELETE FROM action_steps;
        DELETE FROM actions;
        DELETE FROM cues;
        DELETE FROM playback_schedules;
        DELETE FROM playlist_entries;
        DELETE FROM playlists;
        DELETE FROM slide_elements;
        DELETE FROM slides;
        DELETE FROM slide_tags;
        DELETE FROM timers;
        DELETE FROM overlays;
        DELETE FROM stages;
        DELETE FROM presentations;
        DELETE FROM lyrics;
        DELETE FROM presentation_themes;
        DELETE FROM lyric_themes;
        DELETE FROM overlay_themes;
        DELETE FROM image_assets;
        DELETE FROM video_assets;
        DELETE FROM audio_assets;
      `);

      const insertThemeRow = (table: ThemeTableName, themes: readonly PresentationTheme[]): void => {
        const insert = this.db.prepare(`INSERT INTO ${table} (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
        const containerKind = THEME_CONTAINER_KIND_BY_TABLE[table];
        for (const theme of themes) {
          const themeSlideId = theme.slideId ?? `${theme.id}:slide`;
          insert.run(theme.id, theme.name, theme.width, theme.height, theme.order, theme.createdAt, theme.updatedAt);
          this.createContainerSlide(themeSlideId, containerKind, theme.id, theme.width, theme.height, theme.createdAt);
          this.replaceContainerElements(themeSlideId, theme.elements, theme.updatedAt);
        }
      };
      insertThemeRow('presentation_themes', snapshot.presentationThemes);
      insertThemeRow('lyric_themes', snapshot.lyricThemes);
      insertThemeRow('overlay_themes', snapshot.overlayThemes);

      const insertSlideTag = this.db.prepare(
        SQL.insertSlideTags
      );
      for (const tag of snapshot.slideTags ?? []) {
        insertSlideTag.run(tag.id, tag.name, tag.colorKey, tag.order, tag.createdAt, tag.updatedAt);
      }

      const insertTimer = this.db.prepare(
        SQL.insertTimers
      );
      for (const timer of snapshot.timers ?? []) {
        insertTimer.run(
          timer.id, timer.name, timer.kind, timer.durationSeconds, timer.targetTime,
          timer.elapsedStartSeconds, timer.elapsedEndSeconds, timer.allowOverrun ? 1 : 0, timer.format,
          JSON.stringify(timer.thresholds), timer.order, timer.createdAt, timer.updatedAt,
        );
      }

      const insertPresentation = this.db.prepare(
        SQL.insertPresentations
      );
      for (const presentation of snapshot.presentations) {
        insertPresentation.run(presentation.id, presentation.title, presentation.themeId ?? null, presentation.order, presentation.createdAt, presentation.updatedAt);
      }

      const insertLyric = this.db.prepare(
        SQL.insertLyrics
      );
      for (const lyric of snapshot.lyrics) {
        insertLyric.run(lyric.id, lyric.title, lyric.themeId ?? null, lyric.blankSlideMode ?? 'none', lyric.order, lyric.createdAt, lyric.updatedAt);
      }

      const insertSlide = this.db.prepare(
        SQL.insertSlides
      );
      for (const slide of snapshot.slides) {
        const backgroundJson = slide.background ? JSON.stringify(slide.background) : null;
        insertSlide.run(
          slide.id,
          slide.presentationId,
          slide.lyricId,
          slide.kind,
          slide.width,
          slide.height,
          slide.notes,
          backgroundJson,
          slide.backgroundSource ?? 'local',
          slide.order,
          slide.tagId ?? null,
          slide.createdAt,
          slide.updatedAt,
        );
      }

      const insertSlideElement = this.db.prepare(
        SQL.insertSlideElements
      );
      // `snapshot.slideElements` (from `getSlideElements()`) is scoped to
      // item content slides, matching `snapshot.slides` exactly. Theme/
      // overlay/stage container elements are restored separately above/below
      // via `replaceContainerElements`, reusing the same element ids.
      for (const element of snapshot.slideElements) {
        insertSlideElement.run(
          element.id,
          element.slideId,
          element.type,
          element.x,
          element.y,
          element.width,
          element.height,
          element.rotation,
          element.opacity,
          element.zIndex,
          element.layer,
          JSON.stringify(element.payload),
          element.sourceThemeElementId ?? null,
          encodeOverrideKeysColumn(element.themeOverrideKeys),
          element.createdAt,
          element.updatedAt,
        );
      }

      const insertPlaylist = this.db.prepare(
        SQL.insertPlaylists
      );
      for (const playlist of snapshot.playlists) {
        insertPlaylist.run(playlist.id, playlist.name, playlist.icon ?? null, playlist.order, playlist.createdAt, playlist.updatedAt);
      }

      const insertEntry = this.db.prepare(
        SQL.insertPlaylistEntries
      );
      for (const row of snapshot.playlistEntries) {
        if (row.kind === 'separator') {
          insertEntry.run(row.id, row.playlistId, 'separator', null, null, row.label, row.colorKey, row.order, row.createdAt, row.updatedAt);
        } else {
          const owner = toPlaylistItemOwnerColumns(row.reference);
          insertEntry.run(row.id, row.playlistId, 'item', owner.presentationId, owner.lyricId, null, null, row.order, row.createdAt, row.updatedAt);
        }
      }

      const insertImageAsset = this.db.prepare(
        SQL.insertImageAssets
      );
      const insertVideoAsset = this.db.prepare(
        SQL.insertVideoAssets
      );
      const insertAudioAsset = this.db.prepare(
        SQL.insertAudioAssets
      );
      for (const asset of snapshot.mediaAssets) {
        const stmt = asset.type === 'image' ? insertImageAsset : asset.type === 'video' ? insertVideoAsset : insertAudioAsset;
        stmt.run(
          asset.id,
          asset.name,
          asset.src,
          asset.width ?? null,
          asset.height ?? null,
          asset.duration ?? null,
          asset.codec ?? null,
          asset.order,
          asset.createdAt,
          asset.updatedAt,
        );
      }

      const insertOverlay = this.db.prepare(
        SQL.insertOverlays
      );
      snapshot.overlays.forEach((overlay, overlayIndex) => {
        const overlaySlideId = overlay.slideId ?? `${overlay.id}:slide`;
        // An undo/redo restore round-trips whatever `order` the snapshot
        // carried; a legacy snapshot without one falls back to array position
        // so the list keeps the order the caller was showing.
        insertOverlay.run(overlay.id, overlay.name, overlay.enabled ? 1 : 0, JSON.stringify(overlay.animation), overlay.order ?? overlayIndex, overlay.createdAt, overlay.updatedAt);
        this.createContainerSlide(overlaySlideId, 'overlay', overlay.id, DEFAULT_W, DEFAULT_H, overlay.createdAt);
        this.replaceContainerElements(overlaySlideId, overlay.elements, overlay.updatedAt);
      });

      const insertStage = this.db.prepare(
        SQL.insertStages
      );
      for (const stage of snapshot.stages) {
        const stageSlideId = stage.slideId ?? `${stage.id}:slide`;
        insertStage.run(stage.id, stage.name, stage.width, stage.height, stage.order, stage.createdAt, stage.updatedAt);
        this.createContainerSlide(stageSlideId, 'stage', stage.id, stage.width, stage.height, stage.createdAt);
        this.replaceContainerElements(stageSlideId, stage.elements, stage.updatedAt);
      }

      const insertCue = this.db.prepare(
        SQL.insertCues
      );
      for (const cue of snapshot.cues) {
        insertCue.run(cue.id, cue.kind, JSON.stringify(cue.payload), cue.failurePolicy, cue.createdAt, cue.updatedAt);
      }

      const insertMacro = this.db.prepare(
        SQL.insertActions
      );
      const insertMacroStep = this.db.prepare(
        SQL.insertActionSteps
      );
      snapshot.macros.forEach((macro, macroIndex) => {
        insertMacro.run(
          macro.id,
          macro.name,
          macro.description,
          macro.scopeLevel,
          macro.onScopeExit,
          macro.loopEnabled ? 1 : 0,
          macro.loopCount,
          macro.order ?? macroIndex,
          macro.createdAt,
          macro.updatedAt,
        );
        for (const step of macro.cues) {
          insertMacroStep.run(
            step.id,
            macro.id,
            step.cueId,
            step.cue.kind,
            step.orderIndex,
            JSON.stringify(step.cue.payload),
            step.cue.failurePolicy,
            normalizeDelayMs(step.delayBeforeMs),
            normalizeDelayMs(step.delayAfterMs),
            step.createdAt,
            step.updatedAt,
          );
        }
      });

      const insertTriggerBinding = this.db.prepare(
        SQL.insertTriggerBindings
      );
      for (const binding of snapshot.triggerBindings) {
        insertTriggerBinding.run(
          binding.id,
          binding.triggerType,
          binding.sourceId,
          binding.targetType,
          binding.targetId,
          JSON.stringify(binding.config),
          binding.enabled ? 1 : 0,
          binding.createdAt,
          binding.updatedAt,
        );
      }

      // Schedules carry no timestamps on the wire and no foreign keys in the
      // schema: restore inserts them verbatim (stale references included —
      // undo/redo must round-trip, never validate) with a single restore
      // timestamp for both columns.
      const restoreScheduleAt = nowIso();
      const insertPlaybackSchedule = this.db.prepare(
        SQL.insertPlaybackSchedules
      );
      for (const schedule of snapshot.playbackSchedules ?? []) {
        insertPlaybackSchedule.run(
          schedule.id,
          schedule.itemRef ? JSON.stringify(schedule.itemRef) : null,
          schedule.enabled ? 1 : 0,
          schedule.kind,
          schedule.kind === 'slide-timing' ? JSON.stringify(schedule.steps) : null,
          schedule.kind === 'audio-sync' ? schedule.audioAssetId : null,
          schedule.kind === 'audio-sync' ? JSON.stringify(schedule.markers) : null,
          restoreScheduleAt,
          restoreScheduleAt,
        );
      }
    });
    tx();
    this.patchVersion += 1;
    return this.getSnapshot();
  },
});

export const snapshotInternals = defineMethods<SnapshotInternals>({
  /** Merges a partial {@link BuildPatchSpec} into `target`, concatenating id arrays for keys present in both. */
  mergeBuildPatchSpec(target: BuildPatchSpec, additions: BuildPatchSpec): void {
    for (const key of Object.keys(additions) as Array<keyof BuildPatchSpec>) {
      const addedIds = additions[key];
      if (!addedIds || addedIds.length === 0) continue;
      const existingIds = target[key];
      target[key] = (existingIds ? [...existingIds, ...addedIds] : [...addedIds]) as BuildPatchSpec[typeof key];
    }
  },

  themeUpsertSpec(themeType: ThemeOwnerType, ids: Id[]): BuildPatchSpec {
    switch (themeType) {
      case 'presentation': return { upsertPresentationThemeIds: ids };
      case 'lyric': return { upsertLyricThemeIds: ids };
      case 'overlay': return { upsertOverlayThemeIds: ids };
    }
  },

  themeDeleteSpec(themeType: ThemeOwnerType, ids: Id[]): BuildPatchSpec {
    switch (themeType) {
      case 'presentation': return { deletedPresentationThemeIds: ids };
      case 'lyric': return { deletedLyricThemeIds: ids };
      case 'overlay': return { deletedOverlayThemeIds: ids };
    }
  },

  nextPatchVersion(): number {
    this.patchVersion += 1;
    return this.patchVersion;
  },

  applySnapshotPatchDeletes(patch: SnapshotPatch): void {
    this.deleteRowsByIds('trigger_bindings', patch.deletes.triggerBindings);
    this.deleteRowsByIds('actions', patch.deletes.macros);
    this.deleteRowsByIds('cues', patch.deletes.cues);
    this.deleteRowsByIds('playback_schedules', patch.deletes.playbackSchedules);
    this.deleteRowsByIds('playlist_entries', patch.deletes.playlistEntries);
    this.deleteRowsByIds('playlists', patch.deletes.playlists);
    this.deleteRowsByIds('slide_elements', patch.deletes.slideElements);
    this.deleteRowsByIds('slides', patch.deletes.slides);
    this.deleteContainerOwnerRows('overlays', patch.deletes.overlays);
    this.deleteContainerOwnerRows('stages', patch.deletes.stages);
    this.deleteRowsByIds('presentations', patch.deletes.presentations);
    this.deleteRowsByIds('lyrics', patch.deletes.lyrics);
    this.deleteThemeRowsByIds('presentation_themes', patch.deletes.presentationThemes);
    this.deleteThemeRowsByIds('lyric_themes', patch.deletes.lyricThemes);
    this.deleteThemeRowsByIds('overlay_themes', patch.deletes.overlayThemes);
    this.deleteMediaAssetRowsByIds(patch.deletes.mediaAssets);
  },

  applySnapshotPatchUpserts(patch: SnapshotPatch): void {
    this.upsertSlideTagRows(patch.upserts.slideTags);
    this.upsertTimerRows(patch.upserts.timers);
    this.upsertThemeRows('presentation_themes', patch.upserts.presentationThemes);
    this.upsertThemeRows('lyric_themes', patch.upserts.lyricThemes);
    this.upsertThemeRows('overlay_themes', patch.upserts.overlayThemes);
    this.upsertOverlayRows(patch.upserts.overlays);
    this.upsertStageRows(patch.upserts.stages);
    this.upsertPresentationRows(patch.upserts.presentations);
    this.upsertLyricRows(patch.upserts.lyrics);
    this.upsertSlideRows(patch.upserts.slides);
    this.upsertSlideElementRows(patch.upserts.slideElements);
    this.upsertPlaylistRows(patch.upserts.playlists);
    this.upsertPlaylistEntryRows(patch.upserts.playlistEntries);
    this.upsertMediaAssetRows(patch.upserts.mediaAssets);
    this.upsertCueRows(patch.upserts.cues);
    this.upsertMacroRows(patch.upserts.macros);
    this.upsertTriggerBindingRows(patch.upserts.triggerBindings);
    this.upsertPlaybackScheduleRows(patch.upserts.playbackSchedules);
    this.deleteRowsByIds('slide_tags', patch.deletes.slideTags);
    this.deleteRowsByIds('timers', patch.deletes.timers);
  },

  deleteRowsByIds(table: string, ids: readonly Id[] | undefined): void {
    if (!ids || ids.length === 0) return;
    for (const idChunk of chunkValues(ids)) {
      const placeholders = idChunk.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`).run(...idChunk);
    }
  },

  deleteRowsByColumn(table: string, column: string, ids: readonly Id[] | undefined): void {
    if (!ids || ids.length === 0) return;
    for (const idChunk of chunkValues(ids)) {
      const placeholders = idChunk.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${placeholders})`).run(...idChunk);
    }
  },

  deleteContainerOwnerRows(
    table: 'overlays' | 'stages',
    ids: readonly Id[] | undefined,
  ): void {
    if (!ids || ids.length === 0) return;
    this.deleteContainerSlidesByIds(ids.map((id) => `${id}:slide`));
    this.deleteRowsByIds(table, ids);
  },

  deleteThemeRowsByIds(table: ThemeTableName, ids: readonly Id[] | undefined): void {
    if (!ids || ids.length === 0) return;
    this.deleteContainerSlidesByIds(ids.map((id) => `${id}:slide`));
    this.deleteRowsByIds(table, ids);
  },

  deleteContainerSlidesByIds(slideIds: readonly Id[]): void {
    if (slideIds.length === 0) return;
    this.deleteRowsByColumn('slide_elements', 'slide_id', slideIds);
    this.deleteRowsByIds('slides', slideIds);
  },

  deleteMediaAssetRowsByIds(ids: readonly Id[] | undefined): void {
    if (!ids || ids.length === 0) return;
    for (const table of MEDIA_ASSET_TABLES) {
      this.deleteRowsByIds(table, ids);
    }
  },

  updateSlidesBackgroundByIds(
    slideIds: readonly Id[],
    backgroundJson: string | null,
    backgroundSource: SlideBackgroundSource,
    now: string,
  ): void {
    if (slideIds.length === 0) return;
    for (const slideIdChunk of chunkValues(slideIds)) {
      const placeholders = slideIdChunk.map(() => '?').join(',');
      this.db
        .prepare(
          `UPDATE slides
           SET background_json = ?, background_source = ?, updated_at = ?
           WHERE id IN (${placeholders})`
        )
        .run(backgroundJson, backgroundSource, now, ...slideIdChunk);
    }
  },

  buildPatch(spec: BuildPatchSpec): SnapshotPatch {
    const patch: SnapshotPatch = {
      version: this.nextPatchVersion(),
      upserts: {},
      deletes: {},
    };

    if (spec.upsertPresentationIds && spec.upsertPresentationIds.length > 0) patch.upserts.presentations = this.getPresentationsByIds(spec.upsertPresentationIds);
    if (spec.upsertLyricIds && spec.upsertLyricIds.length > 0) patch.upserts.lyrics = this.getLyricsByIds(spec.upsertLyricIds);
    if (spec.upsertSlideIds && spec.upsertSlideIds.length > 0) patch.upserts.slides = this.getSlidesByIds(spec.upsertSlideIds);
    if (spec.upsertSlideElementIds && spec.upsertSlideElementIds.length > 0) patch.upserts.slideElements = this.getSlideElementsByIds(spec.upsertSlideElementIds);
    if (spec.upsertMediaAssetIds && spec.upsertMediaAssetIds.length > 0) patch.upserts.mediaAssets = this.getMediaAssetsByIds(spec.upsertMediaAssetIds);
    if (spec.upsertOverlayIds && spec.upsertOverlayIds.length > 0) patch.upserts.overlays = this.getOverlaysByIds(spec.upsertOverlayIds);
    if (spec.upsertPresentationThemeIds && spec.upsertPresentationThemeIds.length > 0) patch.upserts.presentationThemes = this.getThemeRowsByIds('presentation_themes', spec.upsertPresentationThemeIds);
    if (spec.upsertLyricThemeIds && spec.upsertLyricThemeIds.length > 0) patch.upserts.lyricThemes = this.getThemeRowsByIds('lyric_themes', spec.upsertLyricThemeIds);
    if (spec.upsertOverlayThemeIds && spec.upsertOverlayThemeIds.length > 0) patch.upserts.overlayThemes = this.getThemeRowsByIds('overlay_themes', spec.upsertOverlayThemeIds);
    if (spec.upsertStageIds && spec.upsertStageIds.length > 0) patch.upserts.stages = this.getStagesByIds(spec.upsertStageIds);
    if (spec.upsertPlaylistIds && spec.upsertPlaylistIds.length > 0) patch.upserts.playlists = this.getPlaylistsByIds(spec.upsertPlaylistIds);
    if (spec.upsertPlaylistEntryIds && spec.upsertPlaylistEntryIds.length > 0) patch.upserts.playlistEntries = this.getPlaylistRowsByIds(spec.upsertPlaylistEntryIds);
    if (spec.upsertCueIds && spec.upsertCueIds.length > 0) patch.upserts.cues = this.getCuesByIds(spec.upsertCueIds);
    if (spec.upsertMacroIds && spec.upsertMacroIds.length > 0) patch.upserts.macros = this.getMacrosByIds(spec.upsertMacroIds);
    if (spec.upsertTriggerBindingIds && spec.upsertTriggerBindingIds.length > 0) patch.upserts.triggerBindings = this.getTriggerBindingsByIds(spec.upsertTriggerBindingIds);
    if (spec.upsertPlaybackScheduleIds && spec.upsertPlaybackScheduleIds.length > 0) patch.upserts.playbackSchedules = this.getPlaybackSchedulesByIds(spec.upsertPlaybackScheduleIds);
    if (spec.upsertSlideTagIds && spec.upsertSlideTagIds.length > 0) patch.upserts.slideTags = this.getSlideTagsByIds(spec.upsertSlideTagIds);
    if (spec.upsertTimerIds && spec.upsertTimerIds.length > 0) patch.upserts.timers = this.getTimersByIds(spec.upsertTimerIds);

    if (spec.deletedPresentationIds && spec.deletedPresentationIds.length > 0) patch.deletes.presentations = [...spec.deletedPresentationIds];
    if (spec.deletedLyricIds && spec.deletedLyricIds.length > 0) patch.deletes.lyrics = [...spec.deletedLyricIds];
    if (spec.deletedSlideIds && spec.deletedSlideIds.length > 0) patch.deletes.slides = [...spec.deletedSlideIds];
    if (spec.deletedSlideElementIds && spec.deletedSlideElementIds.length > 0) patch.deletes.slideElements = [...spec.deletedSlideElementIds];
    if (spec.deletedMediaAssetIds && spec.deletedMediaAssetIds.length > 0) patch.deletes.mediaAssets = [...spec.deletedMediaAssetIds];
    if (spec.deletedOverlayIds && spec.deletedOverlayIds.length > 0) patch.deletes.overlays = [...spec.deletedOverlayIds];
    if (spec.deletedPresentationThemeIds && spec.deletedPresentationThemeIds.length > 0) patch.deletes.presentationThemes = [...spec.deletedPresentationThemeIds];
    if (spec.deletedLyricThemeIds && spec.deletedLyricThemeIds.length > 0) patch.deletes.lyricThemes = [...spec.deletedLyricThemeIds];
    if (spec.deletedOverlayThemeIds && spec.deletedOverlayThemeIds.length > 0) patch.deletes.overlayThemes = [...spec.deletedOverlayThemeIds];
    if (spec.deletedStageIds && spec.deletedStageIds.length > 0) patch.deletes.stages = [...spec.deletedStageIds];
    if (spec.deletedPlaylistIds && spec.deletedPlaylistIds.length > 0) patch.deletes.playlists = [...spec.deletedPlaylistIds];
    if (spec.deletedPlaylistEntryIds && spec.deletedPlaylistEntryIds.length > 0) patch.deletes.playlistEntries = [...spec.deletedPlaylistEntryIds];
    if (spec.deletedCueIds && spec.deletedCueIds.length > 0) patch.deletes.cues = [...spec.deletedCueIds];
    if (spec.deletedMacroIds && spec.deletedMacroIds.length > 0) patch.deletes.macros = [...spec.deletedMacroIds];
    if (spec.deletedTriggerBindingIds && spec.deletedTriggerBindingIds.length > 0) patch.deletes.triggerBindings = [...spec.deletedTriggerBindingIds];
    if (spec.deletedPlaybackScheduleIds && spec.deletedPlaybackScheduleIds.length > 0) patch.deletes.playbackSchedules = [...spec.deletedPlaybackScheduleIds];
    if (spec.deletedSlideTagIds && spec.deletedSlideTagIds.length > 0) patch.deletes.slideTags = [...spec.deletedSlideTagIds];
    if (spec.deletedTimerIds && spec.deletedTimerIds.length > 0) patch.deletes.timers = [...spec.deletedTimerIds];

    return patch;
  },
});
