import { decodeAutomationStepsJson, ProjectBackupValidationError, type ProjectBackup } from '@lumacast/protocol';
import { cueIdsInSteps } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import type { SqliteDatabase } from './sqlite';
import { PROJECT_BACKUP_INSERT_ORDER, projectBackupColumns } from './project-backup-io';

// Backup rows -> SQLite materialization and integrity gates. Connection/file
// ownership, schema/legacy normalization, progress and promotion stay in the
// repository. Every call receives its database explicitly, including after a
// successful recovery replaces the repository's live connection.

function collectProjectBackupIds(rows: readonly { id: Id }[]): Set<Id> {
  return new Set(rows.map((row) => row.id));
}

function assertProjectBackupReference(
  ids: Set<Id>,
  tableName: string,
  columnName: string,
  rowId: Id,
  value: Id | null,
): void {
  if (value !== null && !ids.has(value)) {
    throw new ProjectBackupValidationError(
      `Invalid project backup: ${tableName}.${columnName} on row ${rowId} references missing id ${value}.`,
    );
  }
}

/**
 * Validates every cross-table reference the post-v27 schema requires, over
 * the backup document, before any database work.
 */
export function assertProjectBackupReferences(backup: ProjectBackup): void {
  const t = backup.tables;
  const ids = {
    presentations: collectProjectBackupIds(t.presentations),
    lyrics: collectProjectBackupIds(t.lyrics),
    slides: collectProjectBackupIds(t.slides),
    slide_tags: collectProjectBackupIds(t.slide_tags),
    slide_elements: collectProjectBackupIds(t.slide_elements),
    playlists: collectProjectBackupIds(t.playlists),
    presentation_themes: collectProjectBackupIds(t.presentation_themes),
    lyric_themes: collectProjectBackupIds(t.lyric_themes),
    overlay_themes: collectProjectBackupIds(t.overlay_themes),
    overlays: collectProjectBackupIds(t.overlays),
    stages: collectProjectBackupIds(t.stages),
    cues: collectProjectBackupIds(t.cues),
    automations: collectProjectBackupIds(t.automations),
  };
  // Linked slides can retain provenance for a theme element removed since
  // the slide was last materialized. The live resolver hides those rows and
  // theme sync removes them. Keep them intact when restoring a backup.
  const themedPresentationIds = new Set(t.presentations.filter((row) => row.theme_id !== null).map((row) => row.id));
  const themedLyricIds = new Set(t.lyrics.filter((row) => row.theme_id !== null).map((row) => row.id));
  const linkedSlideIds = new Set(t.slides.filter((row) =>
    (row.presentation_id !== null && themedPresentationIds.has(row.presentation_id)) ||
    (row.lyric_id !== null && themedLyricIds.has(row.lyric_id)),
  ).map((row) => row.id));

  for (const row of t.presentations) assertProjectBackupReference(ids.presentation_themes, 'presentations', 'theme_id', row.id, row.theme_id);
  for (const row of t.lyrics) assertProjectBackupReference(ids.lyric_themes, 'lyrics', 'theme_id', row.id, row.theme_id);
  for (const row of t.slides) {
    assertProjectBackupReference(ids.presentations, 'slides', 'presentation_id', row.id, row.presentation_id);
    assertProjectBackupReference(ids.lyrics, 'slides', 'lyric_id', row.id, row.lyric_id);
    assertProjectBackupReference(ids.presentation_themes, 'slides', 'presentation_theme_id', row.id, row.presentation_theme_id);
    assertProjectBackupReference(ids.lyric_themes, 'slides', 'lyric_theme_id', row.id, row.lyric_theme_id);
    assertProjectBackupReference(ids.overlay_themes, 'slides', 'overlay_theme_id', row.id, row.overlay_theme_id);
    assertProjectBackupReference(ids.overlays, 'slides', 'overlay_id', row.id, row.overlay_id);
    assertProjectBackupReference(ids.stages, 'slides', 'stage_id', row.id, row.stage_id);
    assertProjectBackupReference(ids.slide_tags, 'slides', 'tag_id', row.id, row.tag_id);
  }
  for (const row of t.slide_elements) {
    assertProjectBackupReference(ids.slides, 'slide_elements', 'slide_id', row.id, row.slide_id);
    if (!linkedSlideIds.has(row.slide_id)) {
      assertProjectBackupReference(ids.slide_elements, 'slide_elements', 'source_theme_element_id', row.id, row.source_theme_element_id);
    }
  }
  for (const row of t.playlist_entries) {
    assertProjectBackupReference(ids.playlists, 'playlist_entries', 'playlist_id', row.id, row.playlist_id);
    assertProjectBackupReference(ids.presentations, 'playlist_entries', 'presentation_id', row.id, row.presentation_id);
    assertProjectBackupReference(ids.lyrics, 'playlist_entries', 'lyric_id', row.id, row.lyric_id);
  }
  for (const row of t.automations) {
    // Steps keep no foreign key to their cue, so the gate is here.
    const steps = decodeAutomationStepsJson(row.steps_json, { boundary: 'project-backup', operation: 'assertProjectBackupReferences', path: `automations.${row.id}.steps_json` });
    for (const cueId of cueIdsInSteps(steps)) assertProjectBackupReference(ids.cues, 'automations', 'steps_json', row.id, cueId);
  }
  for (const row of t.trigger_bindings) {
    const targetIds = row.target_type === 'cue' ? ids.cues : ids.automations;
    assertProjectBackupReference(targetIds, 'trigger_bindings', 'target_id', row.id, row.target_id);
  }
}

/**
 * Inserts every row of the backup into `db`, parent before child, with every
 * column taken from the protocol's column specs. Runs in one transaction so a
 * mid-insert failure restores the pre-transaction database state. The
 * (throwaway) database is emptied first, child before parent.
 */
export function insertProjectBackupRows(db: SqliteDatabase, backup: ProjectBackup): void {
  const tx = db.transaction(() => {
    for (const table of [...PROJECT_BACKUP_INSERT_ORDER].reverse()) db.exec(`DELETE FROM ${table}`);

    for (const table of PROJECT_BACKUP_INSERT_ORDER) {
      const columns = projectBackupColumns(table);
      const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
      for (const row of backup.tables[table] as unknown as Array<Record<string, unknown>>) {
        // Documents normalised from older versions may omit these two columns.
        insert.run(...columns.map((column) => row[column] ?? (column === 'blank_slide_mode' ? 'none' : null)));
      }
    }
  });
  tx();
}

/**
 * Completeness gate before promotion: every application-owned table in the
 * temporary database must hold exactly the number of rows the backup
 * declares.
 */
export function assertProjectBackupRowCounts(db: SqliteDatabase, backup: ProjectBackup): void {
  for (const tableName of PROJECT_BACKUP_INSERT_ORDER) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get() as { count: number };
    const expected = backup.tables[tableName].length;
    if (row.count !== expected) {
      throw new ProjectBackupValidationError(
        `Invalid project backup: ${tableName} holds ${row.count} rows after restore, expected ${expected}.`,
      );
    }
  }
}

/**
 * Referential gate before promotion: `PRAGMA foreign_key_check` must report
 * zero violations on the temporary database.
 */
export function assertProjectBackupForeignKeys(db: SqliteDatabase): void {
  const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<{
    table: string;
    rowid: number;
    parent: string;
    fkid: number;
  }>;
  if (violations.length > 0) {
    const first = violations[0];
    throw new ProjectBackupValidationError(
      `Invalid project backup: PRAGMA foreign_key_check failed with ${violations.length} violation(s); first: ${first.table} references missing ${first.parent} row.`,
    );
  }
}
