import { isValidSlideTagColorKey } from '@lumacast/composition';
import type { SlideTag } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { SlideTagCreateInput, SlideTagUpdateInput, SlideTagAssignInput, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { chunkValues } from './support';

/** Named SQL statements for this module. */
const SQL = {
  selectSlideTags: `SELECT id, name, color_key, order_index, created_at, updated_at FROM slide_tags ORDER BY order_index ASC, created_at ASC, id ASC`,
  maxOrderIndexOfSlideTags: `SELECT MAX(order_index) AS maxOrder FROM slide_tags`,
  insertSlideTags: `INSERT INTO slide_tags (id, name, color_key, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  selectIdFromSlideTagsById: `SELECT id FROM slide_tags WHERE id = ?`,
  updateSlideTagsById: `UPDATE slide_tags
    SET name = COALESCE(?, name), color_key = COALESCE(?, color_key), updated_at = ?
    WHERE id = ?`,
  selectIdAndOrderIndexFromSlideTags: `SELECT id, order_index FROM slide_tags ORDER BY order_index ASC, created_at ASC, id ASC`,
  updateSlideTagsById2: `UPDATE slide_tags SET order_index = ?, updated_at = ? WHERE id = ?`,
  selectIdFromSlidesByTagId: `SELECT id FROM slides WHERE tag_id = ?`,
  deleteSlideTagsById: `DELETE FROM slide_tags WHERE id = ?`,
  upsertSlideTags: `INSERT INTO slide_tags (id, name, color_key, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      color_key = excluded.color_key,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

export interface SlideTagsApi {
  listSlideTags(): SlideTag[];
  createSlideTag(input: SlideTagCreateInput): SnapshotPatch;
  updateSlideTag(input: SlideTagUpdateInput): SnapshotPatch;
  deleteSlideTag(tagId: Id): SnapshotPatch;
  assignSlideTags(input: SlideTagAssignInput): SnapshotPatch;
}

export interface SlideTagsInternals {
  normalizeSlideTagOrder(): Id[];
  getSlideTagsByIds(ids: readonly Id[]): SlideTag[];
  mapSlideTagRow(
      row: { id: string; name: string; color_key: string; order_index: number; created_at: string; updated_at: string },
      operation: string,
    ): SlideTag;
  upsertSlideTagRows(rows: readonly SlideTag[] | undefined): void;
}

export const slideTagsApi = defineMethods<SlideTagsApi>({
  // ─── Slide Tags ───────────────────────────────────────────────────────

  listSlideTags(): SlideTag[] {
    const rows = this.db
      .prepare(SQL.selectSlideTags)
      .all() as Array<{ id: string; name: string; color_key: string; order_index: number; created_at: string; updated_at: string }>;
    return rows.map((row) => this.mapSlideTagRow(row, 'listSlideTags'));
  },

  createSlideTag(input: SlideTagCreateInput): SnapshotPatch {
    const name = input.name.trim();
    if (!name) throw new Error('Slide tag name must not be empty.');
    if (!isValidSlideTagColorKey(input.colorKey)) throw new Error(`Invalid slide tag color: ${input.colorKey}`);
    const now = nowIso();
    const tagId = createId();
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfSlideTags).get() as { maxOrder: number | null }).maxOrder ?? -1;
    this.db
      .prepare(SQL.insertSlideTags)
      .run(tagId, name, input.colorKey, currentOrder + 1, now, now);
    return this.buildPatch({ upsertSlideTagIds: [tagId] });
  },

  updateSlideTag(input: SlideTagUpdateInput): SnapshotPatch {
    const existing = this.db.prepare(SQL.selectIdFromSlideTagsById).get(input.id);
    if (!existing) throw new Error(`Slide tag not found: ${input.id}`);
    if (input.name === undefined && input.colorKey === undefined && input.order === undefined) return this.buildPatch({});
    if (input.name !== undefined && !input.name.trim()) throw new Error('Slide tag name must not be empty.');
    if (input.colorKey !== undefined && !isValidSlideTagColorKey(input.colorKey)) {
      throw new Error(`Invalid slide tag color: ${input.colorKey}`);
    }
    if (input.order !== undefined && !Number.isFinite(input.order)) throw new Error('Slide tag order must be finite.');

    const now = nowIso();
    const affectedIds = new Set<Id>([input.id]);
    const tx = this.db.transaction(() => {
      if (input.name !== undefined || input.colorKey !== undefined) {
        this.db.prepare(
          SQL.updateSlideTagsById
        ).run(input.name?.trim() ?? null, input.colorKey ?? null, now, input.id);
      }

      if (input.order !== undefined) {
        const tags = this.db
          .prepare(SQL.selectIdAndOrderIndexFromSlideTags)
          .all() as Array<{ id: string; order_index: number }>;
        const moved = tags.find((tag) => tag.id === input.id);
        if (!moved) throw new Error(`Slide tag not found: ${input.id}`);
        const reordered = tags.filter((tag) => tag.id !== input.id);
        const target = Math.max(0, Math.min(Math.trunc(input.order), reordered.length));
        reordered.splice(target, 0, moved);
        const updateOrder = this.db.prepare(SQL.updateSlideTagsById2);
        reordered.forEach((tag, index) => {
          if (tag.order_index === index) return;
          updateOrder.run(index, now, tag.id);
          affectedIds.add(tag.id);
        });
      }
    });
    tx();
    return this.buildPatch({ upsertSlideTagIds: [...affectedIds] });
  },

  deleteSlideTag(tagId: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromSlideTagsById).get(tagId);
    if (!exists) throw new Error(`Slide tag not found: ${tagId}`);
    const affectedSlideIds = this.db
      .prepare(SQL.selectIdFromSlidesByTagId)
      .all(tagId) as Array<{ id: string }>;
    const slideIds = affectedSlideIds.map((row) => row.id);

    let reorderedTagIds: Id[] = [];
    const tx = this.db.transaction(() => {
      const now = nowIso();
      for (const idChunk of chunkValues(slideIds)) {
        const placeholders = idChunk.map(() => '?').join(',');
        this.db.prepare(`UPDATE slides SET tag_id = NULL, updated_at = ? WHERE id IN (${placeholders})`).run(now, ...idChunk);
      }
      this.db.prepare(SQL.deleteSlideTagsById).run(tagId);
      reorderedTagIds = this.normalizeSlideTagOrder();
    });
    tx();

    return this.buildPatch({
      deletedSlideTagIds: [tagId],
      upsertSlideIds: slideIds,
      upsertSlideTagIds: reorderedTagIds,
    });
  },

  assignSlideTags(input: SlideTagAssignInput): SnapshotPatch {
    const slideIds = [...new Set(input.slideIds)];
    if (slideIds.length === 0) return this.buildPatch({});

    if (input.tagId !== null) {
      const tagExists = this.db.prepare(SQL.selectIdFromSlideTagsById).get(input.tagId);
      if (!tagExists) throw new Error(`Slide tag not found: ${input.tagId}`);
    }

    const existingIds = new Set(chunkValues(slideIds).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return (this.db.prepare(
        `SELECT id FROM slides
         WHERE id IN (${placeholders}) AND (presentation_id IS NOT NULL OR lyric_id IS NOT NULL)`
      ).all(...idChunk) as Array<{ id: string }>).map((row) => row.id);
    }));
    const missingIds = slideIds.filter((id) => !existingIds.has(id));
    if (missingIds.length > 0) throw new Error(`Slide not found or cannot be tagged: ${missingIds.join(', ')}`);

    const now = nowIso();
    const tx = this.db.transaction(() => {
      for (const idChunk of chunkValues(slideIds)) {
        const placeholders = idChunk.map(() => '?').join(',');
        this.db
          .prepare(`UPDATE slides SET tag_id = ?, updated_at = ? WHERE id IN (${placeholders})`)
          .run(input.tagId, now, ...idChunk);
      }
    });
    tx();

    return this.buildPatch({
      upsertSlideIds: slideIds,
    });
  },
});

