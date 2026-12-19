import { PROJECT_BACKUP_COLUMN_SPECS } from '@lumacast/protocol';
import type { ProjectBackupTableKey, ProjectBackupTables } from '@lumacast/protocol';
import type { SqliteDatabase } from './sqlite';

// Pure row-projection reads for the project-backup contract, usable on any
// `SqliteDatabase` handle: the live repository (`exportProjectBackup`) and the
// legacy (v1) import path (`legacy-project-backup.ts`, which runs these same
// queries against a throwaway database it has just migrated) both build a
// `ProjectBackupTables` document from them. A backup row is the table's
// columns verbatim, so the protocol's column specs are the single list of
// columns for both the reads here and the inserts in project-backup-restore.ts.

/** Parent-before-child: the order rows are inserted in (and, reversed, cleared in). */
export const PROJECT_BACKUP_INSERT_ORDER = [
  'presentation_themes',
  'lyric_themes',
  'overlay_themes',
  'presentations',
  'lyrics',
  'slide_tags',
  'timers',
  'overlays',
  'stages',
  'slides',
  'slide_elements',
  'image_assets',
  'video_assets',
  'audio_assets',
  'playlists',
  'playlist_entries',
  'cues',
  'automations',
  'trigger_bindings',
  'playback_schedules',
] as const satisfies readonly ProjectBackupTableKey[];

export const projectBackupColumns = (table: ProjectBackupTableKey): string[] =>
  PROJECT_BACKUP_COLUMN_SPECS[table].map((spec) => spec.name);

/** Assembles a `ProjectBackupTables` document by reading every application-owned table off `db`, in a deterministic order. */
export function buildProjectBackupTables(db: SqliteDatabase): ProjectBackupTables {
  const tables: Record<string, unknown[]> = {};
  for (const table of Object.keys(PROJECT_BACKUP_COLUMN_SPECS) as ProjectBackupTableKey[]) {
    tables[table] = db
      .prepare(`SELECT ${projectBackupColumns(table).join(', ')} FROM ${table} ORDER BY created_at ASC, id ASC`)
      .all();
  }
  return tables as unknown as ProjectBackupTables;
}
