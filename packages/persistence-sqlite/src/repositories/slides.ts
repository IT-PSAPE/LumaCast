import { applyThemeToElements } from '@lumacast/composition';
import type { Slide, SlideKind, SlideBackground, SlideBackgroundSource, SlideElement, GroupElementPayload } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeSlideBackgroundJson, decodeSlideElementPayloadJson, decodeThemeOverrideKeys } from '@lumacast/protocol';
import type { SlideBackgroundUpdateInput, SlideCreateInput, SlideNotesUpdateInput, SlideOrderUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, THEME_TABLE_BY_TYPE, ITEM_OWNER_COLUMN_BY_TYPE, chunkValues, persistedContext, encodeOverrideKeysColumn } from './support';
import type { ContainerKind, ItemOwnerRow } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertSlideElements: `INSERT INTO slide_elements
    (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectPresentationIdAndLyricIdFromSlidesById: `SELECT presentation_id, lyric_id FROM slides WHERE id = ?`,
  deleteSlideElementsBySlideId: `DELETE FROM slide_elements WHERE slide_id = ?`,
  deleteSlidesById: `DELETE FROM slides WHERE id = ?`,
  updateSlidesById: `UPDATE slides SET notes = ?, updated_at = ? WHERE id = ?`,
  updateSlidesById2: `UPDATE slides SET background_json = ?, background_source = ?, updated_at = ? WHERE id = ?`,
  updatePresentationThemesById: `UPDATE presentation_themes SET updated_at = ? WHERE id = ?`,
  updateLyricThemesById: `UPDATE lyric_themes SET updated_at = ? WHERE id = ?`,
  updateOverlayThemesById: `UPDATE overlay_themes SET updated_at = ? WHERE id = ?`,
  updateOverlaysById: `UPDATE overlays SET updated_at = ? WHERE id = ?`,
  updateStagesById: `UPDATE stages SET updated_at = ? WHERE id = ?`,
  selectSlidesById: `SELECT id, presentation_id, lyric_id, width, height, notes, background_json, background_source, order_index, tag_id FROM slides WHERE id = ?`,
  selectSlideElementsBySlideId: `SELECT type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json
    FROM slide_elements WHERE slide_id = ? ORDER BY layer ASC, z_index ASC, created_at ASC`,
  insertSlides2: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, tag_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectSlidesById2: `SELECT id, presentation_id, lyric_id FROM slides WHERE id = ?`,
  updateSlidesById3: `UPDATE slides SET order_index = ?, updated_at = ? WHERE id = ?`,
  selectSlidesByPresentationIdAndLyricId: `SELECT s.id, s.presentation_id, s.lyric_id, s.kind, s.width, s.height, s.notes, s.background_json, s.background_source, s.order_index, s.tag_id, s.created_at, s.updated_at,
           COALESCE(p.order_index, l.order_index) AS content_order
    FROM slides s
    LEFT JOIN presentations p ON p.id = s.presentation_id
    LEFT JOIN lyrics l ON l.id = s.lyric_id
    WHERE s.presentation_id IS NOT NULL OR s.lyric_id IS NOT NULL
    ORDER BY content_order ASC, s.order_index ASC`,
  selectSlideElementsByPresentationIdAndLyricId: `SELECT se.id, se.slide_id, se.type, se.x, se.y, se.width, se.height, se.rotation, se.opacity, se.z_index, se.layer, se.payload_json, se.source_theme_element_id, se.theme_override_keys_json, se.created_at, se.updated_at
    FROM slide_elements se
    JOIN slides s ON s.id = se.slide_id
    LEFT JOIN presentations p ON p.id = s.presentation_id
    LEFT JOIN lyrics l ON l.id = s.lyric_id
    WHERE s.presentation_id IS NOT NULL OR s.lyric_id IS NOT NULL
    ORDER BY COALESCE(p.order_index, l.order_index) ASC, s.order_index ASC, se.layer ASC, se.z_index ASC`,
  insertSlides3: `INSERT INTO slides (id, presentation_id, lyric_id, presentation_theme_id, lyric_theme_id, overlay_theme_id, overlay_id, stage_id, kind, width, height, notes, order_index, created_at, updated_at)
    VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?, ?)`,
  updateSlidesById4: `UPDATE slides SET width = ?, height = ?, updated_at = ? WHERE id = ?`,
  selectBackgroundJsonFromSlidesById: `SELECT background_json FROM slides WHERE id = ?`,
  selectSlideElementsBySlideId2: `SELECT id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at
    FROM slide_elements
    WHERE slide_id = ?
    ORDER BY layer ASC, z_index ASC, created_at ASC`,
  selectSlidesById3: `SELECT presentation_theme_id, lyric_theme_id, overlay_theme_id, overlay_id, stage_id FROM slides WHERE id = ?`,
  upsertSlides: `INSERT INTO slides
     (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, tag_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      presentation_id = excluded.presentation_id,
      lyric_id = excluded.lyric_id,
      kind = excluded.kind,
      width = excluded.width,
      height = excluded.height,
      notes = excluded.notes,
      background_json = excluded.background_json,
      background_source = excluded.background_source,
      order_index = excluded.order_index,
      tag_id = excluded.tag_id,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertSlideElements: `INSERT INTO slide_elements
     (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      slide_id = excluded.slide_id,
      type = excluded.type,
      x = excluded.x,
      y = excluded.y,
      width = excluded.width,
      height = excluded.height,
      rotation = excluded.rotation,
      opacity = excluded.opacity,
      z_index = excluded.z_index,
      layer = excluded.layer,
      payload_json = excluded.payload_json,
      source_theme_element_id = excluded.source_theme_element_id,
      theme_override_keys_json = excluded.theme_override_keys_json,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertSlides2: `INSERT INTO slides
     (id, presentation_id, lyric_id, presentation_theme_id, lyric_theme_id, overlay_theme_id, overlay_id, stage_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at)
    VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      presentation_theme_id = excluded.presentation_theme_id,
      lyric_theme_id = excluded.lyric_theme_id,
      overlay_theme_id = excluded.overlay_theme_id,
      overlay_id = excluded.overlay_id,
      stage_id = excluded.stage_id,
      kind = excluded.kind,
      width = excluded.width,
      height = excluded.height,
      notes = excluded.notes,
      background_json = excluded.background_json,
      background_source = excluded.background_source,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

/**
 * Decodes `slide_elements.theme_override_keys_json` (JSON array text or NULL).
 * Invalid stored keys normalize away; a column that normalizes to nothing
 * yields null, never raw metadata.
 */
function decodeOverrideKeysColumn(json: string | null, rowId: string, operation: string): string[] | null {
  if (json === null || json === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(`Invalid theme override JSON for slide element ${rowId} during ${operation}`);
  }
  const decoded = decodeThemeOverrideKeys(parsed, persistedContext(operation, `slide_elements.${rowId}.theme_override_keys_json`));
  return decoded ?? null;
}

interface ContentSlideRow {
  id: string;
  presentation_id: string | null;
  lyric_id: string | null;
  kind: SlideKind;
  width: number;
  height: number;
  notes: string;
  background_json: string | null;
  background_source: string | null;
  order_index: number;
  tag_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SlidesApi {
  createSlide(input: SlideCreateInput): SnapshotPatch;
  deleteSlide(slideId: Id): SnapshotPatch;
  updateSlideNotes(input: SlideNotesUpdateInput): SnapshotPatch;
  updateSlideBackground(input: SlideBackgroundUpdateInput): SnapshotPatch;
  duplicateSlide(slideId: Id): SnapshotPatch;
  setSlideOrder(input: SlideOrderUpdateInput): SnapshotPatch;
}

export interface SlidesInternals {
  inferLayer(type: string): 'background' | 'media' | 'content';
  resolveSlideOwnerInput(input: SlideCreateInput): (ItemOwnerRow & { id: Id }) | null;
  getSlides(): Slide[];
  getSlidesByIds(ids: Id[]): Slide[];
  mapContentSlideRow(row: ContentSlideRow, operation: string): Slide;
  getSlideElements(): SlideElement[];
  getSlideElementsByIds(ids: Id[]): SlideElement[];
  createContainerSlide(
      slideId: Id,
      kind: ContainerKind,
      parentId: Id,
      width: number,
      height: number,
      now: string,
    ): void;
  updateContainerSlideGeometry(slideId: Id, width: number, height: number, now: string): void;
  replaceContainerElements(slideId: Id, elements: SlideElement[], now: string): void;
  normalizeContainerElementOwnership(elements: SlideElement[], slideId: Id): SlideElement[];
  deleteContainerSlide(slideId: Id): void;
  getSlideBackgroundBySlideId(slideId: Id): SlideBackground | null;
  getSlideBackgroundsBySlideIds(slideIds: readonly Id[], operation: string): Map<Id, SlideBackground | null>;
  getSlideElementsBySlideId(slideId: Id): SlideElement[];
  getSlideElementsBySlideIdsMap(slideIds: readonly Id[], operation: string): Map<Id, SlideElement[]>;
  getPersistedSlideElementsBySlideIds(slideIds: readonly Id[], operation: string): Map<Id, SlideElement[]>;
  getSourceElementRowsBySlideIds(slideIds: readonly string[]): Map<string, Array<{
      type: string;
      x: number; y: number; width: number; height: number;
      rotation: number; opacity: number; z_index: number;
      layer: string; payload_json: string;
      source_theme_element_id: string | null;
      theme_override_keys_json: string | null;
    }>>;
  getSlideRowsByOwnerIds(
      ownerColumn: 'presentation_id' | 'lyric_id',
      ownerIds: readonly Id[],
    ): Map<Id, Array<{ id: string; background_source: string | null }>>;
  getSlideIdsForOwner(ownerColumn: 'presentation_id' | 'lyric_id', ownerId: Id): Id[];
  getSlideElementIdsBySlideIds(slideIds: Id[]): Id[];
  getSlideContainerOwner(slideId: Id): { kind: ContainerKind; id: Id } | null;
  insertSlideElementsRows(elements: readonly SlideElement[], now: string): void;
  upsertSlideRows(rows: readonly Slide[] | undefined): void;
  upsertSlideElementRows(rows: readonly SlideElement[] | undefined): void;
  upsertContainerSlide(
      slideId: Id,
      kind: ContainerKind,
      parentId: Id,
      width: number,
      height: number,
      background: SlideBackground | null,
      createdAt: string,
      updatedAt: string,
    ): void;
}

export const slidesApi = defineMethods<SlidesApi>({
  createSlide(input: SlideCreateInput): SnapshotPatch {
    const owner = this.resolveSlideOwnerInput(input);
    if (!owner) return this.buildPatch({});

    const now = nowIso();
    const slideId = createId();
    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[owner.type];
    const currentOrder = (this.db.prepare(`SELECT MAX(order_index) AS maxOrder FROM slides WHERE ${ownerColumn} = ?`).get(owner.id) as { maxOrder: number | null }).maxOrder ?? -1;
    const theme = owner.themeId ? this.getThemeRowById(THEME_TABLE_BY_TYPE[owner.type], owner.themeId) : null;
    const insertElement = this.db.prepare(
      SQL.insertSlideElements
    );

    this.db
      .prepare(
        SQL.insertSlides
      )
      .run(
        slideId,
        owner.type === 'presentation' ? owner.id : null,
        owner.type === 'lyric' ? owner.id : null,
        owner.type,
        input.width ?? DEFAULT_W,
        input.height ?? DEFAULT_H,
        '',
        theme?.background ? JSON.stringify(theme.background) : null,
        theme ? 'theme' : 'local',
        currentOrder + 1,
        now,
        now
      );

    const initialElements: SlideElement[] = theme
      ? applyThemeToElements(theme, [], slideId)
      : owner.type === 'lyric'
        ? [{
          id: createId(),
          slideId,
          type: 'text' as const,
          x: 180,
          y: 860,
          width: 1560,
          height: 170,
          rotation: 0,
          opacity: 1,
          zIndex: 20,
          layer: 'content' as const,
          payload: this.newLyricsTextPayload(),
          createdAt: now,
          updatedAt: now,
        }]
        : [];

    for (const element of initialElements) {
      insertElement.run(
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
        now,
        now,
      );
    }

    return this.buildPatch({
      upsertSlideIds: [slideId],
      upsertSlideElementIds: initialElements.map((element) => element.id),
    });
  },

  deleteSlide(slideId: Id): SnapshotPatch {
    const slide = this.db
      .prepare(SQL.selectPresentationIdAndLyricIdFromSlidesById)
      .get(slideId) as { presentation_id: string | null; lyric_id: string | null } | undefined;

    if (!slide) return this.buildPatch({});

    const ownerColumn = slide.presentation_id ? 'presentation_id' : 'lyric_id';
    const ownerId = slide.presentation_id ?? slide.lyric_id;
    if (!ownerId) return this.buildPatch({});
    const deletedElementIds = this.getSlideElementIdsBySlideIds([slideId]);

    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.deleteSlideElementsBySlideId).run(slideId);
      this.db.prepare(SQL.deleteSlidesById).run(slideId);
      this.normalizeSlideOrder(ownerColumn, ownerId);
    });

    tx();
    return this.buildPatch({
      upsertSlideIds: this.getSlideIdsForOwner(ownerColumn, ownerId),
      deletedSlideIds: [slideId],
      deletedSlideElementIds: deletedElementIds,
    });
  },

  updateSlideNotes(input: SlideNotesUpdateInput): SnapshotPatch {
    const now = nowIso();
    this.db
      .prepare(SQL.updateSlidesById)
      .run(input.notes, now, input.slideId);
    return this.buildPatch({ upsertSlideIds: [input.slideId] });
  },

  updateSlideBackground(input: SlideBackgroundUpdateInput): SnapshotPatch {
    const now = nowIso();
    const container = this.getSlideContainerOwner(input.slideId);
    const backgroundSource = container ? 'theme' : 'local';

    this.db
      .prepare(SQL.updateSlidesById2)
      .run(input.background ? JSON.stringify(input.background) : null, backgroundSource, now, input.slideId);

    if (!container) return this.buildPatch({ upsertSlideIds: [input.slideId] });

    switch (container.kind) {
      case 'presentationTheme':
        this.db.prepare(SQL.updatePresentationThemesById).run(now, container.id);
        return this.buildPatch({ upsertPresentationThemeIds: [container.id] });
      case 'lyricTheme':
        this.db.prepare(SQL.updateLyricThemesById).run(now, container.id);
        return this.buildPatch({ upsertLyricThemeIds: [container.id] });
      case 'overlayTheme':
        this.db.prepare(SQL.updateOverlayThemesById).run(now, container.id);
        return this.buildPatch({ upsertOverlayThemeIds: [container.id] });
      case 'overlay':
        this.db.prepare(SQL.updateOverlaysById).run(now, container.id);
        return this.buildPatch({ upsertOverlayIds: [container.id] });
      case 'stage':
        this.db.prepare(SQL.updateStagesById).run(now, container.id);
        return this.buildPatch({ upsertStageIds: [container.id] });
    }
  },

  duplicateSlide(slideId: Id): SnapshotPatch {
    const original = this.db
      .prepare(SQL.selectSlidesById)
      .get(slideId) as {
        id: string;
        presentation_id: string | null;
        lyric_id: string | null;
        width: number;
        height: number;
        notes: string | null;
        background_json: string | null;
        background_source: string | null;
        order_index: number;
        tag_id: string | null;
      } | undefined;
    if (!original) return this.buildPatch({});

    const ownerColumn = original.presentation_id !== null ? 'presentation_id' : 'lyric_id';
    const ownerValue = original.presentation_id ?? original.lyric_id;
    if (!ownerValue) return this.buildPatch({});

    const now = nowIso();
    const newSlideId = createId();
    const insertOrder = original.order_index + 1;

    const elements = this.db
      .prepare(
        SQL.selectSlideElementsBySlideId
      )
      .all(slideId) as Array<{
        type: SlideElement['type'];
        x: number; y: number; width: number; height: number;
        rotation: number; opacity: number; z_index: number;
        layer: SlideElement['layer']; payload_json: string;
        source_theme_element_id: string | null;
        theme_override_keys_json: string | null;
      }>;
    const shiftOrder = this.db.prepare(
      `UPDATE slides SET order_index = order_index + 1, updated_at = ? WHERE ${ownerColumn} = ? AND order_index >= ?`
    );
    const insertSlide = this.db.prepare(
      SQL.insertSlides2
    );
    const insertElement = this.db.prepare(
      SQL.insertSlideElements
    );

    const newElementIds: Id[] = [];
    const tx = this.db.transaction(() => {
      shiftOrder.run(now, ownerValue, insertOrder);
      insertSlide.run(
        newSlideId,
        original.presentation_id,
        original.lyric_id,
        original.presentation_id ? 'presentation' : 'lyric',
        original.width,
        original.height,
        original.notes ?? '',
        original.background_json,
        original.background_source ?? 'local',
        insertOrder,
        original.tag_id,
        now,
        now,
      );
      for (const el of elements) {
        const elementId = createId();
        newElementIds.push(elementId);
        insertElement.run(
          elementId,
          newSlideId,
          el.type,
          el.x, el.y, el.width, el.height,
          el.rotation, el.opacity, el.z_index, el.layer,
          el.payload_json,
          el.source_theme_element_id,
          el.theme_override_keys_json,
          now, now,
        );
      }
    });
    tx();

    return this.buildPatch({
      upsertSlideIds: this.getSlideIdsForOwner(ownerColumn, ownerValue),
      upsertSlideElementIds: newElementIds,
    });
  },

  setSlideOrder(input: SlideOrderUpdateInput): SnapshotPatch {
    const now = nowIso();

    const slide = this.db
      .prepare(SQL.selectSlidesById2)
      .get(input.slideId) as { id: string; presentation_id: string | null; lyric_id: string | null } | undefined;

    if (!slide) return this.buildPatch({});

    const ownerColumn = slide.presentation_id !== null ? 'presentation_id' : 'lyric_id';
    const ownerId = slide.presentation_id ?? slide.lyric_id;

    if (!ownerId) return this.buildPatch({});

    const siblings = this.db
      .prepare(`SELECT id, order_index FROM slides WHERE ${ownerColumn} = ? ORDER BY order_index ASC`)
      .all(ownerId) as { id: string; order_index: number }[];

    const currentIndex = siblings.findIndex(s => s.id === input.slideId);
    if (currentIndex === -1) return this.buildPatch({});

    const maxOrder = siblings.length - 1;
    const targetOrder = Math.max(0, Math.min(input.newOrder, maxOrder));

    if (currentIndex === targetOrder) return this.buildPatch({});

    const reordered = siblings.filter((_, i) => i !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const tx = this.db.transaction(() => {
      reordered.forEach((sibling, index) => {
        this.db
          .prepare(SQL.updateSlidesById3)
          .run(index, now, sibling.id);
      });
    });

    tx();
    return this.buildPatch({ upsertSlideIds: reordered.map((sibling) => sibling.id) });
  },
});

