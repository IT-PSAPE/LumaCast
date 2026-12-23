import { nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { ItemType } from '@lumacast/composition';
import { defineMethods } from './define';
import { ITEM_TABLE_BY_TYPE } from './support';
import type { ThemeTableName } from './support';

/** Named SQL statements for this module. */
const SQL = {
  maxMaxorderOfImageAssets: `SELECT MAX(maxOrder) AS maxOrder FROM (
      SELECT MAX(order_index) AS maxOrder FROM image_assets
      UNION ALL SELECT MAX(order_index) FROM video_assets
      UNION ALL SELECT MAX(order_index) FROM audio_assets
    )`,
} as const;

type ItemTableName = typeof ITEM_TABLE_BY_TYPE[ItemType];

export interface OrderingInternals {
  normalizeSlideOrder(ownerColumn: 'presentation_id' | 'lyric_id', ownerId: Id): void;
  moveItemOrder(table: ItemTableName | 'playlists', id: Id, direction: 'up' | 'down'): Id[];
  normalizeItemOrder(table: ItemTableName | ThemeTableName): Id[];
  getNextOrderIndex(table: 'overlays' | 'automations' | ThemeTableName): number;
  normalizeOrderIndexWithinTransaction(table: 'overlays' | 'automations'): Id[];
  normalizeOrderIndex(table: 'overlays' | 'automations'): Id[];
  setFlatTableOrder(table: 'overlays' | 'automations', id: Id, newOrder: number, label: string): Id[];
  getNextMediaAssetOrderIndex(): number;
}

export const orderingInternals = defineMethods<OrderingInternals>({
  normalizeSlideOrder(ownerColumn: 'presentation_id' | 'lyric_id', ownerId: Id): void {
    const now = nowIso();
    this.db
      .prepare(
        `WITH ranked AS (
           SELECT id, ROW_NUMBER() OVER (ORDER BY order_index ASC, created_at ASC, id ASC) - 1 AS next_order
           FROM slides
           WHERE ${ownerColumn} = ?
         )
         UPDATE slides
         SET order_index = (SELECT next_order FROM ranked WHERE ranked.id = slides.id),
             updated_at = ?
         WHERE ${ownerColumn} = ?`
      )
      .run(ownerId, now, ownerId);
  },

  /** Generic same-table up/down neighbor swap, reused for the two item tables and `playlists`. */
  moveItemOrder(table: ItemTableName | 'playlists', id: Id, direction: 'up' | 'down'): Id[] {
    const current = this.db.prepare(`SELECT id, order_index FROM ${table} WHERE id = ?`).get(id) as { id: string; order_index: number } | undefined;
    if (!current) throw new Error(`Row not found in ${table}: ${id}`);

    const neighbor = direction === 'up'
      ? this.db.prepare(`SELECT id, order_index FROM ${table} WHERE order_index < ? ORDER BY order_index DESC LIMIT 1`).get(current.order_index)
      : this.db.prepare(`SELECT id, order_index FROM ${table} WHERE order_index > ? ORDER BY order_index ASC LIMIT 1`).get(current.order_index);
    if (!neighbor) return [];

    const n = neighbor as { id: string; order_index: number };
    const now = nowIso();
    this.db.transaction(() => {
      this.db.prepare(`UPDATE ${table} SET order_index = ?, updated_at = ? WHERE id = ?`).run(n.order_index, now, current.id);
      this.db.prepare(`UPDATE ${table} SET order_index = ?, updated_at = ? WHERE id = ?`).run(current.order_index, now, n.id);
    })();
    return [current.id, n.id];
  },

  /**
   * Densely renumbers one item or theme table's order_index 0..n after a delete, and returns every id
   * whose position changed. `updated_at` is left alone, as in `normalizeOrderIndexWithinTransaction`.
   */
  normalizeItemOrder(table: ItemTableName | ThemeTableName): Id[] {
    const rows = this.db.prepare(`SELECT id, order_index FROM ${table} ORDER BY order_index ASC, created_at ASC`).all() as Array<{ id: string; order_index: number }>;
    const update = this.db.prepare(`UPDATE ${table} SET order_index = ? WHERE id = ?`);
    const changed: Id[] = [];
    this.db.transaction(() => {
      rows.forEach((row, index) => {
        if (row.order_index === index) return;
        update.run(index, row.id);
        changed.push(row.id);
      });
    })();
    return changed;
  },

  /**
   * Next appended position for one of the flat, globally-ordered tables:
   * `overlays`/`automations` (which gained an `order_index` in the v28
   * `list-order-index` migration) and the three theme tables.
   */
  getNextOrderIndex(table: 'overlays' | 'automations' | ThemeTableName): number {
    const row = this.db.prepare(`SELECT MAX(order_index) AS maxOrder FROM ${table}`).get() as { maxOrder: number | null };
    return (row.maxOrder ?? -1) + 1;
  },

  /**
   * Renumbers `table` to a dense 0..n-1 `order_index`, preserving relative
   * order, and returns every id whose position changed so the caller can put
   * exactly those rows in its patch. `updated_at` is deliberately left alone:
   * a neighbour shifting up because something above it was deleted is not an
   * edit to that neighbour, and the automation list sorts stably without it.
   */
  normalizeOrderIndexWithinTransaction(table: 'overlays' | 'automations'): Id[] {
    const rows = this.db
      .prepare(`SELECT id, order_index FROM ${table} ORDER BY order_index ASC, created_at ASC, id ASC`)
      .all() as Array<{ id: string; order_index: number }>;
    const update = this.db.prepare(`UPDATE ${table} SET order_index = ? WHERE id = ?`);
    const changed: Id[] = [];
    rows.forEach((row, index) => {
      if (row.order_index === index) return;
      update.run(index, row.id);
      changed.push(row.id);
    });
    return changed;
  },

  normalizeOrderIndex(table: 'overlays' | 'automations'): Id[] {
    let changed: Id[] = [];
    this.db.transaction(() => {
      changed = this.normalizeOrderIndexWithinTransaction(table);
    })();
    return changed;
  },

  /**
   * Absolute-position reorder for `overlays`/`automations`: lifts the row out and
   * reinserts it at `newOrder`, then renumbers densely — the same
   * remove-then-insert semantics as setPlaylistOrder/movePlaylistRow, which is
   * exactly what a drag-and-drop drop index means. Out-of-range targets clamp
   * instead of throwing, and a no-op move returns an empty patch.
   */
  setFlatTableOrder(table: 'overlays' | 'automations', id: Id, newOrder: number, label: string): Id[] {
    const siblings = this.db
      .prepare(`SELECT id FROM ${table} ORDER BY order_index ASC, created_at ASC, id ASC`)
      .all() as Array<{ id: string }>;
    const currentIndex = siblings.findIndex((sibling) => sibling.id === id);
    if (currentIndex === -1) throw new Error(`${label} not found: ${id}`);

    const targetOrder = Math.max(0, Math.min(newOrder, siblings.length - 1));
    if (currentIndex === targetOrder) return [];

    const reordered = siblings.filter((_, index) => index !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const update = this.db.prepare(`UPDATE ${table} SET order_index = ? WHERE id = ?`);
    this.db.transaction(() => {
      reordered.forEach((sibling, index) => update.run(index, sibling.id));
    })();

    return reordered.map((sibling) => sibling.id);
  },

  getNextMediaAssetOrderIndex(): number {
    const row = this.db
      .prepare(
        SQL.maxMaxorderOfImageAssets
      )
      .get() as { maxOrder: number | null };
    return (row.maxOrder ?? -1) + 1;
  },
});
