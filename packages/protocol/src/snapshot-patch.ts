import type { Id } from '@lumacast/kernel';
import type { AppSnapshot } from './rpc-results';

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Every `AppSnapshot` table, in the order patches walk them. The single list
 * the patch types, `applyPatch`, `invertPatch` and the wire decoders share.
 *
 * #219 item-model refactor decision D4/D5: `libraries`/`libraryBundles`/
 * `collections` are gone — playlists ship as two ordinary flat-row families
 * (`playlists`, `playlistEntries`) like every other table, not a derived
 * tree. `themes` splits into three per-owner arrays (decision D2).
 */
export const SNAPSHOT_TABLE_KEYS = [
  'presentations',
  'lyrics',
  'slides',
  'slideElements',
  'mediaAssets',
  'overlays',
  'presentationThemes',
  'lyricThemes',
  'overlayThemes',
  'stages',
  'playlists',
  'playlistEntries',
  'cues',
  'automations',
  'triggerBindings',
  'playbackSchedules',
  'slideTags',
  'timers',
] as const;

type SnapshotTableKey = (typeof SNAPSHOT_TABLE_KEYS)[number];

// Fails to compile if `AppSnapshot` gains a table that the list above omits.
type AssertTrue<T extends true> = T;
export type EveryTableIsListed = AssertTrue<[Exclude<keyof AppSnapshot, SnapshotTableKey>] extends [never] ? true : false>;

type SnapshotTableRecordMap = { [K in SnapshotTableKey]: NonNullable<AppSnapshot[K]>[number] };

/**
 * Differential update to an AppSnapshot. Emitted by the main process on
 * mutations and applied on the renderer to update local state without
 * paying the IPC cost of a full AppSnapshot round-trip.
 *
 * The `version` field is a monotonically-increasing counter bumped on
 * every mutation; downstream code can use it for ordering / de-dup, or
 * just as a debug hint.
 *
 * Each top-level table present in `upserts` or `deletes` mutates the
 * corresponding array in AppSnapshot. Missing keys mean "no change".
 * Upserts carry full records; deletes carry just the ids.
 *
 * #219 item-model refactor decision D4: `libraries`/`libraryBundles` are
 * gone along with the library concept — `playlists`/`playlistEntries` are
 * ordinary flat tables now, patched with the same upsert/delete semantics
 * as every other table. The special-cased full-replacement
 * `libraryBundles` key (and its six parallel hand-written per-table sites)
 * is deleted outright, not replaced by an equivalent — this is a
 * deliberate simplification of the patch vocabulary; any tree the renderer
 * needs is derived client-side (`use-project-content`), not carried here.
 */
export interface SnapshotPatch {
  version: number;
  upserts: { [K in SnapshotTableKey]?: SnapshotTableRecordMap[K][] };
  deletes: { [K in SnapshotTableKey]?: Id[] };
}

// ─── Utilities ──────────────────────────────────────────────────────

export function createEmptyPatch(version: number): SnapshotPatch {
  return { version, upserts: {}, deletes: {} };
}

/**
 * Apply a patch to an AppSnapshot, returning a new AppSnapshot.
 * Arrays are never mutated in place — a fresh AppSnapshot and fresh
 * arrays are produced for every changed key, so React consumers can
 * rely on reference-equality for change detection.
 */
export function applyPatch(snapshot: AppSnapshot, patch: SnapshotPatch): AppSnapshot {
  const next: Record<string, unknown> = { ...snapshot };
  for (const key of SNAPSHOT_TABLE_KEYS) {
    // Schedules, tags and timers are optional on older snapshots.
    next[key] = mergeTable<{ id: Id }>(snapshot[key] ?? [], patch.upserts[key], patch.deletes[key]);
  }
  return next as unknown as AppSnapshot;
}

/**
 * Build the inverse of a SnapshotPatch relative to the pre-patch snapshot.
 * The returned patch restores the previous state when applied to the post-patch
 * snapshot. This lets the renderer keep compact undo history entries instead of
 * retaining entire AppSnapshot objects for patch-based mutations.
 */
export function invertPatch(snapshot: AppSnapshot, patch: SnapshotPatch): SnapshotPatch {
  const inverse: SnapshotPatch = createEmptyPatch(patch.version);
  for (const key of SNAPSHOT_TABLE_KEYS) {
    invertTable(snapshot[key] ?? [], patch.upserts[key], patch.deletes[key], inverse, key);
  }
  return inverse;
}

function mergeTable<T extends { id: Id }>(current: T[], upserts: T[] | undefined, deletes: Id[] | undefined): T[] {
  if (!upserts && !deletes) return current;
  const deletedIds = deletes && deletes.length > 0 ? new Set(deletes) : null;
  const upsertsById = upserts && upserts.length > 0
    ? new Map(upserts.map((record) => [record.id, record] as const))
    : null;

  const next: T[] = [];
  const seenUpserts = upsertsById ? new Set<Id>() : null;

  for (const record of current) {
    if (deletedIds?.has(record.id)) continue;
    const replacement = upsertsById?.get(record.id);
    if (replacement) {
      next.push(replacement);
      seenUpserts?.add(record.id);
    } else {
      next.push(record);
    }
  }

  if (upsertsById) {
    for (const [id, record] of upsertsById) {
      if (!seenUpserts?.has(id)) next.push(record);
    }
  }

  return next;
}

function invertTable<K extends SnapshotTableKey>(
  current: SnapshotTableRecordMap[K][],
  upserts: SnapshotTableRecordMap[K][] | undefined,
  deletes: Id[] | undefined,
  inverse: SnapshotPatch,
  key: K,
): void {
  const currentById = new Map(current.map((record) => [record.id, record] as const));
  const inverseUpserts = (inverse.upserts[key] ??= []) as SnapshotTableRecordMap[K][];
  const inverseDeletes = (inverse.deletes[key] ??= []) as Id[];

  for (const record of upserts ?? []) {
    const previous = currentById.get(record.id);
    if (previous) inverseUpserts.push(previous);
    else inverseDeletes.push(record.id);
  }

  for (const id of deletes ?? []) {
    const previous = currentById.get(id);
    if (previous) inverseUpserts.push(previous);
  }

  // A table the patch did not touch must stay absent from the inverse ("no change").
  if (inverseUpserts.length === 0) delete inverse.upserts[key];
  if (inverseDeletes.length === 0) delete inverse.deletes[key];
}

export function isSnapshotPatch(value: unknown): value is SnapshotPatch {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as SnapshotPatch;
  return typeof candidate.version === 'number'
    && typeof candidate.upserts === 'object'
    && typeof candidate.deletes === 'object';
}
