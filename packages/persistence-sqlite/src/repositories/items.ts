import { applyThemeToElements, createDefaultThemeElements } from '@lumacast/composition';
import type { Presentation, Lyric, PresentationTheme, TextElementPayload } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { ItemCreateInput, ItemCreateResult, LyricBlankSlidesUpdateInput, ItemDuplicateInput, ItemDuplicateResult, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, THEME_TABLE_BY_TYPE, ITEM_TABLE_BY_TYPE, ITEM_OWNER_COLUMN_BY_TYPE, escapeLikePattern, chunkValues, encodeOverrideKeysColumn } from './support';
import type { ItemOwnerRow, BuildPatchSpec } from './support';

/** Named SQL statements for this module. */
const SQL = {
  maxOrderIndexOfPresentations: `SELECT MAX(order_index) AS maxOrder FROM presentations`,
  insertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  maxOrderIndexOfLyrics: `SELECT MAX(order_index) AS maxOrder FROM lyrics`,
  insertLyrics: `INSERT INTO lyrics (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  selectIdFromPlaylistsById: `SELECT id FROM playlists WHERE id = ?`,
  insertLyrics2: `INSERT INTO lyrics (id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, 0, ?, ?)`,
  insertSlideElements: `INSERT INTO slide_elements (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertSlides2: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, background_json, background_source, notes, order_index, tag_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectIdFromSlidesByPresentationId: `SELECT id FROM slides WHERE presentation_id = ?`,
  deleteSlideElementsBySlideIdAndPresentationId: `DELETE FROM slide_elements WHERE slide_id IN (SELECT id FROM slides WHERE presentation_id = ?)`,
  deleteSlidesByPresentationId: `DELETE FROM slides WHERE presentation_id = ?`,
  deletePresentationsById: `DELETE FROM presentations WHERE id = ?`,
  selectIdFromPresentations: `SELECT id FROM presentations ORDER BY order_index ASC`,
  selectIdFromSlidesByLyricId: `SELECT id FROM slides WHERE lyric_id = ?`,
  deleteSlideElementsBySlideIdAndLyricId: `DELETE FROM slide_elements WHERE slide_id IN (SELECT id FROM slides WHERE lyric_id = ?)`,
  deleteSlidesByLyricId: `DELETE FROM slides WHERE lyric_id = ?`,
  deleteLyricsById: `DELETE FROM lyrics WHERE id = ?`,
  selectIdFromLyrics: `SELECT id FROM lyrics ORDER BY order_index ASC`,
  updatePresentationsById: `UPDATE presentations SET title = ?, updated_at = ? WHERE id = ?`,
  updateLyricsById: `UPDATE lyrics SET title = ?, updated_at = ? WHERE id = ?`,
  updateLyricsById2: `UPDATE lyrics SET blank_slide_mode = ?, updated_at = ? WHERE id = ?`,
  selectThemeIdFromPresentationsById: `SELECT theme_id FROM presentations WHERE id = ?`,
  selectThemeIdFromLyricsById: `SELECT theme_id FROM lyrics WHERE id = ?`,
  selectPresentations: `SELECT id, title, theme_id, order_index, created_at, updated_at FROM presentations ORDER BY order_index ASC, created_at ASC`,
  selectLyrics: `SELECT id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at FROM lyrics ORDER BY order_index ASC, created_at ASC`,
  upsertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      theme_id = excluded.theme_id,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertLyrics: `INSERT INTO lyrics (id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      theme_id = excluded.theme_id,
      blank_slide_mode = excluded.blank_slide_mode,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

export interface ItemsApi {
  createPresentation(title: string): SnapshotPatch;
  createLyric(title: string): SnapshotPatch;
  createItem(input: ItemCreateInput): ItemCreateResult;
  duplicateItem(input: ItemDuplicateInput): ItemDuplicateResult;
  movePresentation(id: Id, direction: 'up' | 'down'): SnapshotPatch;
  moveLyric(id: Id, direction: 'up' | 'down'): SnapshotPatch;
  deletePresentation(id: Id): SnapshotPatch;
  deleteLyric(id: Id): SnapshotPatch;
  renamePresentation(id: Id, title: string): SnapshotPatch;
  renameLyric(id: Id, title: string): SnapshotPatch;
  setLyricBlankSlides(input: LyricBlankSlidesUpdateInput): SnapshotPatch;
}

export interface ItemsInternals {
  newLyricsTextPayload(): TextElementPayload;
  resolveItemOwnerRow(id: Id): ItemOwnerRow | null;
  getPresentations(): Presentation[];
  getPresentationsByIds(ids: Id[]): Presentation[];
  getLyrics(): Lyric[];
  getLyricsByIds(ids: Id[]): Lyric[];
  upsertPresentationRows(rows: readonly Presentation[] | undefined): void;
  upsertLyricRows(rows: readonly Lyric[] | undefined): void;
}

export const itemsApi = defineMethods<ItemsApi>({
  createPresentation(title: string): SnapshotPatch {
    const now = nowIso();
    const id = createId();
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfPresentations).get() as { maxOrder: number | null }).maxOrder ?? -1;
    this.db
      .prepare(SQL.insertPresentations)
      .run(id, title, null, currentOrder + 1, now, now);
    return this.buildPatch({ upsertPresentationIds: [id] });
  },

  createLyric(title: string): SnapshotPatch {
    const now = nowIso();
    const id = createId();
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfLyrics).get() as { maxOrder: number | null }).maxOrder ?? -1;
    this.db
      .prepare(SQL.insertLyrics)
      .run(id, title, null, currentOrder + 1, now, now);
    return this.buildPatch({ upsertLyricIds: [id] });
  },

  createItem(input: ItemCreateInput): ItemCreateResult {
    const trimmedTitle = (input.title ?? '').trim() || 'Untitled';
    const now = nowIso();
    const itemId = createId();
    const slideId = createId();
    const table = ITEM_TABLE_BY_TYPE[input.type];
    const blankSlideMode = input.type === 'lyric' ? input.blankSlideMode ?? 'none' : 'none';
    if (input.type === 'presentation' && input.blankSlideMode && input.blankSlideMode !== 'none') {
      throw new Error('Runtime blank slides are only supported for lyrics');
    }

    let theme: PresentationTheme | null = null;
    if (input.themeId) {
      theme = this.getThemeRowById(THEME_TABLE_BY_TYPE[input.type], input.themeId);
      if (!theme) throw new Error(`Theme not found: ${input.themeId}`);
    }

    if (input.playlistId) {
      const playlistExists = this.db.prepare(SQL.selectIdFromPlaylistsById).get(input.playlistId);
      if (!playlistExists) throw new Error(`Playlist not found: ${input.playlistId}`);
    }

    const currentOrder = (this.db.prepare(`SELECT MAX(order_index) AS maxOrder FROM ${table}`).get() as { maxOrder: number | null }).maxOrder ?? -1;

    const tx = this.db.transaction(() => {
      if (input.type === 'lyric') {
        this.db
          .prepare(SQL.insertLyrics2)
          .run(itemId, trimmedTitle, input.themeId ?? null, blankSlideMode, currentOrder + 1, now, now);
      } else {
        this.db
          .prepare(SQL.insertPresentations)
          .run(itemId, trimmedTitle, input.themeId ?? null, currentOrder + 1, now, now);
      }

      this.db
        .prepare(
          SQL.insertSlides
        )
        .run(
          slideId,
          input.type === 'presentation' ? itemId : null,
          input.type === 'lyric' ? itemId : null,
          input.type,
          theme?.width ?? DEFAULT_W,
          theme?.height ?? DEFAULT_H,
          theme?.background ? JSON.stringify(theme.background) : null,
          theme ? 'theme' : 'local',
          now,
          now,
        );

      const elements = theme
        ? applyThemeToElements(theme, [], slideId)
        : createDefaultThemeElements(input.type, slideId, now);

      for (const element of elements) {
        this.db
          .prepare(
            SQL.insertSlideElements
          )
          .run(
            element.id,
            slideId,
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
            now,
          );
      }

      if (input.playlistId) {
        this.insertPlaylistItemRow(input.playlistId, { type: input.type, id: itemId }, input.position);
      }
    });
    tx();

    const patchSpec: BuildPatchSpec = {
      upsertSlideIds: [slideId],
      upsertSlideElementIds: this.getSlideElementIdsBySlideIds([slideId]),
    };
    if (input.type === 'presentation') patchSpec.upsertPresentationIds = [itemId];
    else patchSpec.upsertLyricIds = [itemId];
    if (input.playlistId) {
      patchSpec.upsertPlaylistEntryIds = this.getPlaylistRows(input.playlistId).map((row) => row.id);
    }

    return { itemId, patch: this.buildPatch(patchSpec) };
  },

  duplicateItem(input: ItemDuplicateInput): ItemDuplicateResult {
    const table = ITEM_TABLE_BY_TYPE[input.type];
    const fkColumn = ITEM_OWNER_COLUMN_BY_TYPE[input.type];
    const now = nowIso();

    const source = this.db
      .prepare(`SELECT id, title, theme_id, ${input.type === 'lyric' ? 'blank_slide_mode' : "'none' AS blank_slide_mode"}, order_index FROM ${table} WHERE id = ?`)
      .get(input.id) as { id: string; title: string; theme_id: string | null; blank_slide_mode: string; order_index: number } | undefined;
    if (!source) throw new Error(`Item not found: ${input.id}`);

    let candidateTitle = `${source.title} Copy`;
    const titleLike = `${escapeLikePattern(`${source.title} Copy`)}%`;
    const existingTitles = new Set(
      (
        this.db.prepare(
          `SELECT title
           FROM ${table}
           WHERE title = ? COLLATE NOCASE
              OR title LIKE ? ESCAPE '\\' COLLATE NOCASE`
        ).all(source.title, titleLike) as Array<{ title: string }>
      ).map((row) => row.title.toLowerCase())
    );
    while (existingTitles.has(candidateTitle.toLowerCase())) {
      const match = candidateTitle.match(/^(.+?) Copy(?: (\d+))?$/);
      if (match) {
        const num = match[2] ? parseInt(match[2], 10) + 1 : 2;
        candidateTitle = `${match[1]} Copy ${num}`;
      } else {
        candidateTitle = `${candidateTitle} 2`;
      }
    }

    const sourceOrder = source.order_index;
    const sourceSlides = this.db
      .prepare(
        `SELECT id, kind, width, height, background_json, background_source, notes, order_index, tag_id
         FROM slides
         WHERE ${fkColumn} = ?
         ORDER BY order_index ASC`
      )
      .all(input.id) as Array<{
        id: string;
        kind: string;
        width: number;
        height: number;
        background_json: string | null;
        background_source: string | null;
        notes: string;
        order_index: number;
        tag_id: string | null;
      }>;

    const sourceElementsMap = this.getSourceElementRowsBySlideIds(sourceSlides.map((slide) => slide.id));

    const shiftedSiblings = this.db
      .prepare(`SELECT id FROM ${table} WHERE order_index >= ? AND id != ? ORDER BY order_index ASC`)
      .all(sourceOrder + 1, input.id) as Array<{ id: string }>;
    const shiftedSiblingIds = shiftedSiblings.map((row) => row.id);

    const newOwnerId = createId();
    const newSlideIds: Id[] = [];
    const newElementIds: Id[] = [];

    const tx = this.db.transaction(() => {
      this.db.prepare(`UPDATE ${table} SET order_index = order_index + 1, updated_at = ? WHERE order_index >= ?`).run(now, sourceOrder + 1);
      if (input.type === 'lyric') {
        this.db
          .prepare(SQL.insertLyrics2)
          .run(newOwnerId, candidateTitle, source.theme_id, source.blank_slide_mode, sourceOrder + 1, now, now);
      } else {
        this.db
          .prepare(SQL.insertPresentations)
          .run(newOwnerId, candidateTitle, source.theme_id, sourceOrder + 1, now, now);
      }

      // The source reads are batched above; the insert side stays
      // output-row proportional because each duplicated slide and element row
      // must be materialized once in the new item.
      for (const sourceSlide of sourceSlides) {
        const newSlideId = createId();
        newSlideIds.push(newSlideId);
        this.db
          .prepare(
            SQL.insertSlides2
          )
          .run(
            newSlideId,
            input.type === 'presentation' ? newOwnerId : null,
            input.type === 'lyric' ? newOwnerId : null,
            sourceSlide.kind,
            sourceSlide.width,
            sourceSlide.height,
            sourceSlide.background_json,
            sourceSlide.background_source ?? 'local',
            sourceSlide.notes,
            sourceSlide.order_index,
            sourceSlide.tag_id,
            now,
            now,
          );

        const sourceElements = sourceElementsMap.get(sourceSlide.id) ?? [];
        for (const sourceElement of sourceElements) {
          const elementId = createId();
          newElementIds.push(elementId);
          this.db
            .prepare(
              SQL.insertSlideElements
            )
            .run(
              elementId,
              newSlideId,
              sourceElement.type,
              sourceElement.x,
              sourceElement.y,
              sourceElement.width,
              sourceElement.height,
              sourceElement.rotation,
              sourceElement.opacity,
              sourceElement.z_index,
              sourceElement.layer,
              sourceElement.payload_json,
              sourceElement.source_theme_element_id,
              sourceElement.theme_override_keys_json,
              now,
              now,
            );
        }
      }
    });
    tx();

    const patchSpec: BuildPatchSpec = {
      upsertSlideIds: newSlideIds,
      upsertSlideElementIds: newElementIds,
    };
    if (input.type === 'presentation') patchSpec.upsertPresentationIds = [newOwnerId, ...shiftedSiblingIds];
    else patchSpec.upsertLyricIds = [newOwnerId, ...shiftedSiblingIds];

    return { itemId: newOwnerId, patch: this.buildPatch(patchSpec) };
  },

  movePresentation(id: Id, direction: 'up' | 'down'): SnapshotPatch {
    const touchedIds = this.moveItemOrder('presentations', id, direction);
    return touchedIds.length > 0 ? this.buildPatch({ upsertPresentationIds: touchedIds }) : this.buildPatch({});
  },

  moveLyric(id: Id, direction: 'up' | 'down'): SnapshotPatch {
    const touchedIds = this.moveItemOrder('lyrics', id, direction);
    return touchedIds.length > 0 ? this.buildPatch({ upsertLyricIds: touchedIds }) : this.buildPatch({});
  },

  deletePresentation(id: Id): SnapshotPatch {
    const deletedSlideIds = (this.db.prepare(SQL.selectIdFromSlidesByPresentationId).all(id) as Array<{ id: string }>).map((row) => row.id);
    const deletedSlideElementIds = this.getSlideElementIdsBySlideIds(deletedSlideIds);
    const { deletedIds: deletedPlaylistEntryIds, upsertIds: upsertPlaylistEntryIds } = this.cascadeDeleteItemPlaylistRows('presentation_id', id);

    const tx = this.db.transaction((presentationId: Id) => {
      this.db.prepare(SQL.deleteSlideElementsBySlideIdAndPresentationId).run(presentationId);
      this.db.prepare(SQL.deleteSlidesByPresentationId).run(presentationId);
      this.db.prepare(SQL.deletePresentationsById).run(presentationId);
    });
    tx(id);
    this.normalizeItemOrder('presentations');
    const remainingIds = (this.db.prepare(SQL.selectIdFromPresentations).all() as Array<{ id: string }>).map((row) => row.id);

    return this.buildPatch({
      upsertPresentationIds: remainingIds,
      deletedPresentationIds: [id],
      deletedSlideIds,
      deletedSlideElementIds,
      deletedPlaylistEntryIds,
      upsertPlaylistEntryIds,
    });
  },

  deleteLyric(id: Id): SnapshotPatch {
    const deletedSlideIds = (this.db.prepare(SQL.selectIdFromSlidesByLyricId).all(id) as Array<{ id: string }>).map((row) => row.id);
    const deletedSlideElementIds = this.getSlideElementIdsBySlideIds(deletedSlideIds);
    const { deletedIds: deletedPlaylistEntryIds, upsertIds: upsertPlaylistEntryIds } = this.cascadeDeleteItemPlaylistRows('lyric_id', id);

    const tx = this.db.transaction((lyricId: Id) => {
      this.db.prepare(SQL.deleteSlideElementsBySlideIdAndLyricId).run(lyricId);
      this.db.prepare(SQL.deleteSlidesByLyricId).run(lyricId);
      this.db.prepare(SQL.deleteLyricsById).run(lyricId);
    });
    tx(id);
    this.normalizeItemOrder('lyrics');
    const remainingIds = (this.db.prepare(SQL.selectIdFromLyrics).all() as Array<{ id: string }>).map((row) => row.id);

    return this.buildPatch({
      upsertLyricIds: remainingIds,
      deletedLyricIds: [id],
      deletedSlideIds,
      deletedSlideElementIds,
      deletedPlaylistEntryIds,
      upsertPlaylistEntryIds,
    });
  },

  renamePresentation(id: Id, title: string): SnapshotPatch {
    const result = this.db.prepare(SQL.updatePresentationsById).run(title, nowIso(), id);
    if (result.changes === 0) throw new Error(`Item not found: ${id}`);
    return this.buildPatch({ upsertPresentationIds: [id] });
  },

  renameLyric(id: Id, title: string): SnapshotPatch {
    const result = this.db.prepare(SQL.updateLyricsById).run(title, nowIso(), id);
    if (result.changes === 0) throw new Error(`Item not found: ${id}`);
    return this.buildPatch({ upsertLyricIds: [id] });
  },

  setLyricBlankSlides(input: LyricBlankSlidesUpdateInput): SnapshotPatch {
    const result = this.db
      .prepare(SQL.updateLyricsById2)
      .run(input.mode, nowIso(), input.lyricId);
    if (result.changes === 0) throw new Error(`Lyric not found: ${input.lyricId}`);
    return this.buildPatch({ upsertLyricIds: [input.lyricId] });
  },
});

export const itemsInternals = defineMethods<ItemsInternals>({
  newLyricsTextPayload() {
    return {
      text: 'Verse line one\nVerse line two',
      fontFamily: 'Avenir Next',
      fontSize: 72,
      color: '#FFFFFF',
      alignment: 'center' as const,
      verticalAlign: 'middle' as const,
      lineHeight: 1.2,
      caseTransform: 'none' as const,
      weight: '700',
      visible: true,
      locked: false,
      fillEnabled: false,
      fillColor: '#00000000',
      strokeEnabled: false,
      shadowEnabled: false,
    };
  },

  resolveItemOwnerRow(id: Id): ItemOwnerRow | null {
    const presentation = this.db.prepare(SQL.selectThemeIdFromPresentationsById).get(id) as { theme_id: string | null } | undefined;
    if (presentation) return { type: 'presentation', themeId: presentation.theme_id };

    const lyric = this.db.prepare(SQL.selectThemeIdFromLyricsById).get(id) as { theme_id: string | null } | undefined;
    if (lyric) return { type: 'lyric', themeId: lyric.theme_id };

    return null;
  },

  getPresentations(): Presentation[] {
    const rows = this.db
      .prepare(SQL.selectPresentations)
      .all() as Array<{ id: string; title: string; theme_id: string | null; order_index: number; created_at: string; updated_at: string }>;
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      themeId: row.theme_id,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getPresentationsByIds(ids: Id[]): Presentation[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT id, title, theme_id, order_index, created_at, updated_at FROM presentations WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC`)
        .all(...idChunk) as Array<{ id: string; title: string; theme_id: string | null; order_index: number; created_at: string; updated_at: string }>;
    }).sort((left, right) =>
      left.order_index - right.order_index
      || left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      themeId: row.theme_id,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getLyrics(): Lyric[] {
    const rows = this.db
      .prepare(SQL.selectLyrics)
      .all() as Array<{ id: string; title: string; theme_id: string | null; blank_slide_mode: Lyric['blankSlideMode']; order_index: number; created_at: string; updated_at: string }>;
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      themeId: row.theme_id,
      blankSlideMode: row.blank_slide_mode,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getLyricsByIds(ids: Id[]): Lyric[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at FROM lyrics WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC`)
        .all(...idChunk) as Array<{ id: string; title: string; theme_id: string | null; blank_slide_mode: Lyric['blankSlideMode']; order_index: number; created_at: string; updated_at: string }>;
    }).sort((left, right) =>
      left.order_index - right.order_index
      || left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      themeId: row.theme_id,
      blankSlideMode: row.blank_slide_mode,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  upsertPresentationRows(rows: readonly Presentation[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertPresentations
    );
    for (const row of rows) {
      upsert.run(row.id, row.title, row.themeId ?? null, row.order, row.createdAt, row.updatedAt);
    }
  },

  upsertLyricRows(rows: readonly Lyric[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertLyrics
    );
    for (const row of rows) {
      upsert.run(row.id, row.title, row.themeId ?? null, row.blankSlideMode ?? 'none', row.order, row.createdAt, row.updatedAt);
    }
  },
});
