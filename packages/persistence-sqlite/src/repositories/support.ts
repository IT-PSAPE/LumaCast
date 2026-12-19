import fs from 'node:fs';
import path from 'node:path';
import type { CodecContext } from '@lumacast/protocol';
import { SqliteDatabase } from '../sqlite';
import { withSqliteFileMoves } from '../sqlite-file-moves';
import type { MigrationProgress } from '../migrations';
import type { Id } from '@lumacast/kernel';
import type { ItemType, ThemeOwnerType, OverlayAnimation, SlideBackground, SlideElement } from '@lumacast/composition';

export const DEFAULT_W = 1920;

export const DEFAULT_H = 1080;

export const SQLITE_IN_QUERY_CHUNK_SIZE = 200;

export const MEDIA_ASSET_TABLES = ['image_assets', 'video_assets', 'audio_assets'] as const;

// #219 item-model refactor decision D2: the three per-owner theme tables.
// PresentationTheme/LyricTheme/OverlayTheme are literally the same
// structural shape (see @lumacast/composition/domain/theme.ts), so one set of
// table-parameterized helpers below serves all three families; only the table
// name and the container-slide owner column differ.
export const THEME_TABLE_BY_TYPE = {
  presentation: 'presentation_themes',
  lyric: 'lyric_themes',
  overlay: 'overlay_themes',
} as const satisfies Record<ThemeOwnerType, string>;

export type ThemeTableName = typeof THEME_TABLE_BY_TYPE[ThemeOwnerType];

// #219 decision D1: the two independent item tables/columns. There is no
// merged id space and no cross-type order — every lookup and every reorder
// op goes through exactly one of these two.
export const ITEM_TABLE_BY_TYPE = {
  presentation: 'presentations',
  lyric: 'lyrics',
} as const satisfies Record<ItemType, string>;

export const ITEM_OWNER_COLUMN_BY_TYPE = {
  presentation: 'presentation_id',
  lyric: 'lyric_id',
} as const satisfies Record<ItemType, string>;

// The slide `kind` values a container slide can carry, and the matching
// exclusive-arc owner column each one populates (decision D2 addendum: the
// old bare 'theme' kind splits into one value per theme family).
export type ContainerKind = 'presentationTheme' | 'lyricTheme' | 'overlayTheme' | 'overlay' | 'stage';

export function themeContainerKind(themeType: ThemeOwnerType): ContainerKind {
  switch (themeType) {
    case 'presentation': return 'presentationTheme';
    case 'lyric': return 'lyricTheme';
    case 'overlay': return 'overlayTheme';
  }
}

export const THEME_CONTAINER_KIND_BY_TABLE: Record<ThemeTableName, ContainerKind> = {
  presentation_themes: 'presentationTheme',
  lyric_themes: 'lyricTheme',
  overlay_themes: 'overlayTheme',
};

export function escapeLikePattern(value: string): string {
  return value.replace(/([\\%_])/g, '\\$1');
}

export function chunkValues<T>(values: readonly T[], chunkSize = SQLITE_IN_QUERY_CHUNK_SIZE): T[][] {
  if (values.length === 0) return [];
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += chunkSize) {
    chunks.push(values.slice(index, index + chunkSize));
  }
  return chunks;
}