export const slideTagsInternals = defineMethods<SlideTagsInternals>({
  normalizeSlideTagOrder(): Id[] {
    const tags = this.db
      .prepare(SQL.selectIdAndOrderIndexFromSlideTags)
      .all() as Array<{ id: string; order_index: number }>;
    const now = nowIso();
    const changed: Id[] = [];
    tags.forEach((tag, index) => {
      if (tag.order_index === index) return;
      this.db.prepare(SQL.updateSlideTagsById2).run(index, now, tag.id);
      changed.push(tag.id);
    });
    return changed;
  },

  getSlideTagsByIds(ids: readonly Id[]): SlideTag[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db.prepare(
        `SELECT id, name, color_key, order_index, created_at, updated_at
         FROM slide_tags WHERE id IN (${placeholders})`
      ).all(...idChunk) as Array<{ id: string; name: string; color_key: string; order_index: number; created_at: string; updated_at: string }>;
    });
    return rows
      .sort((left, right) => left.order_index - right.order_index || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id))
      .map((row) => this.mapSlideTagRow(row, 'getSlideTagsByIds'));
  },

  mapSlideTagRow(
    row: { id: string; name: string; color_key: string; order_index: number; created_at: string; updated_at: string },
    operation: string,
  ): SlideTag {
    if (!isValidSlideTagColorKey(row.color_key)) {
      throw new Error(`[persisted/${operation}] slide_tags.${row.id}.color_key: invalid slide tag color ${JSON.stringify(row.color_key)}`);
    }
    return {
      id: row.id,
      name: row.name,
      colorKey: row.color_key,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  },

  upsertSlideTagRows(rows: readonly SlideTag[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertSlideTags
    );
    for (const row of rows) {
      upsert.run(row.id, row.name, row.colorKey, row.order, row.createdAt, row.updatedAt);
    }
  },
});
