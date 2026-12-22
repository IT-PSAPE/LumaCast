import type { Id } from '@lumacast/kernel';
import { SNAPSHOT_TABLE_KEYS, type AppSnapshot, type SnapshotPatch } from '@lumacast/protocol';

type TableKey = keyof AppSnapshot;
type Row = { id: Id };
/** `table:id`. Ids are only unique within their table. */
export type RowKey = string;

const rowKey = (table: TableKey, id: Id): RowKey => `${table}:${id}`;
const rowsOf = (source: Partial<Record<TableKey, unknown>>, table: TableKey): Row[] => (source[table] ?? []) as Row[];

/** Builds a patch table by table, leaving out tables with nothing in them. */
function buildPatch(
  version: number,
  tableOf: (table: TableKey) => { upserts: Row[]; deletes: Id[] },
): SnapshotPatch {
  const upserts: Partial<Record<TableKey, Row[]>> = {};
  const deletes: SnapshotPatch['deletes'] = {};
  for (const table of SNAPSHOT_TABLE_KEYS) {
    const next = tableOf(table);
    if (next.upserts.length > 0) upserts[table] = next.upserts;
    if (next.deletes.length > 0) deletes[table] = next.deletes;
  }
  return { version, upserts: upserts as SnapshotPatch['upserts'], deletes };
}

export function isEmptyPatch(patch: SnapshotPatch): boolean {
  return Object.values(patch.upserts).every((rows) => !rows?.length)
    && Object.values(patch.deletes).every((ids) => !ids?.length);
}

export function patchRowKeys(patch: SnapshotPatch): RowKey[] {
  return SNAPSHOT_TABLE_KEYS.flatMap((table) => [
    ...rowsOf(patch.upserts, table).map((row) => rowKey(table, row.id)),
    ...(patch.deletes[table] ?? []).map((id) => rowKey(table, id)),
  ]);
}

/**
 * Leaves out rows that already are what the patch makes them. Main often
 * answers with every sibling of the row it changed.
 */
export function onlyChangedRows(before: AppSnapshot, patch: SnapshotPatch): SnapshotPatch {
  return buildPatch(patch.version, (table) => {
    const upserts = rowsOf(patch.upserts, table);
    const deletes = patch.deletes[table] ?? [];
    if (upserts.length === 0 && deletes.length === 0) return { upserts, deletes };
    const current = new Map(rowsOf(before, table).map((row) => [row.id, row]));
    return {
      upserts: upserts.filter((row) => JSON.stringify(row) !== JSON.stringify(current.get(row.id))),
      deletes: deletes.filter((id) => current.has(id)),
    };
  });
}

/** One patch with the effect of `first` followed by `second`. */
export function mergePatches(first: SnapshotPatch, second: SnapshotPatch): SnapshotPatch {
  return buildPatch(second.version, (table) => {
    const upserts = new Map(rowsOf(first.upserts, table).map((row) => [row.id, row]));
    const deletes = new Set(first.deletes[table] ?? []);
    for (const id of second.deletes[table] ?? []) {
      upserts.delete(id);
      deletes.add(id);
    }
    for (const row of rowsOf(second.upserts, table)) {
      deletes.delete(row.id);
      upserts.set(row.id, row);
    }
    return { upserts: [...upserts.values()], deletes: [...deletes] };
  });
}

const PROBED_MEDIA_FIELDS = { width: 0, height: 0, duration: 0, codec: 0, thumbnailSrc: 0, updatedAt: 0 };

/** The rows a change altered in a way an operator would recognise. Probing a media file is not an edit. */
export function editedRowKeys(before: AppSnapshot, patch: SnapshotPatch): RowKey[] {
  const assets = new Map(before.mediaAssets.map((asset) => [asset.id, asset]));
  const probed = new Set((patch.upserts.mediaAssets ?? []).filter((asset) => {
    const current = assets.get(asset.id);
    return current && JSON.stringify({ ...current, ...PROBED_MEDIA_FIELDS }) === JSON.stringify({ ...current, ...asset, ...PROBED_MEDIA_FIELDS });
  }).map((asset) => rowKey('mediaAssets', asset.id)));
  return patchRowKeys(patch).filter((key) => !probed.has(key));
}

/**
 * The part of an undo or redo that leaves other operators' work alone. Drops
 * rows they changed, deletions of rows their work now refers to, and rows whose
 * parent they deleted. Dropping one row can strand another, so it repeats
 * until nothing more falls out.
 */
export function withoutConflicts(current: AppSnapshot, patch: SnapshotPatch, changedByOthers: ReadonlySet<RowKey>): SnapshotPatch {
  if (changedByOthers.size === 0) return patch;
  /** Rows that stay whatever happens, as text, to search for ids they refer to. */
  const staying: string[] = [];
  /** Ids that will not exist afterwards. */
  const gone = new Set<Id>();
  for (const table of SNAPSHOT_TABLE_KEYS) {
    const prefix = `${table}:`;
    const existing = new Set<Id>();
    for (const row of rowsOf(current, table)) {
      existing.add(row.id);
      if (changedByOthers.has(rowKey(table, row.id))) staying.push(JSON.stringify(row));
    }
    for (const key of changedByOthers) {
      if (key.startsWith(prefix) && !existing.has(key.slice(prefix.length))) gone.add(key.slice(prefix.length));
    }
  }

  let kept = buildPatch(patch.version, (table) => ({
    upserts: rowsOf(patch.upserts, table).filter((row) => !changedByOthers.has(rowKey(table, row.id))),
    deletes: (patch.deletes[table] ?? []).filter((id) => !changedByOthers.has(rowKey(table, id))),
  }));
  for (let settled = false; !settled;) {
    settled = true;
    kept = buildPatch(patch.version, (table) => {
      const rows = new Map(rowsOf(current, table).map((row) => [row.id, row]));
      return {
        upserts: rowsOf(kept.upserts, table).filter((row) => {
          const stranded = Object.entries(row).some(([field, value]) => field.endsWith('Id') && gone.has(value as Id));
          if (!stranded) return true;
          settled = false;
          if (!rows.has(row.id)) gone.add(row.id);
          return false;
        }),
        deletes: (kept.deletes[table] ?? []).filter((id) => {
          if (!staying.some((text) => text.includes(JSON.stringify(id)))) return true;
          settled = false;
          const row = rows.get(id);
          if (row) staying.push(JSON.stringify(row));
          return false;
        }),
      };
    });
  }
  return kept;
}
