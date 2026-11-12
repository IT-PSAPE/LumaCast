// Read paths for slides and their elements: row mapping, batched lookups,
// background and source-element resolution. The mutation paths live in
// `./slides`; both groups are composed in `../store`.
import type { Slide, SlideKind, SlideBackground, SlideBackgroundSource, SlideElement } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { decodeSlideBackgroundJson, decodeSlideElementPayloadJson, decodeThemeOverrideKeys } from '@lumacast/protocol';
import { defineMethods } from './define';
import { chunkValues, persistedContext } from './support';
import type { ContainerKind } from './support';

/** Named SQL statements for the slide read paths. */
const SQL = {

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

  selectBackgroundJsonFromSlidesById: `SELECT background_json FROM slides WHERE id = ?`,

  selectSlideElementsBySlideId2: `SELECT id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at
    FROM slide_elements
    WHERE slide_id = ?
    ORDER BY layer ASC, z_index ASC, created_at ASC`,

  selectSlidesById3: `SELECT presentation_theme_id, lyric_theme_id, overlay_theme_id, overlay_id, stage_id FROM slides WHERE id = ?`,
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


export interface SlideReadsInternals {

  getSlides(): Slide[];

  getSlidesByIds(ids: Id[]): Slide[];

  mapContentSlideRow(row: ContentSlideRow, operation: string): Slide;

  getSlideElements(): SlideElement[];

  getSlideElementsByIds(ids: Id[]): SlideElement[];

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
}

export const slideReadsInternals = defineMethods<SlideReadsInternals>({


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
});
