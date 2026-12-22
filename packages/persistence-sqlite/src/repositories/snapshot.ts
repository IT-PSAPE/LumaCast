import type { ThemeOwnerType, SlideBackgroundSource } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { SNAPSHOT_TABLE_KEYS, type AppSnapshot, type SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { MEDIA_ASSET_TABLES, chunkValues } from './support';
import type { ThemeTableName, BuildPatchSpec } from './support';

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
   *
   * Returns the rows as they were stored, which is not always what was asked:
   * a row can gain defaults, and one named in both halves ends up present.
   */
  applyPatch(patch: SnapshotPatch): SnapshotPatch;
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
  readWrittenPatch(patch: SnapshotPatch): SnapshotPatch;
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
      automations: this.listAutomations(),
      triggerBindings: this.listTriggerBindings(),
      playbackSchedules: this.getStoredPlaybackSchedules(),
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
  applyPatch(patch: SnapshotPatch): SnapshotPatch {
    return this.db.transaction(() => {
      this.db.pragma('defer_foreign_keys = ON');
      this.applySnapshotPatchDeletes(patch);
      this.applySnapshotPatchUpserts(patch);
      // Before the commit, so a row that cannot be read back undoes the write instead of hiding it.
      return this.readWrittenPatch(patch);
    })();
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
    this.db.transaction(() => {
      this.db.pragma('defer_foreign_keys = ON');
      this.db.exec(`
        DELETE FROM trigger_bindings;
        DELETE FROM automations;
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

      // The rows go back through the same upserts `applyPatch` uses; on freshly
      // emptied tables they are plain inserts, and container backgrounds survive.
      // A legacy snapshot without an explicit `order` keeps the array position.
      const withOrder = <Row extends { order?: number }>(rows: readonly Row[]): Row[] =>
        rows.map((row, index) => ({ ...row, order: row.order ?? index }));
      this.applySnapshotPatchUpserts({
        version: this.patchVersion,
        deletes: {},
        upserts: {
          ...snapshot,
          overlays: withOrder(snapshot.overlays),
          automations: withOrder(snapshot.automations),
        },
      });
    })();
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
    this.deleteRowsByIds('automations', patch.deletes.automations);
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
    this.upsertAutomationRows(patch.upserts.automations);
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

  readWrittenPatch(patch: SnapshotPatch): SnapshotPatch {
    const { upserts, deletes } = patch;
    const ids = (rows: ReadonlyArray<{ id: Id }> | undefined): Id[] => (rows ?? []).map((row) => row.id);
    const written = this.buildPatch({
      upsertPresentationIds: ids(upserts.presentations),
      upsertLyricIds: ids(upserts.lyrics),
      upsertSlideIds: ids(upserts.slides),
      upsertSlideElementIds: ids(upserts.slideElements),
      upsertMediaAssetIds: ids(upserts.mediaAssets),
      upsertOverlayIds: ids(upserts.overlays),
      upsertPresentationThemeIds: ids(upserts.presentationThemes),
      upsertLyricThemeIds: ids(upserts.lyricThemes),
      upsertOverlayThemeIds: ids(upserts.overlayThemes),
      upsertStageIds: ids(upserts.stages),
      upsertPlaylistIds: ids(upserts.playlists),
      upsertPlaylistEntryIds: ids(upserts.playlistEntries),
      upsertCueIds: ids(upserts.cues),
      upsertAutomationIds: ids(upserts.automations),
      upsertTriggerBindingIds: ids(upserts.triggerBindings),
      upsertPlaybackScheduleIds: ids(upserts.playbackSchedules),
      upsertSlideTagIds: ids(upserts.slideTags),
      upsertTimerIds: ids(upserts.timers),
    });
    for (const key of SNAPSHOT_TABLE_KEYS) {
      const present = new Set(ids(written.upserts[key]));
      const removed = (deletes[key] ?? []).filter((id) => !present.has(id));
      if (removed.length > 0) written.deletes[key] = removed;
    }
    return written;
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
    if (spec.upsertAutomationIds && spec.upsertAutomationIds.length > 0) patch.upserts.automations = this.getAutomationsByIds(spec.upsertAutomationIds);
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
    if (spec.deletedAutomationIds && spec.deletedAutomationIds.length > 0) patch.deletes.automations = [...spec.deletedAutomationIds];
    if (spec.deletedTriggerBindingIds && spec.deletedTriggerBindingIds.length > 0) patch.deletes.triggerBindings = [...spec.deletedTriggerBindingIds];
    if (spec.deletedPlaybackScheduleIds && spec.deletedPlaybackScheduleIds.length > 0) patch.deletes.playbackSchedules = [...spec.deletedPlaybackScheduleIds];
    if (spec.deletedSlideTagIds && spec.deletedSlideTagIds.length > 0) patch.deletes.slideTags = [...spec.deletedSlideTagIds];
    if (spec.deletedTimerIds && spec.deletedTimerIds.length > 0) patch.deletes.timers = [...spec.deletedTimerIds];

    return patch;
  },
});
