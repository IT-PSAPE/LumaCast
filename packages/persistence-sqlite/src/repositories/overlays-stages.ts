import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeOverlayAnimationJson } from '@lumacast/protocol';
import type { OverlayCreateInput, OverlayUpdateInput, StageCreateInput, StageUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import type { SlideElement, Overlay, Stage } from '@lumacast/composition';
import { defineMethods } from './define';
import type { SizedContainerRow } from './support';
import { DEFAULT_W, DEFAULT_H, persistedContext, normalizeOverlayAnimation, byListOrder, queryByIds, SIZED_CONTAINER_COLUMNS, toSizedContainer, upsertSql } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertOverlays: `INSERT INTO overlays (id, name, enabled, animation_json, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  selectOverlaysById: `SELECT id, name, animation_json FROM overlays WHERE id = ?`,
  updateOverlaysById: `UPDATE overlays
    SET name = ?, animation_json = ?, updated_at = ?
    WHERE id = ?`,
  updateOverlaysById2: `UPDATE overlays SET enabled = ?, updated_at = ? WHERE id = ?`,
  deleteOverlaysById: `DELETE FROM overlays WHERE id = ?`,
  selectStages: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM stages`,
  insertStages: `INSERT INTO stages (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  selectStagesById: `SELECT id, name, width, height, order_index FROM stages WHERE id = ?`,
  updateStagesById: `UPDATE stages
    SET name = ?, width = ?, height = ?, updated_at = ?
    WHERE id = ?`,
  selectIdFromStagesById: `SELECT id FROM stages WHERE id = ?`,
  deleteStagesById: `DELETE FROM stages WHERE id = ?`,
  selectIdFromStages: `SELECT id FROM stages ORDER BY order_index ASC`,
  selectIdFromStages2: `SELECT id FROM stages ORDER BY order_index ASC, created_at ASC, id ASC`,
  updateStagesById2: `UPDATE stages SET order_index = ? WHERE id = ?`,
  selectStagesById2: `SELECT id, name, width, height FROM stages WHERE id = ?`,
  selectIdAndOrderIndexFromStages: `SELECT id, order_index FROM stages ORDER BY order_index ASC, created_at ASC, id ASC`,
  upsertOverlays: upsertSql('overlays', ['id', 'name', 'enabled', 'animation_json', 'order_index', 'created_at', 'updated_at']),
  upsertStages: upsertSql('stages', ['id', 'name', 'width', 'height', 'order_index', 'created_at', 'updated_at']),
} as const;

export interface OverlaysStagesApi {
  createOverlay(input: OverlayCreateInput): SnapshotPatch;
  updateOverlay(input: OverlayUpdateInput): SnapshotPatch;
  setOverlayEnabled(overlayId: Id, enabled: boolean): SnapshotPatch;
  deleteOverlay(overlayId: Id): SnapshotPatch;
  /** Absolute-position reorder of the overlay list (v28 `order_index`). */
  setOverlayOrder(overlayId: Id, newOrder: number): SnapshotPatch;
  createStage(input: StageCreateInput): SnapshotPatch;
  updateStage(input: StageUpdateInput): SnapshotPatch;
  deleteStage(stageId: Id): SnapshotPatch;
  /**
   * Absolute-position reorder of the stage list. `stages.order_index` has
   * existed since v8; until the list panels became drag-reorderable nothing
   * ever wrote it after creation.
   */
  setStageOrder(stageId: Id, newOrder: number): SnapshotPatch;
  duplicateStage(stageId: Id): SnapshotPatch;
}

interface OverlayRow {
  id: string;
  name: string;
  enabled: number;
  animation_json: string;
  order_index: number;
  created_at: string;
  updated_at: string;
}

const SELECT_OVERLAYS = 'SELECT id, name, enabled, animation_json, order_index, created_at, updated_at FROM overlays';

export interface OverlaysStagesInternals {
  toOverlays(rows: OverlayRow[], operation: string): Overlay[];
  getOverlaysByIds(ids: Id[]): Overlay[];
  getOverlays(): Overlay[];
  getStages(): Stage[];
  getStagesByIds(ids: Id[]): Stage[];
  normalizeStageOrder(): void;
  upsertOverlayRows(rows: readonly Overlay[] | undefined): void;
  upsertStageRows(rows: readonly Stage[] | undefined): void;
}

export const overlaysStagesApi = defineMethods<OverlaysStagesApi>({
  createOverlay(input: OverlayCreateInput): SnapshotPatch {
    const now = nowIso();
    const overlayId = createId();
    const slideId = `${overlayId}:slide`;
    // New container — regenerate element IDs so cloned/duplicated input
    // can't collide with the source overlay's existing slide_elements rows.
    const elements = (input.elements ?? []).map((el) => ({ ...el, id: createId(), slideId }));

    const nextOrder = this.getNextOrderIndex('overlays');

    this.db.transaction(() => {
      this.db
        .prepare(
          SQL.insertOverlays
        )
        .run(
          overlayId,
          input.name,
          1,
          JSON.stringify(normalizeOverlayAnimation(input.animation ?? { kind: 'none', durationMs: 0, autoClearDurationMs: null })),
          nextOrder,
          now,
          now,
        );
      this.createContainerSlide(slideId, 'overlay', overlayId, DEFAULT_W, DEFAULT_H, now);
      this.replaceContainerElements(slideId, elements, now);
    })();

    return this.buildPatch({ upsertOverlayIds: [overlayId] });
  },

  updateOverlay(input: OverlayUpdateInput): SnapshotPatch {
    const existing = this.db
      .prepare(SQL.selectOverlaysById)
      .get(input.id) as
      | {
      id: string;
      name: string;
      animation_json: string;
      }
      | undefined;

    if (!existing) throw new Error(`Overlay not found: ${input.id}`);

    const slideId = `${input.id}:slide`;
    const now = nowIso();
    this.db.transaction(() => {
      if (input.elements !== undefined) {
        this.replaceContainerElements(slideId, input.elements, now);
      }
      this.db
        .prepare(
          SQL.updateOverlaysById
        )
        .run(
          input.name ?? existing.name,
          JSON.stringify(normalizeOverlayAnimation(input.animation ?? decodeOverlayAnimationJson(existing.animation_json, persistedContext('updateOverlay', `overlays.${existing.id}.animation_json`)))),
          now,
          input.id,
        );
    })();

    return this.buildPatch({ upsertOverlayIds: [input.id] });
  },

  setOverlayEnabled(overlayId: Id, enabled: boolean): SnapshotPatch {
    this.db
      .prepare(SQL.updateOverlaysById2)
      .run(enabled ? 1 : 0, nowIso(), overlayId);
    return this.buildPatch({ upsertOverlayIds: [overlayId] });
  },

  deleteOverlay(overlayId: Id): SnapshotPatch {
    const slideId = `${overlayId}:slide`;
    this.db.transaction(() => {
      // Drop the owning slide first (its overlay_id FK references the overlay).
      this.deleteContainerSlide(slideId);
      this.db.prepare(SQL.deleteOverlaysById).run(overlayId);
    })();
    const upsertOverlayIds = this.normalizeOrderIndex('overlays');
    return this.buildPatch({ deletedOverlayIds: [overlayId], upsertOverlayIds });
  },

  /** Absolute-position reorder of the overlay list (v28 `order_index`). */
  setOverlayOrder(overlayId: Id, newOrder: number): SnapshotPatch {
    const upsertOverlayIds = this.setFlatTableOrder('overlays', overlayId, newOrder, 'Overlay');
    return this.buildPatch({ upsertOverlayIds });
  },

  // ─── Stages ───────────────────────────────────────────────────────
  // A Stage is a named container of SlideElement[] that maps to its own NDI
  // sender. Schema mirrors themes (no kind, no theme-application links).

  createStage(input: StageCreateInput): SnapshotPatch {
    const now = nowIso();
    const stageId = createId();
    const slideId = `${stageId}:slide`;
    // New container — regenerate element IDs so cloned input can't collide
    // with the source stage's existing slide_elements rows.
    const elements = (input.elements ?? []).map((el) => ({ ...el, id: createId(), slideId }));
    const width = input.width ?? 1920;
    const height = input.height ?? 1080;
    const nextOrderRow = this.db
      .prepare(SQL.selectStages)
      .get() as { next_order: number };

    this.db.transaction(() => {
      this.db
        .prepare(
          SQL.insertStages
        )
        .run(stageId, input.name, width, height, nextOrderRow.next_order, now, now);
      this.createContainerSlide(slideId, 'stage', stageId, width, height, now);
      this.replaceContainerElements(slideId, elements, now);
    })();

    return this.buildPatch({ upsertStageIds: [stageId] });
  },

  updateStage(input: StageUpdateInput): SnapshotPatch {
    const existing = this.db
      .prepare(SQL.selectStagesById)
      .get(input.id) as
      | {
        id: string;
        name: string;
        width: number;
        height: number;
        order_index: number;
      }
      | undefined;

    if (!existing) throw new Error(`Stage not found: ${input.id}`);

    const slideId = `${input.id}:slide`;
    const now = nowIso();
    const width = input.width ?? existing.width;
    const height = input.height ?? existing.height;
    this.db.transaction(() => {
      if (input.elements !== undefined) {
        this.replaceContainerElements(slideId, input.elements, now);
      }
      if (input.width !== undefined || input.height !== undefined) {
        this.updateContainerSlideGeometry(slideId, width, height, now);
      }
      this.db
        .prepare(
          SQL.updateStagesById
        )
        .run(
          input.name ?? existing.name,
          width,
          height,
          now,
          input.id,
        );
    })();

    return this.buildPatch({ upsertStageIds: [input.id] });
  },

  deleteStage(stageId: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromStagesById).get(stageId);
    if (!exists) throw new Error(`Stage not found: ${stageId}`);
    const slideId = `${stageId}:slide`;
    this.db.transaction(() => {
      // Drop the owning slide first (its stage_id FK references the stage).
      this.deleteContainerSlide(slideId);
      this.db.prepare(SQL.deleteStagesById).run(stageId);
    })();
    this.normalizeStageOrder();
    const remainingStageIds = (this.db.prepare(SQL.selectIdFromStages).all() as Array<{ id: string }>).map((row) => row.id);
    return this.buildPatch({ deletedStageIds: [stageId], upsertStageIds: remainingStageIds });
  },

  /**
   * Absolute-position reorder of the stage list. `stages.order_index` has
   * existed since v8; until the list panels became drag-reorderable nothing
   * ever wrote it after creation.
   */
  setStageOrder(stageId: Id, newOrder: number): SnapshotPatch {
    const siblings = this.db
      .prepare(SQL.selectIdFromStages2)
      .all() as Array<{ id: string }>;
    const currentIndex = siblings.findIndex((sibling) => sibling.id === stageId);
    if (currentIndex === -1) throw new Error(`Stage not found: ${stageId}`);

    const targetOrder = Math.max(0, Math.min(newOrder, siblings.length - 1));
    if (currentIndex === targetOrder) return this.buildPatch({});

    const reordered = siblings.filter((_, index) => index !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const update = this.db.prepare(SQL.updateStagesById2);
    this.db.transaction(() => {
      reordered.forEach((sibling, index) => update.run(index, sibling.id));
    })();

    return this.buildPatch({ upsertStageIds: reordered.map((sibling) => sibling.id) });
  },

  duplicateStage(stageId: Id): SnapshotPatch {
    const existing = this.db
      .prepare(SQL.selectStagesById2)
      .get(stageId) as
      | { id: string; name: string; width: number; height: number }
      | undefined;

    if (!existing) throw new Error(`Stage not found: ${stageId}`);

    const now = nowIso();
    const newId = createId();
    const newSlideId = `${newId}:slide`;
    const nextOrderRow = this.db
      .prepare(SQL.selectStages)
      .get() as { next_order: number };
    const sourceSlideId = `${existing.id}:slide`;
    const sourceElements = this.getSlideElementsBySlideId(sourceSlideId);
    const clonedElements: SlideElement[] = sourceElements.map((element) => ({
      ...element,
      id: createId(),
      slideId: newSlideId,
      createdAt: now,
      updatedAt: now,
    }));

    this.db.transaction(() => {
      this.db
        .prepare(
          SQL.insertStages
        )
        .run(newId, `${existing.name} copy`, existing.width, existing.height, nextOrderRow.next_order, now, now);
      this.createContainerSlide(newSlideId, 'stage', newId, existing.width, existing.height, now);
      this.replaceContainerElements(newSlideId, clonedElements, now);
    })();

    return this.buildPatch({ upsertStageIds: [newId] });
  },
});

export const overlaysStagesInternals = defineMethods<OverlaysStagesInternals>({
  getOverlaysByIds(ids: Id[]): Overlay[] {
    if (ids.length === 0) return [];
    const rows = queryByIds<OverlayRow>(this.db, ids, (placeholders) => `${SELECT_OVERLAYS} WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC, id ASC`).sort(byListOrder);
    return this.toOverlays(rows, 'getOverlaysByIds');
  },

  getOverlays(): Overlay[] {
    return this.toOverlays(this.db.prepare(`${SELECT_OVERLAYS} ORDER BY order_index ASC, created_at ASC, id ASC`).all<OverlayRow>(), 'getOverlays');
  },

  toOverlays(rows: OverlayRow[], operation: string): Overlay[] {
    return this.withContainerSlides(rows, operation, (row, slide) => ({
      id: row.id,
      slideId: slide.slideId,
      name: row.name,
      enabled: row.enabled === 1,
      order: row.order_index,
      elements: slide.elements,
      background: slide.background,
      animation: normalizeOverlayAnimation(decodeOverlayAnimationJson(row.animation_json, persistedContext(operation, `overlays.${row.id}.animation_json`))),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getStages(): Stage[] {
    const rows = this.db
      .prepare(`SELECT ${SIZED_CONTAINER_COLUMNS} FROM stages ORDER BY order_index ASC, created_at ASC`)
      .all<SizedContainerRow>();
    return this.withContainerSlides(rows, 'getStages', toSizedContainer);
  },

  getStagesByIds(ids: Id[]): Stage[] {
    if (ids.length === 0) return [];
    const rows = queryByIds<SizedContainerRow>(this.db, ids, (placeholders) => `SELECT ${SIZED_CONTAINER_COLUMNS} FROM stages WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC`).sort(byListOrder);
    return this.withContainerSlides(rows, 'getStagesByIds', toSizedContainer);
  },

  normalizeStageOrder(): void {
    const rows = this.db.prepare(SQL.selectIdAndOrderIndexFromStages).all() as Array<{ id: string; order_index: number }>;
    const update = this.db.prepare(SQL.updateStagesById2);
    this.db.transaction(() => {
      rows.forEach((row, index) => {
        if (row.order_index === index) return;
        update.run(index, row.id);
      });
    })();
  },

  upsertOverlayRows(rows: readonly Overlay[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertOverlays
    );
    for (const row of rows) {
      const slideId = row.slideId ?? `${row.id}:slide`;
      upsert.run(
        row.id,
        row.name,
        row.enabled ? 1 : 0,
        JSON.stringify(normalizeOverlayAnimation(row.animation)),
        row.order ?? 0,
        row.createdAt,
        row.updatedAt,
      );
      this.upsertContainerSlide(slideId, 'overlay', row.id, DEFAULT_W, DEFAULT_H, row.background ?? null, row.createdAt, row.updatedAt);
      this.replaceContainerElements(slideId, this.normalizeContainerElementOwnership(row.elements, slideId), row.updatedAt);
    }
  },

  upsertStageRows(rows: readonly Stage[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertStages
    );
    for (const row of rows) {
      const slideId = row.slideId ?? `${row.id}:slide`;
      upsert.run(row.id, row.name, row.width, row.height, row.order ?? 0, row.createdAt, row.updatedAt);
      this.upsertContainerSlide(slideId, 'stage', row.id, row.width, row.height, row.background ?? null, row.createdAt, row.updatedAt);
      this.replaceContainerElements(slideId, this.normalizeContainerElementOwnership(row.elements, slideId), row.updatedAt);
    }
  },
});
