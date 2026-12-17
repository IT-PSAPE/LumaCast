import { applyThemeToElements, createDefaultThemeElements, createLyricTextElement, resolveLinkedSlideElements } from '@lumacast/composition';
import type { Presentation, Lyric, PresentationTheme, SlideElement, TextElementPayload } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { ItemCreateInput, ItemCreateResult, LyricBlankSlidesUpdateInput, LyricSaveInput, LyricSaveResult, ItemDuplicateInput, ItemDuplicateResult, SnapshotPatch } from '@lumacast/protocol';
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
  selectLyricForSave: `SELECT id, title, theme_id, blank_slide_mode FROM lyrics WHERE id = ?`,
  selectSlideOrderByLyricId: `SELECT id, order_index FROM slides WHERE lyric_id = ?`,
  insertLyricSlide: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at)
    VALUES (?, NULL, ?, 'lyric', ?, ?, '', ?, ?, ?, ?, ?)`,
  updateLyricTitleAndBlankMode: `UPDATE lyrics SET title = ?, blank_slide_mode = ?, updated_at = ? WHERE id = ?`,
  updateSlideOrderIndex: `UPDATE slides SET order_index = ?, updated_at = ? WHERE id = ?`,
  updateSlideElementPayload: `UPDATE slide_elements SET payload_json = ?, updated_at = ? WHERE id = ?`,
} as const;

/** The title a lyric gets when it is saved without one. */
const DEFAULT_LYRIC_TITLE = 'New Lyric';

/**
 * Whether a text payload renders its rich body, so a plain `text` replacement
 * has to switch it back to plain to be what actually shows.
 */
function holdsRichText(payload: TextElementPayload): boolean {
  return payload.format === 'rich' || payload.richBody !== undefined;
}

/** The payload with its plain text replaced; rich content is dropped so the new text wins. */
function withLyricText(payload: TextElementPayload, text: string): TextElementPayload {
  if (!holdsRichText(payload)) return { ...payload, text };
  const { richBody: _richBody, ...rest } = payload;
  void _richBody;
  return { ...rest, text, format: 'plain' };
}

/** Carry authored text across a theme change without importing the new theme's rich body. */
function withAuthoredLyricText(payload: TextElementPayload, source?: TextElementPayload): TextElementPayload {
  const { text: _text, format: _format, richBody: _richBody, ...style } = payload;
  void _text;
  void _format;
  void _richBody;
  return {
    ...style,
    text: source?.text ?? '',
    // Missing format means plain text. Stamp it so the new theme cannot
    // supply its own rich format when the linked element is resolved.
    format: source?.format === 'rich' && source.richBody !== undefined ? 'rich' : 'plain',
    ...(source?.richBody !== undefined ? { richBody: source.richBody } : {}),
  };
}

/** The lyric text of a slide is its first top-level text element. */
function findLyricTextElement(elements: readonly SlideElement[]): SlideElement | null {
  return elements.find((element) => element.type === 'text') ?? null;
}

/** Unlinked elements use the same layer order as the editor's slide view. */
function orderedLocalLyricElements(elements: SlideElement[]): SlideElement[] {
  const layerOrder = { background: 0, media: 1, content: 2 };
  return [...elements].sort((left, right) => layerOrder[left.layer] - layerOrder[right.layer] || left.zIndex - right.zIndex);
}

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
  saveLyric(input: LyricSaveInput): LyricSaveResult;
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

  saveLyric(input: LyricSaveInput): LyricSaveResult {
    const title = (input.title ?? '').trim() || DEFAULT_LYRIC_TITLE;
    const requestedThemeId = input.themeId ?? null;
    const now = nowIso();
    const insertElement = this.db.prepare(SQL.insertSlideElements);

    const tx = this.db.transaction((): LyricSaveResult => {
      const existing = input.lyricId
        ? this.db.prepare(SQL.selectLyricForSave).get(input.lyricId) as { id: string; title: string; theme_id: string | null; blank_slide_mode: string } | undefined
        : undefined;
      if (input.lyricId && !existing) throw new Error(`Lyric not found: ${input.lyricId}`);
      const lyricId: Id = existing?.id ?? createId();
      const themeChanged = existing ? (existing.theme_id ?? null) !== requestedThemeId : false;

      // The theme the slides resolve against once this save is done.
      const theme = requestedThemeId ? this.getThemeRowById(THEME_TABLE_BY_TYPE.lyric, requestedThemeId) : null;
      if (requestedThemeId && !theme && (!existing || themeChanged)) throw new Error(`Theme not found: ${requestedThemeId}`);

      if (!existing && input.playlistId) {
        const playlistExists = this.db.prepare(SQL.selectIdFromPlaylistsById).get(input.playlistId);
        if (!playlistExists) throw new Error(`Playlist not found: ${input.playlistId}`);
      }

      // Every given id must be a stored slide of this lyric, used once.
      const storedOrder = new Map<Id, number>();
      if (existing) {
        for (const row of this.db.prepare(SQL.selectSlideOrderByLyricId).all(lyricId) as Array<{ id: string; order_index: number }>) {
          storedOrder.set(row.id, row.order_index);
        }
      }
      const keptIds = new Set<Id>();
      for (const slide of input.slides) {
        if (!slide.id && slide.text === undefined) throw new Error('Text is required for a new lyric slide');
        if (slide.textElementId && (!slide.id || slide.text === undefined || themeChanged)) {
          throw new Error('A lyric text element id requires a retained slide, text and an unchanged theme');
        }
        if (!slide.id) continue;
        if (!storedOrder.has(slide.id)) throw new Error(`Slide ${slide.id} does not belong to lyric ${lyricId}`);
        if (keptIds.has(slide.id)) throw new Error(`Slide listed more than once: ${slide.id}`);
        keptIds.add(slide.id);
      }

      const touchedSlideIds = new Set<Id>();
      const touchedElementIds = new Set<Id>();
      const deletedElementIds = new Set<Id>();

      if (!existing) {
        const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfLyrics).get() as { maxOrder: number | null }).maxOrder ?? -1;
        this.db
          .prepare(SQL.insertLyrics2)
          .run(lyricId, title, requestedThemeId, input.blankSlideMode, currentOrder + 1, now, now);
      }

      // Removals first so the theme change below has less to rewrite.
      const removedIds = [...storedOrder.keys()].filter((id) => !keptIds.has(id));
      for (const id of this.getSlideElementIdsBySlideIds(removedIds)) deletedElementIds.add(id);
      this.deleteRowsByColumn('slide_elements', 'slide_id', removedIds);
      this.deleteRowsByIds('slides', removedIds);

      // Applying a theme materializes new rows. Capture the resolved authored text
      // first, including text inherited from a theme element with no stored row.
      const previousTextBySlideId = new Map<Id, Array<{ element: SlideElement; stored: boolean }>>();
      const previousTextIdBySlideId = new Map<Id, Id>();
      if (existing && themeChanged) {
        const previousTheme = existing.theme_id
          ? this.getThemeRowById(THEME_TABLE_BY_TYPE.lyric, existing.theme_id)
          : null;
        const previousElements = this.getPersistedSlideElementsBySlideIds([...keptIds], 'saveLyric');
        for (const slideId of keptIds) {
          const persisted = previousElements.get(slideId) ?? [];
          const resolved = previousTheme ? resolveLinkedSlideElements(previousTheme, slideId, persisted) : orderedLocalLyricElements(persisted);
          const textElements = resolved.filter((element) => element.type === 'text');
          if (textElements[0]) previousTextIdBySlideId.set(slideId, textElements[0].id);
          if (!requestedThemeId) continue;
          const storedIds = new Set(persisted.map((element) => element.id));
          previousTextBySlideId.set(slideId, textElements.map((element) => ({ element, stored: storedIds.has(element.id) })));
        }
      }

      if (existing) {
        if (themeChanged) {
          const themePatch = requestedThemeId
            ? this.applyThemeToItem(requestedThemeId, { type: 'lyric', id: lyricId })
            : this.detachThemeFromItem({ type: 'lyric', id: lyricId });
          for (const id of themePatch.deletes.slideElements ?? []) deletedElementIds.add(id);
          for (const id of keptIds) touchedSlideIds.add(id);
        }
        if (existing.title !== title || existing.blank_slide_mode !== input.blankSlideMode) {
          this.db.prepare(SQL.updateLyricTitleAndBlankMode).run(title, input.blankSlideMode, now, lyricId);
        }
      }

      // Text of the kept slides, read once after the theme change.
      const persistedBySlideId = this.getPersistedSlideElementsBySlideIds([...keptIds], 'saveLyric');
      const insertLyricSlide = this.db.prepare(SQL.insertLyricSlide);
      const setOrder = this.db.prepare(SQL.updateSlideOrderIndex);
      const setPayload = this.db.prepare(SQL.updateSlideElementPayload);

      const insertElementRow = (element: SlideElement): void => {
        insertElement.run(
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
          now,
        );
        touchedElementIds.add(element.id);
      };

      const finalSlideIds: Id[] = [];
      input.slides.forEach((slide, index) => {
        const text = slide.text;
        if (slide.id) {
          finalSlideIds.push(slide.id);
          if (storedOrder.get(slide.id) !== index) {
            setOrder.run(index, now, slide.id);
            touchedSlideIds.add(slide.id);
          }
          const persisted = persistedBySlideId.get(slide.id) ?? [];
          let resolved = theme ? resolveLinkedSlideElements(theme, slide.id, persisted) : orderedLocalLyricElements(persisted);
          const previousText = previousTextBySlideId.get(slide.id);
          if (previousText) {
            const targets = resolved.filter((element) => element.type === 'text');
            for (const [textIndex, target] of targets.entries()) {
              const source = previousText[textIndex];
              // The first text box holds the lyric, including an empty lyric.
              if (!source && textIndex > 0) continue;
              const stored = persisted.find((element) => element.id === target.id);
              if (!stored) continue;
              const payload = withAuthoredLyricText(stored.payload as TextElementPayload, source?.element.payload as TextElementPayload | undefined);
              setPayload.run(JSON.stringify(payload), now, stored.id);
              stored.payload = payload;
              touchedElementIds.add(stored.id);
            }
            // Preserve unmatched authored text as local elements. Unstored theme
            // elements are defaults and need no copy, except the primary lyric.
            const hasContent = (element: SlideElement): boolean => {
              const payload = element.payload as TextElementPayload;
              return Boolean(payload.text || payload.richBody || payload.format === 'rich');
            };
            const unmatched = previousText.slice(targets.length).filter((source, offset) => {
              const textIndex = targets.length + offset;
              return (source.stored || textIndex === 0) && hasContent(source.element);
            });
            // An empty primary box still identifies the lyric when other text
            // survives. Keep it ahead of the remaining local boxes.
            if (targets.length === 0 && unmatched.length > 0 && previousText[0] && unmatched[0] !== previousText[0]) {
              unmatched.unshift(previousText[0]);
            }
            const topContentIndex = Math.max(-1, ...persisted.filter((element) => element.layer === 'content').map((element) => element.zIndex));
            for (const [offset, source] of unmatched.entries()) {
              const local: SlideElement = {
                ...source.element,
                layer: 'content',
                zIndex: topContentIndex + offset + 1,
                sourceThemeElementId: null,
                themeOverrideKeys: null,
                createdAt: now,
                updatedAt: now,
              };
              insertElementRow(local);
              persisted.push(local);
            }
            if (theme) resolved = resolveLinkedSlideElements(theme, slide.id, persisted);
          }
          if (text === undefined) return;
          const targetId = slide.textElementId ?? (themeChanged && !requestedThemeId ? previousTextIdBySlideId.get(slide.id) : undefined);
          const textElement = targetId
            ? resolved.find((element) => element.id === targetId && element.type === 'text') ?? null
            : findLyricTextElement(resolved);
          if (targetId && !textElement) throw new Error(`Lyric text element not found on slide ${slide.id}: ${targetId}`);
          if (!textElement) {
            if (text.length > 0) insertElementRow(createLyricTextElement(slide.id, text, now));
            return;
          }
          const currentPayload = textElement.payload as TextElementPayload;
          if (String(currentPayload.text ?? '') === text) return;
          const stored = persisted.find((element) => element.id === textElement.id);
          if (stored) {
            setPayload.run(JSON.stringify(withLyricText(stored.payload as TextElementPayload, text)), now, stored.id);
            touchedElementIds.add(stored.id);
            return;
          }
          // Still inherited from the theme: store the row under its derived id.
          insertElementRow({
            ...textElement,
            payload: withLyricText(currentPayload, text),
            themeOverrideKeys: null,
            createdAt: now,
            updatedAt: now,
          });
          return;
        }

        if (text === undefined) throw new Error('Text is required for a new lyric slide');
        const slideId = createId();
        finalSlideIds.push(slideId);
        touchedSlideIds.add(slideId);
        insertLyricSlide.run(
          slideId,
          lyricId,
          theme?.width ?? DEFAULT_W,
          theme?.height ?? DEFAULT_H,
          theme?.background ? JSON.stringify(theme.background) : null,
          theme ? 'theme' : 'local',
          index,
          now,
          now,
        );
        const elements = theme ? applyThemeToElements(theme, [], slideId) : [];
        const textElement = findLyricTextElement(elements);
        if (textElement) {
          textElement.payload = withLyricText(textElement.payload as TextElementPayload, text);
        } else if (!theme || text.length > 0) {
          elements.push(createLyricTextElement(slideId, text, now));
        }
        for (const element of elements) insertElementRow(element);
      });

      let playlistEntryIds: Id[] | undefined;
      if (!existing && input.playlistId) {
        this.insertPlaylistItemRow(input.playlistId, { type: 'lyric', id: lyricId }, input.position);
        playlistEntryIds = this.getPlaylistRows(input.playlistId).map((row) => row.id);
      }

      // A theme change rewrites every element of the kept slides.
      const upsertElementIds = themeChanged
        ? this.getSlideElementIdsBySlideIds(finalSlideIds)
        : [...touchedElementIds];
      const upsertElementIdSet = new Set(upsertElementIds);
      const patchSpec: BuildPatchSpec = {
        upsertLyricIds: [lyricId],
        upsertSlideIds: [...touchedSlideIds],
        upsertSlideElementIds: upsertElementIds,
        deletedSlideIds: removedIds,
        deletedSlideElementIds: [...deletedElementIds].filter((id) => !upsertElementIdSet.has(id)),
      };
      if (playlistEntryIds) patchSpec.upsertPlaylistEntryIds = playlistEntryIds;
      // Built inside the transaction so a failure here rolls the save back.
      return { itemId: lyricId, patch: this.buildPatch(patchSpec) };
    });
    return tx();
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
