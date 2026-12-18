import { applyThemeToElements, createDefaultThemeElements, planDetachMaterialization, syncThemeToElements } from '@lumacast/composition';
import type { ItemType, ItemRef, ThemeOwnerType, SlideBackgroundSource, SlideElement, PresentationTheme } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeSlideBackgroundJson } from '@lumacast/protocol';
import type { ThemeCreateInput, ThemeUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, THEME_TABLE_BY_TYPE, ITEM_TABLE_BY_TYPE, ITEM_OWNER_COLUMN_BY_TYPE, themeContainerKind, THEME_CONTAINER_KIND_BY_TABLE, persistedContext, INSERT_SLIDE_ELEMENT_SQL, slideElementParams, byListOrder, queryByIds, SIZED_CONTAINER_COLUMNS, toSizedContainer } from './support';
import type { ThemeTableName, BuildPatchSpec, SizedContainerRow } from './support';

/** Named SQL statements for this module. */
const SQL = {
  updateSlidesById: `UPDATE slides SET background_json = ?, updated_at = ? WHERE id = ?`,
  updateSlidesById2: `UPDATE slides SET background_json = ?, background_source = ?, updated_at = ? WHERE id = ?`,
  deleteSlideElementsById: `DELETE FROM slide_elements WHERE id = ?`,
  updateSlideElementsBySlideId: `UPDATE slide_elements SET source_theme_element_id = NULL, theme_override_keys_json = NULL WHERE slide_id = ?`,
  selectIdFromOverlaysById: `SELECT id FROM overlays WHERE id = ?`,
  updateOverlaysById: `UPDATE overlays SET updated_at = ? WHERE id = ?`,
  updateSlideElementsById: `UPDATE slide_elements
    SET type = ?, x = ?, y = ?, width = ?, height = ?, rotation = ?, opacity = ?, z_index = ?, layer = ?, payload_json = ?, source_theme_element_id = NULL, theme_override_keys_json = NULL, updated_at = ?
    WHERE id = ?`,
} as const;

export interface ThemesApi {
  createTheme(input: ThemeCreateInput): SnapshotPatch;
  updateTheme(input: ThemeUpdateInput): SnapshotPatch;
  deleteTheme(themeId: Id, themeType: ThemeOwnerType): SnapshotPatch;
  applyThemeToItem(themeId: Id, itemRef: ItemRef): SnapshotPatch;
  syncThemeToLinkedItems(themeId: Id, itemType: ItemType): SnapshotPatch;
  detachThemeFromItem(itemRef: ItemRef): SnapshotPatch;
  applyThemeToOverlay(themeId: Id, overlayId: Id): SnapshotPatch;
  /** Absolute-position reorder within one of the three per-owner theme tables. */
  setThemeOrder(themeId: Id, themeType: ThemeOwnerType, newOrder: number): SnapshotPatch;
}

interface ThemeDetachSlideRow {
  id: Id;
  background_json: string | null;
  background_source: string | null;
}

interface ThemeDetachPlan {
  updates: SlideElement[];
  creates: SlideElement[];
  deletes: Id[];
  /** Serialized resolved background to persist (as local) per slide id. */
  backgroundBySlideId: Map<Id, string | null>;
}

export interface ThemesInternals {
  planThemeDetach(theme: PresentationTheme | null, slideRows: readonly ThemeDetachSlideRow[], operation: string): ThemeDetachPlan;
  writeThemeDetachPlan(slideRows: readonly ThemeDetachSlideRow[], plan: ThemeDetachPlan, now: string): void;
  writeDetachMaterializedRows(updates: readonly SlideElement[], creates: readonly SlideElement[], now: string): void;
  getThemeRows(table: ThemeTableName): PresentationTheme[];
  getThemeRowsByIds(table: ThemeTableName, ids: Id[]): PresentationTheme[];
  getThemeRowById(table: ThemeTableName, themeId: Id): PresentationTheme | null;
  upsertThemeRows(table: ThemeTableName, rows: readonly PresentationTheme[] | undefined): void;
}

