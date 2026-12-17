import { makePlaylistItemReference, parsePlaylistItemReference, toPlaylistItemOwnerColumns } from '@lumacast/composition';
import type { PlaylistItemOwnerColumns, PlaylistItemReference, ItemRef, Playlist, PlaylistItemEntry, PlaylistSeparator, PlaylistRow } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { chunkValues } from './support';

/** Named SQL statements for this module. */
const SQL = {
  maxOrderIndexOfPlaylists: `SELECT MAX(order_index) AS maxOrder FROM playlists`,
  insertPlaylists: `INSERT INTO playlists (id, name, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  updatePlaylistsIconById: `UPDATE playlists SET icon = ?, updated_at = ? WHERE id = ?`,
  selectIdFromPlaylistsById: `SELECT id FROM playlists WHERE id = ?`,
  maxOrderIndexOfPlaylistEntriesByPlaylistId: `SELECT MAX(order_index) AS maxOrder FROM playlist_entries WHERE playlist_id = ?`,
  insertPlaylistEntries: `INSERT INTO playlist_entries (id, playlist_id, kind, label, color_key, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  updatePlaylistEntriesByIdAndKind: `UPDATE playlist_entries SET label = ?, updated_at = ? WHERE id = ? AND kind = 'separator'`,
  updatePlaylistEntriesByIdAndKind2: `UPDATE playlist_entries SET color_key = ?, updated_at = ? WHERE id = ? AND kind = 'separator'`,
  selectIdAndPlaylistIdFromPlaylistEntriesById: `SELECT id, playlist_id FROM playlist_entries WHERE id = ?`,
  selectIdFromPlaylistEntriesByPlaylistId: `SELECT id FROM playlist_entries WHERE playlist_id = ? ORDER BY order_index ASC`,
  updatePlaylistEntriesById: `UPDATE playlist_entries SET order_index = ?, updated_at = ? WHERE id = ?`,
  deletePlaylistEntriesById: `DELETE FROM playlist_entries WHERE id = ?`,
  selectIdAndOrderIndexFromPlaylists: `SELECT id, order_index FROM playlists ORDER BY order_index ASC, created_at ASC`,
  updatePlaylistsById: `UPDATE playlists SET order_index = ?, updated_at = ? WHERE id = ?`,
  selectIdFromPlaylistEntriesByPlaylistId2: `SELECT id FROM playlist_entries WHERE playlist_id = ?`,
  deletePlaylistEntriesByPlaylistId: `DELETE FROM playlist_entries WHERE playlist_id = ?`,
  deletePlaylistsById: `DELETE FROM playlists WHERE id = ?`,
  updatePlaylistsById2: `UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?`,
  countPlaylistEntriesByPlaylistId: `SELECT COUNT(*) AS count FROM playlist_entries WHERE playlist_id = ?`,
  updatePlaylistEntriesByPlaylistId: `UPDATE playlist_entries SET order_index = order_index + 1, updated_at = ? WHERE playlist_id = ? AND order_index >= ?`,
  insertPlaylistEntries2: `INSERT INTO playlist_entries (id, playlist_id, kind, presentation_id, lyric_id, order_index, created_at, updated_at)
    VALUES (?, ?, 'item', ?, ?, ?, ?, ?)`,
  selectIdAndOrderIndexFromPlaylistEntriesByPlaylistId: `SELECT id, order_index FROM playlist_entries WHERE playlist_id = ? ORDER BY order_index ASC, created_at ASC`,
  selectPlaylists: `SELECT id, name, icon, order_index, created_at, updated_at FROM playlists ORDER BY order_index ASC, created_at ASC`,
  selectPlaylistEntriesByPlaylistId: `SELECT id, playlist_id, kind, presentation_id, lyric_id, label, color_key, order_index, created_at, updated_at
    FROM playlist_entries WHERE playlist_id = ? ORDER BY order_index ASC`,
  selectPlaylistEntries: `SELECT pe.id, pe.playlist_id, pe.kind, pe.presentation_id, pe.lyric_id, pe.label, pe.color_key, pe.order_index, pe.created_at, pe.updated_at
    FROM playlist_entries pe
    JOIN playlists p ON p.id = pe.playlist_id
    ORDER BY p.order_index ASC, p.created_at ASC, pe.order_index ASC`,
  upsertPlaylists: `INSERT INTO playlists (id, name, icon, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      icon = excluded.icon,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertPlaylistEntries: `INSERT INTO playlist_entries
     (id, playlist_id, kind, presentation_id, lyric_id, label, color_key, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      playlist_id = excluded.playlist_id,
      kind = excluded.kind,
      presentation_id = excluded.presentation_id,
      lyric_id = excluded.lyric_id,
      label = excluded.label,
      color_key = excluded.color_key,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

export interface PlaylistsApi {
  createPlaylist(name: string): SnapshotPatch;
  createSeparator(playlistId: Id, label: string): SnapshotPatch;
  renameSeparator(id: Id, label: string): SnapshotPatch;
  setSeparatorColor(id: Id, colorKey: string | null): SnapshotPatch;
  /** Absolute-position reorder within a playlist's flat row list — works on an item entry or a separator alike. */
  movePlaylistRow(rowId: Id, newOrder: number): SnapshotPatch;
  /** Detaches any row (item entry or separator) from its playlist. Never deletes the underlying Presentation or Lyric. */
  removePlaylistRow(rowId: Id): SnapshotPatch;
  /** Attaches an EXISTING item to a playlist as a new row. Appends when `position` is omitted. */
  addItemToPlaylist(playlistId: Id, itemRef: ItemRef, position?: number): SnapshotPatch;
  movePlaylist(id: Id, direction: 'up' | 'down'): SnapshotPatch;
  setPlaylistOrder(playlistId: Id, newOrder: number): SnapshotPatch;
  deletePlaylist(id: Id): SnapshotPatch;
  renamePlaylist(id: Id, name: string): SnapshotPatch;
  /** Sets the playlist's icon (a kebab-case icon name), or clears it back to the default with null. */
  setPlaylistIcon(id: Id, icon: string | null): SnapshotPatch;
}

export interface PlaylistsInternals {
  cascadeDeleteItemPlaylistRows(ownerColumn: 'presentation_id' | 'lyric_id', itemId: Id): { deletedIds: Id[]; upsertIds: Id[] };
  insertPlaylistItemRow(playlistId: Id, itemRef: ItemRef, position?: number): Id;
  normalizePlaylistRowOrder(playlistId: Id): Id[];
  getPlaylists(): Playlist[];
  getPlaylistsByIds(ids: Id[]): Playlist[];
  toPlaylistRow(row: {
      id: string;
      playlist_id: string;
      kind: 'item' | 'separator';
      presentation_id: string | null;
      lyric_id: string | null;
      label: string | null;
      color_key: string | null;
      order_index: number;
      created_at: string;
      updated_at: string;
    }): PlaylistRow;
  getPlaylistRows(playlistId: Id): PlaylistRow[];
  getAllPlaylistRows(): PlaylistRow[];
  getPlaylistRowsByIds(ids: Id[]): PlaylistRow[];
  upsertPlaylistRows(rows: readonly Playlist[] | undefined): void;
  upsertPlaylistEntryRows(rows: readonly PlaylistRow[] | undefined): void;
}

export const playlistsApi = defineMethods<PlaylistsApi>({
  createPlaylist(name: string): SnapshotPatch {
    const now = nowIso();
    const id = createId();
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfPlaylists).get() as { maxOrder: number | null }).maxOrder ?? -1;
    this.db
      .prepare(SQL.insertPlaylists)
      .run(id, name, currentOrder + 1, now, now);
    return this.buildPatch({ upsertPlaylistIds: [id] });
  },

  createSeparator(playlistId: Id, label: string): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromPlaylistsById).get(playlistId);
    if (!exists) throw new Error(`Playlist not found: ${playlistId}`);
    const now = nowIso();
    const id = createId();
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfPlaylistEntriesByPlaylistId).get(playlistId) as { maxOrder: number | null }).maxOrder ?? -1;
    this.db
      .prepare(
        SQL.insertPlaylistEntries
      )
      .run(id, playlistId, 'separator', label, null, currentOrder + 1, now, now);
    return this.buildPatch({ upsertPlaylistEntryIds: [id] });
  },

  renameSeparator(id: Id, label: string): SnapshotPatch {
    const result = this.db
      .prepare(SQL.updatePlaylistEntriesByIdAndKind)
      .run(label, nowIso(), id);
    if (result.changes === 0) throw new Error(`Separator not found: ${id}`);
    return this.buildPatch({ upsertPlaylistEntryIds: [id] });
  },

  setSeparatorColor(id: Id, colorKey: string | null): SnapshotPatch {
    const result = this.db
      .prepare(SQL.updatePlaylistEntriesByIdAndKind2)
      .run(colorKey, nowIso(), id);
    if (result.changes === 0) throw new Error(`Separator not found: ${id}`);
    return this.buildPatch({ upsertPlaylistEntryIds: [id] });
  },

  /** Absolute-position reorder within a playlist's flat row list — works on an item entry or a separator alike. */
  movePlaylistRow(rowId: Id, newOrder: number): SnapshotPatch {
    const current = this.db.prepare(SQL.selectIdAndPlaylistIdFromPlaylistEntriesById).get(rowId) as { id: string; playlist_id: string } | undefined;
    if (!current) throw new Error(`Playlist row not found: ${rowId}`);

    const siblings = this.db
      .prepare(SQL.selectIdFromPlaylistEntriesByPlaylistId)
      .all(current.playlist_id) as Array<{ id: string }>;
    const currentIndex = siblings.findIndex((sibling) => sibling.id === rowId);
    if (currentIndex === -1) return this.buildPatch({});

    const maxOrder = siblings.length - 1;
    const targetOrder = Math.max(0, Math.min(newOrder, maxOrder));
    if (currentIndex === targetOrder) return this.buildPatch({});

    const reordered = siblings.filter((_, index) => index !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const now = nowIso();
    const tx = this.db.transaction(() => {
      reordered.forEach((sibling, index) => {
        this.db.prepare(SQL.updatePlaylistEntriesById).run(index, now, sibling.id);
      });
    });
    tx();

    return this.buildPatch({ upsertPlaylistEntryIds: reordered.map((sibling) => sibling.id) });
  },

  /** Detaches any row (item entry or separator) from its playlist. Never deletes the underlying Presentation or Lyric. */
  removePlaylistRow(rowId: Id): SnapshotPatch {
    const row = this.db.prepare(SQL.selectIdAndPlaylistIdFromPlaylistEntriesById).get(rowId) as { id: string; playlist_id: string } | undefined;
    if (!row) return this.buildPatch({});
    this.db.prepare(SQL.deletePlaylistEntriesById).run(rowId);
    const changedIds = this.normalizePlaylistRowOrder(row.playlist_id);
    return this.buildPatch({ deletedPlaylistEntryIds: [rowId], upsertPlaylistEntryIds: changedIds });
  },

  /** Attaches an EXISTING item to a playlist as a new row. Appends when `position` is omitted. */
  addItemToPlaylist(playlistId: Id, itemRef: ItemRef, position?: number): SnapshotPatch {
    const playlistExists = this.db.prepare(SQL.selectIdFromPlaylistsById).get(playlistId);
    if (!playlistExists) throw new Error(`Playlist not found: ${playlistId}`);
    const owner = this.resolveItemOwnerRow(itemRef.id);
    if (!owner || owner.type !== itemRef.type) throw new Error(`Item not found: ${itemRef.type} ${itemRef.id}`);

    this.insertPlaylistItemRow(playlistId, itemRef, position);
    return this.buildPatch({ upsertPlaylistEntryIds: this.getPlaylistRows(playlistId).map((row) => row.id) });
  },

  movePlaylist(id: Id, direction: 'up' | 'down'): SnapshotPatch {
    const touchedIds = this.moveItemOrder('playlists', id, direction);
    return touchedIds.length > 0 ? this.buildPatch({ upsertPlaylistIds: touchedIds }) : this.buildPatch({});
  },

  setPlaylistOrder(playlistId: Id, newOrder: number): SnapshotPatch {
    const now = nowIso();
    const siblings = this.db
      .prepare(SQL.selectIdAndOrderIndexFromPlaylists)
      .all() as Array<{ id: string; order_index: number }>;

    const currentIndex = siblings.findIndex((sibling) => sibling.id === playlistId);
    if (currentIndex === -1) throw new Error(`Playlist not found: ${playlistId}`);

    const maxOrder = siblings.length - 1;
    const targetOrder = Math.max(0, Math.min(newOrder, maxOrder));
    if (currentIndex === targetOrder) return this.buildPatch({});

    const reordered = siblings.filter((_, index) => index !== currentIndex);
    reordered.splice(targetOrder, 0, siblings[currentIndex]);

    const tx = this.db.transaction(() => {
      reordered.forEach((sibling, index) => {
        this.db.prepare(SQL.updatePlaylistsById).run(index, now, sibling.id);
      });
    });
    tx();

    return this.buildPatch({ upsertPlaylistIds: reordered.map((sibling) => sibling.id) });
  },

  deletePlaylist(id: Id): SnapshotPatch {
    const deletedPlaylistEntryIds = (this.db.prepare(SQL.selectIdFromPlaylistEntriesByPlaylistId2).all(id) as Array<{ id: string }>).map((row) => row.id);
    const tx = this.db.transaction((playlistId: Id) => {
      this.db.prepare(SQL.deletePlaylistEntriesByPlaylistId).run(playlistId);
      this.db.prepare(SQL.deletePlaylistsById).run(playlistId);
    });
    tx(id);
    return this.buildPatch({ deletedPlaylistIds: [id], deletedPlaylistEntryIds });
  },

  renamePlaylist(id: Id, name: string): SnapshotPatch {
    const result = this.db.prepare(SQL.updatePlaylistsById2).run(name, nowIso(), id);
    if (result.changes === 0) throw new Error(`Playlist not found: ${id}`);
    return this.buildPatch({ upsertPlaylistIds: [id] });
  },

  setPlaylistIcon(id: Id, icon: string | null): SnapshotPatch {
    const result = this.db.prepare(SQL.updatePlaylistsIconById).run(icon, nowIso(), id);
    if (result.changes === 0) throw new Error(`Playlist not found: ${id}`);
    return this.buildPatch({ upsertPlaylistIds: [id] });
  },
});