export const slidesInternals = defineMethods<SlidesInternals>({
  inferLayer(type: string): 'background' | 'media' | 'content' {
    if (type === 'shape') return 'background';
    if (type === 'image' || type === 'video') return 'media';
    return 'content';
  },

  resolveSlideOwnerInput(input: SlideCreateInput): (ItemOwnerRow & { id: Id }) | null {
    const providedIds = [input.presentationId, input.lyricId].filter(Boolean);
    if (providedIds.length !== 1) return null;
    const ownerId = input.presentationId ?? input.lyricId ?? null;
    if (!ownerId) return null;

    const owner = this.resolveItemOwnerRow(ownerId);
    if (!owner) return null;

    if (owner.type === 'presentation' && input.presentationId) return { ...owner, id: input.presentationId };
    if (owner.type === 'lyric' && input.lyricId) return { ...owner, id: input.lyricId };
    return null;
  },

  // Content slides only (presentation/lyric owned). Theme, overlay, and
  // stage container slides surface through their owning container.
  getSlides(): Slide[] {
    const rows = this.db
      .prepare(
        SQL.selectSlidesByPresentationIdAndLyricId
      )
      .all() as Array<{
        id: string;
        presentation_id: string | null;
        lyric_id: string | null;
        kind: SlideKind;
        width: number;
        height: number;
        notes: string;
        background_json: string | null;
        background_source: string | null;
        order_index: number;
        tag_id: string | null;
        created_at: string;
        updated_at: string;
      }>;

    return rows.map((row) => this.mapContentSlideRow(row, 'getSlides'));
  },

  getSlidesByIds(ids: Id[]): Slide[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT s.id, s.presentation_id, s.lyric_id, s.kind, s.width, s.height, s.notes, s.background_json, s.background_source, s.order_index, s.tag_id, s.created_at, s.updated_at,
                  COALESCE(p.order_index, l.order_index) AS content_order
           FROM slides s
           LEFT JOIN presentations p ON p.id = s.presentation_id
           LEFT JOIN lyrics l ON l.id = s.lyric_id
           WHERE s.id IN (${placeholders}) AND (s.presentation_id IS NOT NULL OR s.lyric_id IS NOT NULL)
           ORDER BY content_order ASC, s.order_index ASC`
        )
        .all(...idChunk) as Array<ContentSlideRow & { content_order: number | null }>;
    }).sort((left, right) =>
      (left.content_order ?? 0) - (right.content_order ?? 0)
      || left.order_index - right.order_index
      || left.id.localeCompare(right.id)
    );

    return rows.map((row) => this.mapContentSlideRow(row, 'getSlidesByIds'));
  },

  mapContentSlideRow(row: ContentSlideRow, operation: string): Slide {
    return {
      id: row.id,
      presentationId: row.presentation_id,
      lyricId: row.lyric_id,
      presentationThemeId: null,
      lyricThemeId: null,
      overlayThemeId: null,
      overlayId: null,
      stageId: null,
      kind: row.kind,
      width: row.width,
      height: row.height,
      notes: row.notes,
      background: row.background_json ? decodeSlideBackgroundJson(row.background_json, persistedContext(operation, `slides.${row.id}.background_json`)) : null,
      backgroundSource: (row.background_source ?? 'local') as SlideBackgroundSource,
      order: row.order_index,
      tagId: row.tag_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  },

  // Scoped to item-owned slides, matching `getSlides()` exactly.
  getSlideElements(): SlideElement[] {
    const rows = this.db
      .prepare(
        SQL.selectSlideElementsByPresentationIdAndLyricId
      )
      .all() as Array<{
      id: string;
      slide_id: string;
      type: SlideElement['type'];
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
      opacity: number;
      z_index: number;
      layer: SlideElement['layer'];
      payload_json: string;
      source_theme_element_id: string | null;
      theme_override_keys_json: string | null;
      created_at: string;
      updated_at: string;
      content_order?: number | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      slideId: row.slide_id,
      type: row.type,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      rotation: row.rotation,
      opacity: row.opacity,
      zIndex: row.z_index,
      layer: row.layer,
      payload: decodeSlideElementPayloadJson(row.payload_json, row.type, persistedContext('getSlideElements', `slide_elements.${row.id}.payload_json`)),
      sourceThemeElementId: row.source_theme_element_id,
      themeOverrideKeys: decodeOverrideKeysColumn(row.theme_override_keys_json, row.id, 'getSlideElements'),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  },

  getSlideElementsByIds(ids: Id[]): SlideElement[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at
           FROM slide_elements
           WHERE id IN (${placeholders})`
        )
        .all(...idChunk) as Array<{
          id: string;
          slide_id: string;
          type: SlideElement['type'];
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          opacity: number;
          z_index: number;
          layer: SlideElement['layer'];
          payload_json: string;
          source_theme_element_id: string | null;
          theme_override_keys_json: string | null;
          created_at: string;
          updated_at: string;
        }>;
    });
    return rows.map((row) => ({
      id: row.id,
      slideId: row.slide_id,
      type: row.type,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      rotation: row.rotation,
      opacity: row.opacity,
      zIndex: row.z_index,
      layer: row.layer,
      payload: decodeSlideElementPayloadJson(row.payload_json, row.type, persistedContext('getSlideElementsByIds', `slide_elements.${row.id}.payload_json`)),
      sourceThemeElementId: row.source_theme_element_id,
      themeOverrideKeys: decodeOverrideKeysColumn(row.theme_override_keys_json, row.id, 'getSlideElementsByIds'),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  /**
   * Create the owning slide row for a theme/overlay/stage container. Sets
   * exactly one of the five non-item owner columns back to the container.
   */
  createContainerSlide(
    slideId: Id,
    kind: ContainerKind,
    parentId: Id,
    width: number,
    height: number,
    now: string,
  ): void {
    this.db
      .prepare(
        SQL.insertSlides3
      )
      .run(
        slideId,
        kind === 'presentationTheme' ? parentId : null,
        kind === 'lyricTheme' ? parentId : null,
        kind === 'overlayTheme' ? parentId : null,
        kind === 'overlay' ? parentId : null,
        kind === 'stage' ? parentId : null,
        kind,
        width,
        height,
        now,
        now,
      );
  },

  updateContainerSlideGeometry(slideId: Id, width: number, height: number, now: string): void {
    this.db
      .prepare(SQL.updateSlidesById4)
      .run(width, height, now, slideId);
  },

  replaceContainerElements(slideId: Id, elements: SlideElement[], now: string): void {
    this.db.prepare(SQL.deleteSlideElementsBySlideId).run(slideId);
    const insert = this.db.prepare(
      SQL.insertSlideElements
    );
    for (const element of elements) {
      insert.run(
        element.id ?? createId(),
        slideId,
        element.type,
        element.x,
        element.y,
        element.width,
        element.height,
        element.rotation ?? 0,
        element.opacity ?? 1,
        element.zIndex ?? 0,
        element.layer ?? 'content',
        JSON.stringify(element.payload),
        element.sourceThemeElementId ?? null,
        encodeOverrideKeysColumn(element.themeOverrideKeys),
        element.createdAt ?? now,
        element.updatedAt ?? now,
      );
    }
  },

  normalizeContainerElementOwnership(elements: SlideElement[], slideId: Id): SlideElement[] {
    return elements.map((element) => {
      const normalized = { ...element, slideId };
      if (normalized.type !== 'group') return normalized;
      const payload = normalized.payload as GroupElementPayload;
      return {
        ...normalized,
        payload: {
          ...payload,
          children: this.normalizeContainerElementOwnership(payload.children ?? [], slideId),
        },
      };
    });
  },

  deleteContainerSlide(slideId: Id): void {
    this.db.prepare(SQL.deleteSlideElementsBySlideId).run(slideId);
    this.db.prepare(SQL.deleteSlidesById).run(slideId);
  },

  getSlideBackgroundBySlideId(slideId: Id): SlideBackground | null {
    const row = this.db
      .prepare(SQL.selectBackgroundJsonFromSlidesById)
      .get(slideId) as { background_json: string | null } | undefined;
    return row?.background_json ? decodeSlideBackgroundJson(row.background_json, persistedContext('getSlideBackgroundBySlideId', `slides.${slideId}.background_json`)) : null;
  },

  getSlideBackgroundsBySlideIds(slideIds: readonly Id[], operation: string): Map<Id, SlideBackground | null> {
    const backgroundsBySlideId = new Map<Id, SlideBackground | null>();
    for (const slideId of slideIds) {
      backgroundsBySlideId.set(slideId, null);
    }
    if (slideIds.length === 0) return backgroundsBySlideId;

    const rows = chunkValues(slideIds).flatMap((slideIdChunk) => {
      const placeholders = slideIdChunk.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT id, background_json FROM slides WHERE id IN (${placeholders})`)
        .all(...slideIdChunk) as Array<{ id: string; background_json: string | null }>;
    });

    for (const row of rows) {
      backgroundsBySlideId.set(
        row.id,
        row.background_json ? decodeSlideBackgroundJson(row.background_json, persistedContext(operation, `slides.${row.id}.background_json`)) : null,
      );
    }

    return backgroundsBySlideId;
  },

  getSlideElementsBySlideId(slideId: Id): SlideElement[] {
    const rows = this.db
      .prepare(
        SQL.selectSlideElementsBySlideId2
      )
      .all(slideId) as Array<{
      id: string;
      slide_id: string;
      type: SlideElement['type'];
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
      opacity: number;
      z_index: number;
      layer: SlideElement['layer'];
      payload_json: string;
      source_theme_element_id: string | null;
      theme_override_keys_json: string | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      slideId: row.slide_id,
      type: row.type,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      rotation: row.rotation,
      opacity: row.opacity,
      zIndex: row.z_index,
      layer: row.layer,
      payload: decodeSlideElementPayloadJson(row.payload_json, row.type, persistedContext('getSlideElementsBySlideId', `slide_elements.${row.id}.payload_json`)),
      sourceThemeElementId: row.source_theme_element_id,
      themeOverrideKeys: decodeOverrideKeysColumn(row.theme_override_keys_json, row.id, 'getSlideElementsBySlideId'),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getSlideElementsBySlideIdsMap(slideIds: readonly Id[], operation: string): Map<Id, SlideElement[]> {
    const elementsBySlideId = new Map<Id, SlideElement[]>();
    for (const slideId of slideIds) {
      elementsBySlideId.set(slideId, []);
    }
    if (slideIds.length === 0) return elementsBySlideId;

    const rows = chunkValues(slideIds).flatMap((slideIdChunk) => {
      const placeholders = slideIdChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at
           FROM slide_elements
           WHERE slide_id IN (${placeholders})
           ORDER BY slide_id ASC, layer ASC, z_index ASC, created_at ASC`
        )
        .all(...slideIdChunk) as Array<{
          id: string;
          slide_id: string;
          type: SlideElement['type'];
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          opacity: number;
          z_index: number;
          layer: SlideElement['layer'];
          payload_json: string;
          source_theme_element_id: string | null;
          theme_override_keys_json: string | null;
          created_at: string;
          updated_at: string;
        }>;
    });

    for (const row of rows) {
      const slideElements = elementsBySlideId.get(row.slide_id) ?? [];
      slideElements.push({
        id: row.id,
        slideId: row.slide_id,
        type: row.type,
        x: row.x,
        y: row.y,
        width: row.width,
        height: row.height,
        rotation: row.rotation,
        opacity: row.opacity,
        zIndex: row.z_index,
        layer: row.layer,
        payload: decodeSlideElementPayloadJson(row.payload_json, row.type, persistedContext(operation, `slide_elements.${row.id}.payload_json`)),
        sourceThemeElementId: row.source_theme_element_id,
        themeOverrideKeys: decodeOverrideKeysColumn(row.theme_override_keys_json, row.id, operation),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
      elementsBySlideId.set(row.slide_id, slideElements);
    }

    return elementsBySlideId;
  },

  getPersistedSlideElementsBySlideIds(slideIds: readonly Id[], operation: string): Map<Id, SlideElement[]> {
    return this.getSlideElementsBySlideIdsMap(slideIds, operation);
  },

  getSourceElementRowsBySlideIds(slideIds: readonly string[]): Map<string, Array<{
    type: string;
    x: number; y: number; width: number; height: number;
    rotation: number; opacity: number; z_index: number;
    layer: string; payload_json: string;
    source_theme_element_id: string | null;
    theme_override_keys_json: string | null;
  }>> {
    const rowsBySlideId = new Map<string, Array<{
      type: string;
      x: number; y: number; width: number; height: number;
      rotation: number; opacity: number; z_index: number;
      layer: string; payload_json: string;
      source_theme_element_id: string | null;
      theme_override_keys_json: string | null;
    }>>();
    for (const slideId of slideIds) {
      rowsBySlideId.set(slideId, []);
    }
    if (slideIds.length === 0) return rowsBySlideId;

    const rows = chunkValues(slideIds).flatMap((slideIdChunk) => {
      const placeholders = slideIdChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json
           FROM slide_elements
           WHERE slide_id IN (${placeholders})
           ORDER BY slide_id ASC, z_index ASC, created_at ASC`
        )
        .all(...slideIdChunk) as Array<{
          slide_id: string;
          type: string;
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          opacity: number;
          z_index: number;
          layer: string;
          payload_json: string;
          source_theme_element_id: string | null;
          theme_override_keys_json: string | null;
        }>;
    });

    for (const row of rows) {
      const slideRows = rowsBySlideId.get(row.slide_id) ?? [];
      slideRows.push({
        type: row.type,
        x: row.x,
        y: row.y,
        width: row.width,
        height: row.height,
        rotation: row.rotation,
        opacity: row.opacity,
        z_index: row.z_index,
        layer: row.layer,
        payload_json: row.payload_json,
        source_theme_element_id: row.source_theme_element_id,
        theme_override_keys_json: row.theme_override_keys_json,
      });
      rowsBySlideId.set(row.slide_id, slideRows);
    }

    return rowsBySlideId;
  },

  getSlideRowsByOwnerIds(
    ownerColumn: 'presentation_id' | 'lyric_id',
    ownerIds: readonly Id[],
  ): Map<Id, Array<{ id: string; background_source: string | null }>> {
    const slidesByOwnerId = new Map<Id, Array<{ id: string; background_source: string | null }>>();
    for (const ownerId of ownerIds) {
      slidesByOwnerId.set(ownerId, []);
    }
    if (ownerIds.length === 0) return slidesByOwnerId;

    const rows = chunkValues(ownerIds).flatMap((ownerIdChunk) => {
      const placeholders = ownerIdChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT id, ${ownerColumn} AS owner_id, background_source
           FROM slides
           WHERE ${ownerColumn} IN (${placeholders})
           ORDER BY ${ownerColumn} ASC, order_index ASC`
        )
        .all(...ownerIdChunk) as Array<{ id: string; owner_id: string; background_source: string | null }>;
    });

    for (const row of rows) {
      const ownerSlides = slidesByOwnerId.get(row.owner_id) ?? [];
      ownerSlides.push({ id: row.id, background_source: row.background_source });
      slidesByOwnerId.set(row.owner_id, ownerSlides);
    }

    return slidesByOwnerId;
  },

  getSlideIdsForOwner(ownerColumn: 'presentation_id' | 'lyric_id', ownerId: Id): Id[] {
    return (this.db
      .prepare(`SELECT id FROM slides WHERE ${ownerColumn} = ? ORDER BY order_index ASC`)
      .all(ownerId) as Array<{ id: string }>)
      .map((row) => row.id);
  },

  getSlideElementIdsBySlideIds(slideIds: Id[]): Id[] {
    if (slideIds.length === 0) return [];
    return chunkValues(slideIds).flatMap((slideIdChunk) => {
      const placeholders = slideIdChunk.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT id FROM slide_elements WHERE slide_id IN (${placeholders}) ORDER BY created_at ASC, id ASC`)
        .all(...slideIdChunk) as Array<{ id: string }>;
    })
      .map((row) => row.id);
  },

  /** Resolves which non-item owner column a slide has set, if any (null for an ordinary content slide). */
  getSlideContainerOwner(slideId: Id): { kind: ContainerKind; id: Id } | null {
    const row = this.db
      .prepare(
        SQL.selectSlidesById3
      )
      .get(slideId) as {
        presentation_theme_id: string | null;
        lyric_theme_id: string | null;
        overlay_theme_id: string | null;
        overlay_id: string | null;
        stage_id: string | null;
      } | undefined;
    if (!row) return null;
    if (row.presentation_theme_id) return { kind: 'presentationTheme', id: row.presentation_theme_id };
    if (row.lyric_theme_id) return { kind: 'lyricTheme', id: row.lyric_theme_id };
    if (row.overlay_theme_id) return { kind: 'overlayTheme', id: row.overlay_theme_id };
    if (row.overlay_id) return { kind: 'overlay', id: row.overlay_id };
    if (row.stage_id) return { kind: 'stage', id: row.stage_id };
    return null;
  },

  insertSlideElementsRows(elements: readonly SlideElement[], now: string): void {
    if (elements.length === 0) return;
    const insertElement = this.db.prepare(
      SQL.insertSlideElements
    );
    for (const element of elements) {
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
    }
  },

  upsertSlideRows(rows: readonly Slide[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertSlides
    );
    for (const row of rows) {
      upsert.run(
        row.id,
        row.presentationId ?? null,
        row.lyricId ?? null,
        row.kind,
        row.width,
        row.height,
        row.notes,
        row.background ? JSON.stringify(row.background) : null,
        row.backgroundSource ?? 'local',
        row.order,
        row.tagId ?? null,
        row.createdAt,
        row.updatedAt,
      );
    }
  },

  upsertSlideElementRows(rows: readonly SlideElement[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertSlideElements
    );
    for (const row of rows) {
      upsert.run(
        row.id,
        row.slideId,
        row.type,
        row.x,
        row.y,
        row.width,
        row.height,
        row.rotation,
        row.opacity,
        row.zIndex,
        row.layer,
        JSON.stringify(row.payload),
        row.sourceThemeElementId ?? null,
        encodeOverrideKeysColumn(row.themeOverrideKeys),
        row.createdAt,
        row.updatedAt,
      );
    }
  },

  upsertContainerSlide(
    slideId: Id,
    kind: ContainerKind,
    parentId: Id,
    width: number,
    height: number,
    background: SlideBackground | null,
    createdAt: string,
    updatedAt: string,
  ): void {
    this.db.prepare(
      SQL.upsertSlides2
    ).run(
      slideId,
      kind === 'presentationTheme' ? parentId : null,
      kind === 'lyricTheme' ? parentId : null,
      kind === 'overlayTheme' ? parentId : null,
      kind === 'overlay' ? parentId : null,
      kind === 'stage' ? parentId : null,
      kind,
      width,
      height,
      background ? JSON.stringify(background) : null,
      background ? 'local' : null,
      createdAt,
      updatedAt,
    );
  },
});