export const themesApi = defineMethods<ThemesApi>({
  createTheme(input: ThemeCreateInput): SnapshotPatch {
    const table = THEME_TABLE_BY_TYPE[input.themeType];
    const now = nowIso();
    const themeId = createId();
    const slideId = `${themeId}:slide`;
    const currentOrder = (this.db.prepare(`SELECT MAX(order_index) AS maxOrder FROM ${table}`).get() as { maxOrder: number | null }).maxOrder ?? -1;
    const sourceElements = input.elements
      ? JSON.parse(JSON.stringify(input.elements)) as SlideElement[]
      : createDefaultThemeElements(input.themeType, slideId, now);
    // New container — regenerate element IDs so cloned input can't collide
    // with the source theme's existing slide_elements rows.
    const elements = this.normalizeContainerElementOwnership(sourceElements, slideId)
      .map((el) => ({ ...el, id: createId() }));
    const width = input.width ?? DEFAULT_W;
    const height = input.height ?? DEFAULT_H;
    const backgroundJson = input.background ? JSON.stringify(input.background) : null;

    this.db.transaction(() => {
      this.db
        .prepare(`INSERT INTO ${table} (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(themeId, input.name, width, height, currentOrder + 1, now, now);
      this.createContainerSlide(slideId, themeContainerKind(input.themeType), themeId, width, height, now);
      if (backgroundJson !== null) {
        this.db.prepare(SQL.updateSlidesById).run(backgroundJson, now, slideId);
      }
      this.replaceContainerElements(slideId, elements, now);
    })();
    return this.buildPatch(this.themeUpsertSpec(input.themeType, [themeId]));
  },

  updateTheme(input: ThemeUpdateInput): SnapshotPatch {
    const table = THEME_TABLE_BY_TYPE[input.themeType];
    const existing = this.db
      .prepare(`SELECT id, name, width, height FROM ${table} WHERE id = ?`)
      .get(input.id) as { id: string; name: string; width: number; height: number } | undefined;
    if (!existing) throw new Error(`Theme not found: ${input.id}`);

    const now = nowIso();
    const width = input.width ?? existing.width;
    const height = input.height ?? existing.height;
    const slideId = `${input.id}:slide`;

    this.db.transaction(() => {
      if (input.elements !== undefined) {
        this.replaceContainerElements(slideId, input.elements, now);
      }
      if (input.width !== undefined || input.height !== undefined) {
        this.updateContainerSlideGeometry(slideId, width, height, now);
      }
      if (input.background !== undefined) {
        const backgroundJson = input.background ? JSON.stringify(input.background) : null;
        this.db.prepare(SQL.updateSlidesById).run(backgroundJson, now, slideId);
      }
      this.db
        .prepare(`UPDATE ${table} SET name = ?, width = ?, height = ?, updated_at = ? WHERE id = ?`)
        .run(input.name ?? existing.name, width, height, now, input.id);
    })();
    return this.buildPatch(this.themeUpsertSpec(input.themeType, [input.id]));
  },

  deleteTheme(themeId: Id, themeType: ThemeOwnerType): SnapshotPatch {
    const table = THEME_TABLE_BY_TYPE[themeType];
    const exists = this.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(themeId);
    if (!exists) throw new Error(`Theme not found: ${themeId}`);
    const ownerSlideId = `${themeId}:slide`;

    // Deleting a theme must not strand its linked slides on stale persisted
    // values: each linked slide's current resolved appearance is materialized
    // first (same planner as detach), stale hidden rows are deleted, and only
    // then is the link cleared and the theme removed — all in one
    // transaction.
    const theme = themeType === 'overlay' ? null : this.getThemeRowById(table, themeId);
    let affectedItemIds: Id[] = [];
    let affectedSlideIds: Id[] = [];
    let deletedElementIds: Id[] = [];
    if (themeType !== 'overlay') {
      const itemTable = ITEM_TABLE_BY_TYPE[themeType];
      const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[themeType];
      affectedItemIds = (this.db.prepare(`SELECT id FROM ${itemTable} WHERE theme_id = ?`).all(themeId) as Array<{ id: string }>).map((row) => row.id);
      const slideRows = affectedItemIds.length > 0
        ? (queryByIds<{ id: string; background_json: string | null; background_source: string | null }>(this.db, affectedItemIds, (placeholders) => `SELECT id, background_json, background_source FROM slides WHERE ${ownerColumn} IN (${placeholders}) ORDER BY order_index ASC`))
        : [];
      affectedSlideIds = slideRows.map((row) => row.id);
      const now = nowIso();
      const plan = this.planThemeDetach(theme, slideRows, 'deleteTheme');
      deletedElementIds = plan.deletes;
      this.db.transaction(() => {
        this.db.prepare(`UPDATE ${itemTable} SET theme_id = NULL, updated_at = ? WHERE theme_id = ?`).run(now, themeId);
        this.writeThemeDetachPlan(slideRows, plan, now);
        this.deleteContainerSlide(ownerSlideId);
        this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(themeId);
      })();
    } else {
      this.db.transaction(() => {
        this.deleteContainerSlide(ownerSlideId);
        this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(themeId);
      })();
    }
    this.normalizeItemOrder(table);
    const remainingThemeIds = (this.db.prepare(`SELECT id FROM ${table} ORDER BY order_index ASC`).all() as Array<{ id: string }>).map((row) => row.id);

    const patchSpec: BuildPatchSpec = {
      ...this.themeUpsertSpec(themeType, remainingThemeIds),
      ...this.themeDeleteSpec(themeType, [themeId]),
    };
    if (themeType === 'presentation') patchSpec.upsertPresentationIds = affectedItemIds;
    else if (themeType === 'lyric') patchSpec.upsertLyricIds = affectedItemIds;
    if (affectedSlideIds.length > 0) patchSpec.upsertSlideIds = affectedSlideIds;
    if (affectedSlideIds.length > 0) {
      const upsertElementIds = this.getSlideElementIdsBySlideIds(affectedSlideIds);
      if (upsertElementIds.length > 0) patchSpec.upsertSlideElementIds = upsertElementIds;
    }
    if (deletedElementIds.length > 0) patchSpec.deletedSlideElementIds = deletedElementIds;
    return this.buildPatch(patchSpec);
  },

  applyThemeToItem(themeId: Id, itemRef: ItemRef): SnapshotPatch {
    const theme = this.getThemeRowById(THEME_TABLE_BY_TYPE[itemRef.type], themeId);
    if (!theme) throw new Error(`Theme not found: ${themeId}`);
    const itemTable = ITEM_TABLE_BY_TYPE[itemRef.type];
    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[itemRef.type];
    const exists = this.db.prepare(`SELECT id FROM ${itemTable} WHERE id = ?`).get(itemRef.id);
    if (!exists) throw new Error(`Item not found: ${itemRef.id}`);

    const slides = this.db
      .prepare(`SELECT id FROM slides WHERE ${ownerColumn} = ? ORDER BY order_index ASC`)
      .all(itemRef.id) as Array<{ id: string }>;
    const existingElementsBySlideId = this.getSlideElementsBySlideIdsMap(
      slides.map((slide) => slide.id),
      'applyThemeToItem',
    );
    const themeBackgroundJson = theme.background ? JSON.stringify(theme.background) : null;

    const deletedElementIds: Id[] = [];
    const appliedElements = slides.flatMap((slide) => {
      const currentElements = existingElementsBySlideId.get(slide.id) ?? [];
      deletedElementIds.push(...currentElements.map((element) => element.id));
      return applyThemeToElements(theme, currentElements, slide.id);
    });
    const now = nowIso();
    this.db.transaction(() => {
      this.db.prepare(`UPDATE ${itemTable} SET theme_id = ?, updated_at = ? WHERE id = ?`).run(themeId, now, itemRef.id);
      this.updateSlidesBackgroundByIds(slides.map((slide) => slide.id), themeBackgroundJson, 'theme', now);
      this.deleteRowsByColumn('slide_elements', 'slide_id', slides.map((slide) => slide.id));
      // Re-inserting the applied elements is inherently output-row
      // proportional: each resulting slide_element row must be materialized
      // once even after the per-slide reads and deletes are batched.
      this.insertSlideElementsRows(appliedElements, now);
    })();

    return this.buildPatch({
      ...(itemRef.type === 'presentation' ? { upsertPresentationIds: [itemRef.id] } : { upsertLyricIds: [itemRef.id] }),
      upsertSlideIds: slides.map((slide) => slide.id),
      upsertSlideElementIds: this.getSlideElementIdsBySlideIds(slides.map((slide) => slide.id)),
      deletedSlideElementIds: deletedElementIds,
    });
  },

  syncThemeToLinkedItems(themeId: Id, itemType: ItemType): SnapshotPatch {
    const theme = this.getThemeRowById(THEME_TABLE_BY_TYPE[itemType], themeId);
    if (!theme) throw new Error(`Theme not found: ${themeId}`);
    const itemTable = ITEM_TABLE_BY_TYPE[itemType];
    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[itemType];
    const linkedItemIds = (this.db.prepare(`SELECT id FROM ${itemTable} WHERE theme_id = ?`).all(themeId) as Array<{ id: string }>).map((row) => row.id);
    if (linkedItemIds.length === 0) return this.buildPatch({});

    const slideRowsByOwnerId = this.getSlideRowsByOwnerIds(ownerColumn, linkedItemIds);
    const existingElementsBySlideId = this.getSlideElementsBySlideIdsMap(
      linkedItemIds.flatMap((itemId) => (slideRowsByOwnerId.get(itemId) ?? []).map((slide) => slide.id)),
      'syncThemeToLinkedItems',
    );
    const themeBackgroundJson = theme.background ? JSON.stringify(theme.background) : null;

    const touchedSlideIds = linkedItemIds.flatMap((itemId) => (slideRowsByOwnerId.get(itemId) ?? []).map((slide) => slide.id));
    const themeOwnedSlideIds: Id[] = [];
    const deletedElementIds: Id[] = [];
    const syncedElements = linkedItemIds.flatMap((itemId) => {
      const slides = slideRowsByOwnerId.get(itemId) ?? [];
      return slides.flatMap((slide) => {
        if (slide.background_source !== 'local') {
          themeOwnedSlideIds.push(slide.id);
        }
        const currentElements = existingElementsBySlideId.get(slide.id) ?? [];
        deletedElementIds.push(...currentElements.map((element) => element.id));
        return syncThemeToElements(theme, currentElements, slide.id);
      });
    });
    const now = nowIso();
    this.db.transaction(() => {
      // Sync is non-destructive: only theme-owned backgrounds are refreshed;
      // local overrides survive untouched.
      this.updateSlidesBackgroundByIds(themeOwnedSlideIds, themeBackgroundJson, 'theme', now);
      this.deleteRowsByColumn('slide_elements', 'slide_id', touchedSlideIds);
      // The insert side remains output-row proportional for the same reason as
      // applyThemeToItem: every persisted result row must be written once.
      this.insertSlideElementsRows(syncedElements, now);
    })();

    return this.buildPatch({
      ...(itemType === 'presentation' ? { upsertPresentationIds: linkedItemIds } : { upsertLyricIds: linkedItemIds }),
      upsertSlideIds: touchedSlideIds,
      upsertSlideElementIds: this.getSlideElementIdsBySlideIds(touchedSlideIds),
      deletedSlideElementIds: deletedElementIds,
    });
  },

  detachThemeFromItem(itemRef: ItemRef): SnapshotPatch {
    const itemTable = ITEM_TABLE_BY_TYPE[itemRef.type];
    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[itemRef.type];
    const existing = this.db.prepare(`SELECT theme_id FROM ${itemTable} WHERE id = ?`).get(itemRef.id) as { theme_id: string | null } | undefined;
    if (!existing) throw new Error(`Item not found: ${itemRef.id}`);
    // Item exists but already has no theme assigned — genuine no-op (#214).
    if (existing.theme_id === null) return this.buildPatch({});

    // Atomic materialization: the live resolved appearance (current theme
    // styling with local overrides and authored content preserved) is written
    // back before the link is dropped, so slides never snap back to stale
    // persisted values. Stale linked rows the resolver hides (deleted or
    // type-changed theme sources) are deleted — clearing their provenance
    // would otherwise resurrect deleted theme elements as local content.
    // Everything commits in one repository transaction; the renderer issues
    // this single RPC, never a fan-out of per-slide mutations.
    const theme = existing.theme_id ? this.getThemeRowById(THEME_TABLE_BY_TYPE[itemRef.type], existing.theme_id) : null;
    const now = nowIso();
    const slideRows = this.db
      .prepare(`SELECT id, background_json, background_source FROM slides WHERE ${ownerColumn} = ? ORDER BY order_index ASC`)
      .all(itemRef.id) as Array<{ id: string; background_json: string | null; background_source: string | null }>;
    const slideIds = slideRows.map((row) => row.id);
    const plan = this.planThemeDetach(theme, slideRows, 'detachThemeFromItem');

    this.db.transaction(() => {
      this.db.prepare(`UPDATE ${itemTable} SET theme_id = NULL, updated_at = ? WHERE id = ?`).run(now, itemRef.id);
      this.writeThemeDetachPlan(slideRows, plan, now);
    })();

    const remainingElementIds = this.getSlideElementIdsBySlideIds(slideIds);
    return this.buildPatch({
      ...(itemRef.type === 'presentation' ? { upsertPresentationIds: [itemRef.id] } : { upsertLyricIds: [itemRef.id] }),
      upsertSlideIds: slideIds.length > 0 ? slideIds : undefined,
      upsertSlideElementIds: remainingElementIds.length > 0 ? remainingElementIds : undefined,
      deletedSlideElementIds: plan.deletes.length > 0 ? plan.deletes : undefined,
    });
  },

  applyThemeToOverlay(themeId: Id, overlayId: Id): SnapshotPatch {
    const theme = this.getThemeRowById('overlay_themes', themeId);
    if (!theme) throw new Error(`Theme not found: ${themeId}`);
    const exists = this.db.prepare(SQL.selectIdFromOverlaysById).get(overlayId) as { id: string } | undefined;
    if (!exists) throw new Error(`Overlay not found: ${overlayId}`);

    const slideId = `${overlayId}:slide`;
    const now = nowIso();
    const currentElements = this.getSlideElementsBySlideId(slideId);
    const appliedElements = applyThemeToElements(theme, currentElements, slideId);
    this.db.transaction(() => {
      this.replaceContainerElements(slideId, appliedElements, now);
      this.db.prepare(SQL.updateOverlaysById).run(now, overlayId);
    })();
    return this.buildPatch({ upsertOverlayIds: [overlayId] });
  },

  /** Absolute-position reorder within one of the three per-owner theme tables. */
  setThemeOrder(themeId: Id, themeType: ThemeOwnerType, newOrder: number): SnapshotPatch {
    const table = THEME_TABLE_BY_TYPE[themeType];
    const siblings = this.db
      .prepare(`SELECT id FROM ${table} ORDER BY order_index ASC, created_at ASC, id ASC`)
      .all() as Array<{ id: string }>;
    const currentIndex = siblings.findIndex((sibling) => sibling.id === themeId);
    if (currentIndex === -1) throw new Error(`Theme not found: ${themeId}`);

    const targetOrder = Math.max(0, Math.min(newOrder, siblings.length - 1));
    if (currentIndex === targetOrder) return this.buildPatch({});

    const reordered = siblings.filter((_, index) => index !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const update = this.db.prepare(`UPDATE ${table} SET order_index = ? WHERE id = ?`);
    this.db.transaction(() => {
      reordered.forEach((sibling, index) => update.run(index, sibling.id));
    })();

    return this.buildPatch(this.themeUpsertSpec(themeType, reordered.map((sibling) => sibling.id)));
  },
});

export const themesInternals = defineMethods<ThemesInternals>({
  /** Resolves what each linked slide looks like now, so dropping the theme link changes nothing on screen. */
  planThemeDetach(theme, slideRows, operation) {
    const elementsBySlideId = this.getSlideElementsBySlideIdsMap(slideRows.map((row) => row.id), operation);
    const plan: ThemeDetachPlan = { updates: [], creates: [], deletes: [], backgroundBySlideId: new Map() };
    for (const slide of slideRows) {
      const slideBackground = slide.background_json
        ? decodeSlideBackgroundJson(slide.background_json, persistedContext(operation, `slides.${slide.id}.background_json`))
        : null;
      const slidePlan = planDetachMaterialization(
        theme,
        slide.id,
        elementsBySlideId.get(slide.id) ?? [],
        slideBackground,
        (slide.background_source ?? 'local') as SlideBackgroundSource,
      );
      plan.updates.push(...slidePlan.updates);
      plan.creates.push(...slidePlan.creates);
      plan.deletes.push(...slidePlan.deletes);
      plan.backgroundBySlideId.set(slide.id, slidePlan.background ? JSON.stringify(slidePlan.background) : null);
    }
    return plan;
  },

  /** Persists a {@link ThemeDetachPlan}; the caller owns the surrounding transaction. */
  writeThemeDetachPlan(slideRows, plan, now) {
    const setBackgroundLocal = this.db.prepare(SQL.updateSlidesById2);
    for (const slide of slideRows) {
      setBackgroundLocal.run(plan.backgroundBySlideId.get(slide.id) ?? null, 'local', now, slide.id);
    }
    if (plan.deletes.length > 0) {
      const deleteElement = this.db.prepare(SQL.deleteSlideElementsById);
      for (const id of plan.deletes) deleteElement.run(id);
    }
    this.writeDetachMaterializedRows(plan.updates, plan.creates, now);
    const clearLink = this.db.prepare(SQL.updateSlideElementsBySlideId);
    for (const slide of slideRows) {
      clearLink.run(slide.id);
    }
  },

  /**
   * Writes detach-materialized rows inside the caller's transaction:
   * `updates` overwrite existing rows by id (appearance already resolved,
   * provenance/override metadata already stripped by the planner),
   * `creates` insert derived theme elements under their explicit
   * deterministic ids so nothing vanishes when the link is dropped.
   */
  writeDetachMaterializedRows(updates: readonly SlideElement[], creates: readonly SlideElement[], now: string): void {
    if (updates.length > 0) {
      const update = this.db.prepare(
        SQL.updateSlideElementsById
      );
      for (const element of updates) {
        update.run(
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
          now,
          element.id,
        );
      }
    }
    if (creates.length > 0) {
      const insert = this.db.prepare(INSERT_SLIDE_ELEMENT_SQL);
      for (const element of creates) {
        insert.run(...slideElementParams({ ...element, sourceThemeElementId: null, themeOverrideKeys: null, updatedAt: now }));
      }
    }
  },

  getThemeRows(table: ThemeTableName): PresentationTheme[] {
    const rows = this.db
      .prepare(`SELECT ${SIZED_CONTAINER_COLUMNS} FROM ${table} ORDER BY order_index ASC, created_at ASC`)
      .all<SizedContainerRow>();
    return this.withContainerSlides(rows, 'getThemeRows', toSizedContainer);
  },

  getThemeRowsByIds(table: ThemeTableName, ids: Id[]): PresentationTheme[] {
    if (ids.length === 0) return [];
    const rows = queryByIds<SizedContainerRow>(this.db, ids, (placeholders) => `SELECT ${SIZED_CONTAINER_COLUMNS} FROM ${table} WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC`).sort(byListOrder);
    return this.withContainerSlides(rows, 'getThemeRowsByIds', toSizedContainer);
  },

  getThemeRowById(table: ThemeTableName, themeId: Id): PresentationTheme | null {
    const row = this.db
      .prepare(`SELECT ${SIZED_CONTAINER_COLUMNS} FROM ${table} WHERE id = ?`)
      .get<SizedContainerRow | undefined>(themeId);
    if (!row) return null;
    const slideId = `${row.id}:slide`;
    return toSizedContainer(row, {
      slideId,
      elements: this.getSlideElementsBySlideId(slideId),
      background: this.getSlideBackgroundBySlideId(slideId),
    });
  },

  upsertThemeRows(table: ThemeTableName, rows: readonly PresentationTheme[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      `INSERT INTO ${table} (id, name, width, height, order_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         width = excluded.width,
         height = excluded.height,
         order_index = excluded.order_index,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at`
    );
    const containerKind = THEME_CONTAINER_KIND_BY_TABLE[table];
    for (const row of rows) {
      upsert.run(row.id, row.name, row.width, row.height, row.order, row.createdAt, row.updatedAt);
      this.upsertContainerSlide(
        row.slideId ?? `${row.id}:slide`,
        containerKind,
        row.id,
        row.width,
        row.height,
        row.background ?? null,
        row.createdAt,
        row.updatedAt,
      );
      this.replaceContainerElements(
        row.slideId ?? `${row.id}:slide`,
        this.normalizeContainerElementOwnership(row.elements, row.slideId ?? `${row.id}:slide`),
        row.updatedAt,
      );
    }
  },
});