export const playlistsInternals = defineMethods<PlaylistsInternals>({
  /** Detaches every playlist row referencing `itemId` (owner column `ownerColumn`) and densifies each affected playlist's remaining order. */
  cascadeDeleteItemPlaylistRows(ownerColumn: 'presentation_id' | 'lyric_id', itemId: Id): { deletedIds: Id[]; upsertIds: Id[] } {
    const rows = this.db.prepare(`SELECT id, playlist_id FROM playlist_entries WHERE ${ownerColumn} = ?`).all(itemId) as Array<{ id: string; playlist_id: string }>;
    if (rows.length === 0) return { deletedIds: [], upsertIds: [] };
    this.db.prepare(`DELETE FROM playlist_entries WHERE ${ownerColumn} = ?`).run(itemId);
    const affectedPlaylistIds = new Set(rows.map((row) => row.playlist_id));
    const upsertIds: Id[] = [];
    for (const playlistId of affectedPlaylistIds) upsertIds.push(...this.normalizePlaylistRowOrder(playlistId));
    return { deletedIds: rows.map((row) => row.id), upsertIds };
  },

  /** Inserts a new item-entry row into a playlist at `position` (append when omitted), shifting later rows. Returns the new row's id. */
  insertPlaylistItemRow(playlistId: Id, itemRef: ItemRef, position?: number): Id {
    const now = nowIso();
    const id = createId();
    const owner = toPlaylistItemOwnerColumns(makePlaylistItemReference(itemRef.type, itemRef.id));
    const siblingCount = (this.db.prepare(SQL.countPlaylistEntriesByPlaylistId).get(playlistId) as { count: number }).count;
    const order = position === undefined ? siblingCount : Math.max(0, Math.min(position, siblingCount));

    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.updatePlaylistEntriesByPlaylistId).run(now, playlistId, order);
      this.db
        .prepare(
          SQL.insertPlaylistEntries2
        )
        .run(id, playlistId, owner.presentationId, owner.lyricId, order, now, now);
    });
    tx();
    return id;
  },

  /** Densely renumbers one playlist's row order after a removal. Returns only the ids whose order_index actually changed. */
  normalizePlaylistRowOrder(playlistId: Id): Id[] {
    const rows = this.db
      .prepare(SQL.selectIdAndOrderIndexFromPlaylistEntriesByPlaylistId)
      .all(playlistId) as Array<{ id: string; order_index: number }>;
    const now = nowIso();
    const changed: Id[] = [];
    const tx = this.db.transaction(() => {
      rows.forEach((row, index) => {
        if (row.order_index !== index) {
          this.db.prepare(SQL.updatePlaylistEntriesById).run(index, now, row.id);
          changed.push(row.id);
        }
      });
    });
    tx();
    return changed;
  },

  getPlaylists(): Playlist[] {
    const rows = this.db
      .prepare(SQL.selectPlaylists)
      .all() as Array<{ id: string; name: string; icon: string | null; order_index: number; created_at: string; updated_at: string }>;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getPlaylistsByIds(ids: Id[]): Playlist[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT id, name, icon, order_index, created_at, updated_at FROM playlists WHERE id IN (${placeholders}) ORDER BY order_index ASC, created_at ASC`)
        .all(...idChunk) as Array<{ id: string; name: string; icon: string | null; order_index: number; created_at: string; updated_at: string }>;
    }).sort((left, right) =>
      left.order_index - right.order_index
      || left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  toPlaylistRow(row: {
    id: string;
    playlist_id: string;
    kind: 'item' | 'separator';
    presentation_id: string | null;
    lyric_id: string | null;
    label: string | null;
    color_key: string | null;
    order_index: number;
    created_at: string;
    updated_at: string;
  }): PlaylistRow {
    if (row.kind === 'separator') {
      const separator: PlaylistSeparator = {
        id: row.id,
        playlistId: row.playlist_id,
        kind: 'separator',
        label: row.label ?? '',
        colorKey: row.color_key,
        order: row.order_index,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
      return separator;
    }
    const owner: PlaylistItemOwnerColumns = {
      presentationId: row.presentation_id,
      lyricId: row.lyric_id,
    };
    const reference: PlaylistItemReference = parsePlaylistItemReference(owner, `playlist entry ${row.id}`);
    const entry: PlaylistItemEntry = {
      id: row.id,
      playlistId: row.playlist_id,
      kind: 'item',
      reference,
      presentationId: row.presentation_id,
      lyricId: row.lyric_id,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    return entry;
  },

  getPlaylistRows(playlistId: Id): PlaylistRow[] {
    const rows = this.db
      .prepare(
        SQL.selectPlaylistEntriesByPlaylistId
      )
      .all(playlistId) as Array<{
        id: string; playlist_id: string; kind: 'item' | 'separator';
        presentation_id: string | null; lyric_id: string | null;
        label: string | null; color_key: string | null; order_index: number;
        created_at: string; updated_at: string;
      }>;
    return rows.map((row) => this.toPlaylistRow(row));
  },

  getAllPlaylistRows(): PlaylistRow[] {
    const rows = this.db
      .prepare(
        SQL.selectPlaylistEntries
      )
      .all() as Array<{
        id: string; playlist_id: string; kind: 'item' | 'separator';
        presentation_id: string | null; lyric_id: string | null;
        label: string | null; color_key: string | null; order_index: number;
        created_at: string; updated_at: string;
      }>;
    return rows.map((row) => this.toPlaylistRow(row));
  },

  getPlaylistRowsByIds(ids: Id[]): PlaylistRow[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db
        .prepare(
          `SELECT id, playlist_id, kind, presentation_id, lyric_id, label, color_key, order_index, created_at, updated_at
           FROM playlist_entries WHERE id IN (${placeholders}) ORDER BY created_at ASC, id ASC`
        )
        .all(...idChunk) as Array<{
          id: string; playlist_id: string; kind: 'item' | 'separator';
          presentation_id: string | null; lyric_id: string | null;
          label: string | null; color_key: string | null; order_index: number;
          created_at: string; updated_at: string;
        }>;
    }).sort((left, right) =>
      left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => this.toPlaylistRow(row));
  },

  upsertPlaylistRows(rows: readonly Playlist[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertPlaylists
    );
    for (const row of rows) {
      upsert.run(row.id, row.name, row.icon ?? null, row.order, row.createdAt, row.updatedAt);
    }
  },

  upsertPlaylistEntryRows(rows: readonly PlaylistRow[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertPlaylistEntries
    );
    for (const row of rows) {
      if (row.kind === 'separator') {
        upsert.run(row.id, row.playlistId, row.kind, null, null, row.label, row.colorKey, row.order, row.createdAt, row.updatedAt);
        continue;
      }
      const owner = toPlaylistItemOwnerColumns(row.reference);
      upsert.run(
        row.id,
        row.playlistId,
        row.kind,
        owner.presentationId,
        owner.lyricId,
        null,
        null,
        row.order,
        row.createdAt,
        row.updatedAt,
      );
    }
  },
});