/** The one statement every slide_elements insert uses, so the prepared-statement cache holds a single entry for it. */
export const INSERT_SLIDE_ELEMENT_SQL = `INSERT INTO slide_elements
    (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** The `INSERT_SLIDE_ELEMENT_SQL` parameters for a domain element. */
export function slideElementParams(el: SlideElement): unknown[] {
  return [
    el.id, el.slideId, el.type, el.x, el.y, el.width, el.height, el.rotation, el.opacity, el.zIndex, el.layer,
    JSON.stringify(el.payload), el.sourceThemeElementId ?? null, encodeOverrideKeysColumn(el.themeOverrideKeys),
    el.createdAt, el.updatedAt,
  ];
}

/**
 * Runs `sql(placeholders)` once per `chunkSize` ids (SQLite's variable limit)
 * and concatenates the rows; every chunk is the same statement text per size.
 */
export function queryByIds<Row>(
  db: SqliteDatabase,
  ids: readonly Id[],
  sql: (placeholders: string) => string,
  chunkSize = SQLITE_IN_QUERY_CHUNK_SIZE,
): Row[] {
  return chunkValues(ids, chunkSize).flatMap((idChunk) =>
    db.prepare(sql(idChunk.map(() => '?').join(','))).all<Row>(...idChunk));
}

/** Rows read in chunks come back unordered across chunks; this is the `order_index, created_at, id` list order. */
export const byListOrder = (
  left: { order_index: number; created_at: string; id: string },
  right: { order_index: number; created_at: string; id: string },
): number =>
  left.order_index - right.order_index
  || left.created_at.localeCompare(right.created_at)
  || left.id.localeCompare(right.id);

/**
 * `INSERT ... ON CONFLICT(id) DO UPDATE` for `table`: every column after `id`
 * is overwritten from the incoming row, except `created_at` with `keepCreatedAt`.
 */
export function upsertSql(table: string, columns: readonly string[], options: { keepCreatedAt?: boolean } = {}): string {
  const updated = columns.filter((column) => column !== 'id' && !(options.keepCreatedAt && column === 'created_at'));
  return `INSERT INTO ${table} (${columns.join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT(id) DO UPDATE SET
      ${updated.map((column) => `${column} = excluded.${column}`).join(',\n      ')}`;
}

/** The columns every sized container (theme, stage) is read with, and their domain mapping. */
export const SIZED_CONTAINER_COLUMNS = 'id, name, width, height, order_index, created_at, updated_at';

export interface SizedContainerRow {
  id: string;
  name: string;
  width: number;
  height: number;
  order_index: number;
  created_at: string;
  updated_at: string;
}

export function toSizedContainer(
  row: SizedContainerRow,
  slide: { slideId: Id; elements: SlideElement[]; background: SlideBackground | null },
) {
  return {
    id: row.id,
    slideId: slide.slideId,
    name: row.name,
    width: row.width,
    height: row.height,
    order: row.order_index,
    elements: slide.elements,
    background: slide.background,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ItemOwnerRow {
  type: ItemType;
  themeId: Id | null;
}

export const parseJson = <T>(value: string): T => {
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    console.error('[DB] Failed to parse JSON:', error, value.slice(0, 200));
    throw new Error(`Corrupted JSON data in database: ${(error as Error).message}`, { cause: error });
  }
};

/** Builds the codec context for a persisted JSON column read. */
export const persistedContext = (operation: string, path: string): CodecContext => ({
  boundary: 'persisted',
  operation,
  path,
});

/**
 * Builds the codec context for a caller-supplied value that can only be
 * validated once a persisted row has resolved the variant it must satisfy
 * (issue #224).
 */
export const resolvedInputContext = (operation: string, path: string): CodecContext => ({
  boundary: 'resolved-input',
  operation,
  path,
});

/** Serializes explicit theme override keys for `slide_elements.theme_override_keys_json` (sorted, or NULL). */
export function encodeOverrideKeysColumn(keys: readonly string[] | null | undefined): string | null {
  if (!keys || keys.length === 0) return null;
  return JSON.stringify([...keys].sort());
}

// One-shot rename of a pre-rename Recast database (and its WAL/SHM/backups)
// to the new LumaCast filename. Runs before the SQLite handle is opened so
// existing user data carries over after the brand rename.
export function migrateLegacyRecastDatabase(userData: string, targetDbPath: string): void {
  const legacyDbPath = path.join(userData, 'recast.sqlite');
  if (path.resolve(targetDbPath) === path.resolve(legacyDbPath)) return;
  const legacyFiles = [legacyDbPath, `${legacyDbPath}-wal`, `${legacyDbPath}-shm`];
  if (fs.existsSync(targetDbPath)) {
    // A previous interrupted rename may have left the database and its
    // sidecars under different names. Opening either one could lose data.
    if (legacyFiles.some((file) => fs.existsSync(file))) {
      throw new Error(`Cannot open ${targetDbPath} while legacy database files remain at ${legacyDbPath}. Recover the files before starting the application.`);
    }
    return;
  }
  if (!fs.existsSync(legacyDbPath)) {
    if (legacyFiles.slice(1).some((file) => fs.existsSync(file))) {
      throw new Error(`Legacy database sidecars remain at ${legacyDbPath}. Recover the files before starting the application.`);
    }
    return;
  }
  withSqliteFileMoves((files) => {
    files.moveDatabase(legacyDbPath, targetDbPath);
    for (const entry of fs.readdirSync(userData)) {
      const match = entry.match(/^recast\.bak-v(\d+)\.sqlite$/);
      if (!match) continue;
      files.move(path.join(userData, entry), path.join(userData, `lumacast.bak-v${match[1]}.sqlite`));
    }
  });
  console.info('[DB] Migrated legacy recast.sqlite -> lumacast.sqlite');
}

export function normalizeOverlayAnimation(animation: unknown): Required<OverlayAnimation> {
  const parsed = animation as Partial<OverlayAnimation> | null | undefined;
  const rawKind = parsed?.kind;
  const kind = rawKind === 'dissolve' || rawKind === 'fade' || rawKind === 'pulse'
    ? rawKind
    : 'none';
  const durationMs = Math.max(0, Number.isFinite(parsed?.durationMs) ? parsed?.durationMs ?? 0 : 0);
  const autoClearDurationMs = parsed?.autoClearDurationMs == null
    ? null
    : Math.max(0, Number.isFinite(parsed.autoClearDurationMs) ? parsed.autoClearDurationMs : 0);

  return {
    kind,
    durationMs,
    autoClearDurationMs,
  };
}

export interface ProjectRecoveryHooks {
  /** Called on the temporary database immediately before rows are inserted. Throwing aborts the restore before any insert. */
  beforeInsert?: (db: SqliteDatabase) => void;
  /** Called on the temporary database after inserts, before row-count/FK validation. Throwing aborts the restore before validation. */
  afterInsert?: (db: SqliteDatabase) => void;
  /** Called after validation passes, before any file operation. Throwing aborts the restore before the swap. */
  beforePromotion?: () => void;
  /**
   * Called after the active database has been renamed to the retained
   * pre-recovery file but before the temporary database is renamed into
   * place. Throwing forces the promotion to roll the swap back so the
   * previous project stays active.
   */
  afterRetainActive?: () => void;
}

export interface RestoreProjectBackupOptions {
  /** Test-only failure-injection hooks; omitted in production. */
  hooks?: ProjectRecoveryHooks;
  /** Best-effort observer. Observer failures never affect recovery. */
  onProgress?: (progress: RestoreProjectBackupProgress) => void;
}

export interface RestoreProjectBackupProgress {
  operation: 'restoreProjectBackup';
  phase: 'validation' | 'preparation' | 'migration' | 'insertion' | 'verification' | 'promotion' | 'complete';
  completed: number;
  total: number;
}

export interface RepositoryInitializationProgress extends MigrationProgress {
  operation: 'initialize';
}

export type RepositoryProgress = RepositoryInitializationProgress | RestoreProjectBackupProgress;

export function reportRepositoryProgress<Progress extends RepositoryProgress>(
  observer: ((progress: Progress) => void) | undefined,
  progress: Progress,
): void {
  try {
    observer?.(progress);
  } catch {
    // Progress is observational. It must not affect database transactions,
    // recovery rollback, or whether the repository opens successfully.
  }
}

export interface RepositoryOptions {
  dbPath: string;
  userDataPath: string;
  documentsPath: string;
  /**
   * Whether to insert starter onboarding content into an empty database.
   * Defaults to true so real users always get seeded content; tests that
   * don't want to hand-filter starter rows out of every assertion can pass
   * `seed: false` to open a genuinely empty database instead.
   */
  seed?: boolean;
  /** Best-effort observer for constructor migration progress. */
  onProgress?: (progress: RepositoryInitializationProgress) => void;
}

/** The full set of ids a mutation may have touched, passed to {@link CastRepository.buildPatch}. */
export interface BuildPatchSpec {
  upsertPresentationIds?: Id[];
  upsertLyricIds?: Id[];
  upsertSlideIds?: Id[];
  upsertSlideElementIds?: Id[];
  upsertMediaAssetIds?: Id[];
  upsertOverlayIds?: Id[];
  upsertPresentationThemeIds?: Id[];
  upsertLyricThemeIds?: Id[];
  upsertOverlayThemeIds?: Id[];
  upsertStageIds?: Id[];
  upsertPlaylistIds?: Id[];
  upsertPlaylistEntryIds?: Id[];
  upsertCueIds?: Id[];
  upsertAutomationIds?: Id[];
  upsertTriggerBindingIds?: Id[];
  upsertPlaybackScheduleIds?: Id[];
  upsertSlideTagIds?: Id[];
  upsertTimerIds?: Id[];
  deletedPresentationIds?: Id[];
  deletedLyricIds?: Id[];
  deletedSlideIds?: Id[];
  deletedSlideElementIds?: Id[];
  deletedMediaAssetIds?: Id[];
  deletedOverlayIds?: Id[];
  deletedPresentationThemeIds?: Id[];
  deletedLyricThemeIds?: Id[];
  deletedOverlayThemeIds?: Id[];
  deletedStageIds?: Id[];
  deletedPlaylistIds?: Id[];
  deletedPlaylistEntryIds?: Id[];
  deletedCueIds?: Id[];
  deletedAutomationIds?: Id[];
  deletedTriggerBindingIds?: Id[];
  deletedPlaybackScheduleIds?: Id[];
  deletedSlideTagIds?: Id[];
  deletedTimerIds?: Id[];
}

export function applyConnectionTuning(db: SqliteDatabase): void {
  // WAL allows concurrent reads/writes; NORMAL is safe with WAL and
  // significantly faster than the default FULL fsync on commit.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  // 64 MB page cache (negative = KB). Cuts page misses on large snapshot reads.
  db.pragma('cache_size = -65536');
  // 256 MB mmap window — fewer read syscalls; OS pages cached implicitly.
  db.pragma('mmap_size = 268435456');
  // Keep temp tables in RAM (sorts, joins) instead of spilling to disk.
  db.pragma('temp_store = MEMORY');
  // Checkpoint the WAL every ~1000 pages so it doesn't grow unboundedly.
  db.pragma('wal_autocheckpoint = 1000');
}
