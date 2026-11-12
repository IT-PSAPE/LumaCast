import fs from 'node:fs';
import { isLegacyProjectBackup, PROJECT_BACKUP_FORMAT, PROJECT_BACKUP_VERSION, ProjectBackupValidationError, validateLegacyProjectBackup, validateProjectBackup as validateProjectBackupDocument } from '@lumacast/protocol';
import type { ProjectRestoreResult, ProjectBackup } from '@lumacast/protocol';
import { buildProjectBackupTables } from '../project-backup-io';
import { assertProjectBackupReferences, insertProjectBackupRows, assertProjectBackupRowCounts, assertProjectBackupForeignKeys } from '../project-backup-restore';
import { migrateLegacyProjectBackup } from '../legacy-project-backup';
import { SqliteDatabase } from '../sqlite';
import { LATEST_SCHEMA_VERSION, runMigrations } from '../migrations';
import { defineMethods } from './define';
import { reportRepositoryProgress, applyConnectionTuning } from './support';
import type { RestoreProjectBackupOptions, RestoreProjectBackupProgress } from './support';

function moveSqliteSidecars(sourceBase: string, targetBase: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const source = `${sourceBase}${suffix}`;
    if (fs.existsSync(source)) fs.renameSync(source, `${targetBase}${suffix}`);
  }
}

function removeSqliteSidecars(base: string): void {
  for (const suffix of ['-wal', '-shm']) {
    fs.rmSync(`${base}${suffix}`, { force: true });
  }
}

function nextUniqueSiblingPath(base: string, marker: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let candidate = `${base}.${marker}-${stamp}.sqlite`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${base}.${marker}-${stamp}-${counter}.sqlite`;
    counter += 1;
  }
  return candidate;
}

export interface BackupApi {
  exportProjectBackup(): ProjectBackup;
  /** Validates a project-backup document against the contract without touching the database. */
  validateProjectBackup(backup: unknown): ProjectBackup;
  /**
   * Restores a validated project backup (#146). The active database is never
   * deleted or overwritten in place: rows are inserted into a throwaway
   * same-directory temporary database, validated for row counts and FK
   * integrity, and only then promoted over the active database via a
   * recoverable file swap. `options.hooks` are test-only failure-injection
   * seams. `options.onProgress` is a best-effort observer and cannot alter
   * restore behavior, even if it throws.
   *
   * A v1/schema-22 document (#219 item-model refactor, wave K) is handled
   * BEFORE the normal v3/v2 validation: `isLegacyProjectBackup` is a cheap
   * classification (format + version only), and `validateLegacyProjectBackup`
   * fully structurally validates it against the frozen v22 schema, rejecting
   * garbage explicitly (always naming it as an older app version — see
   * @lumacast/protocol's deck-bundles.ts). A structurally plausible v1
   * document is migrated by `migrateLegacyProjectBackup` — materialized at
   * schema 22, replayed through the exact tested migrations 23+ code path,
   * and read back out as a current-shape (v3) document. Every safety net
   * below (referential integrity, row-count/FK verification, the recoverable
   * file swap) applies identically to every accepted source version.
   */
  restoreProjectBackup(backup: ProjectBackup, options?: RestoreProjectBackupOptions): ProjectRestoreResult;
}

export interface BackupInternals {
  promoteRestoredDatabase(
      tempDb: SqliteDatabase,
      tempPath: string,
      afterRetainActive?: () => void,
    ): ProjectRestoreResult;
  reopenRepositoryConnection(): void;
}

export const backupApi = defineMethods<BackupApi>({
  // ---------------------------------------------------------------------------
  // Project backup (#145): complete, deterministic serialization of every
  // application-owned table. All readers are pure — they never mutate the
  // database — and every row field is constructed explicitly (no object
  // spread) so the column mapping is the visible contract.
  // ---------------------------------------------------------------------------

  exportProjectBackup(): ProjectBackup {
    const schemaVersion = this.db.pragma('user_version', { simple: true }) as number;
    if (schemaVersion !== LATEST_SCHEMA_VERSION) {
      throw new Error(
        `Cannot export a project backup: database schema version ${schemaVersion} does not match the supported version ${LATEST_SCHEMA_VERSION}.`,
      );
    }

    const backup: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion,
      tables: buildProjectBackupTables(this.db),
    };
    return validateProjectBackupDocument(backup);
  },

  /** Validates a project-backup document against the contract without touching the database. */
  validateProjectBackup(backup: unknown): ProjectBackup {
    return validateProjectBackupDocument(backup);
  },

  /**
   * Restores a validated project backup (#146). The active database is never
   * deleted or overwritten in place: rows are inserted into a throwaway
   * same-directory temporary database, validated for row counts and FK
   * integrity, and only then promoted over the active database via a
   * recoverable file swap. `options.hooks` are test-only failure-injection
   * seams. `options.onProgress` is a best-effort observer and cannot alter
   * restore behavior, even if it throws.
   *
   * A v1/schema-22 document (#219 item-model refactor, wave K) is handled
   * BEFORE the normal v3/v2 validation: `isLegacyProjectBackup` is a cheap
   * classification (format + version only), and `validateLegacyProjectBackup`
   * fully structurally validates it against the frozen v22 schema, rejecting
   * garbage explicitly (always naming it as an older app version — see
   * @lumacast/protocol's deck-bundles.ts). A structurally plausible v1
   * document is migrated by `migrateLegacyProjectBackup` — materialized at
   * schema 22, replayed through the exact tested migrations 23+ code path,
   * and read back out as a current-shape (v3) document. Every safety net
   * below (referential integrity, row-count/FK verification, the recoverable
   * file swap) applies identically to every accepted source version.
   */
  restoreProjectBackup(backup: ProjectBackup, options: RestoreProjectBackupOptions = {}): ProjectRestoreResult {
    const totalPhases = 6;
    const report = (
      phase: RestoreProjectBackupProgress['phase'],
      completed: number,
    ) => reportRepositoryProgress(options.onProgress, {
      operation: 'restoreProjectBackup',
      phase,
      completed,
      total: totalPhases,
    });

    report('validation', 0);
    const legacy = isLegacyProjectBackup(backup);
    let document: ProjectBackup;
    if (legacy) {
      const validatedLegacyBackup = validateLegacyProjectBackup(backup);
      report('preparation', 1);
      report('migration', 2);
      document = migrateLegacyProjectBackup(validatedLegacyBackup);
    } else {
      document = validateProjectBackupDocument(backup);
      report('preparation', 1);
    }
    assertProjectBackupReferences(document);

    const tempPath = nextUniqueSiblingPath(this.dbPath, 'restore');
    let tempDb: SqliteDatabase | undefined;
    try {
      tempDb = new SqliteDatabase(tempPath);
      applyConnectionTuning(tempDb);
      if (!legacy) report('migration', 2);
      runMigrations(tempDb, tempPath);
      const tempSchemaVersion = tempDb.pragma('user_version', { simple: true }) as number;
      if (tempSchemaVersion !== LATEST_SCHEMA_VERSION) {
        throw new ProjectBackupValidationError(
          `Invalid project backup: temporary database schema version ${tempSchemaVersion} does not match the supported version ${LATEST_SCHEMA_VERSION}.`,
        );
      }
      if (tempSchemaVersion !== document.schemaVersion) {
        throw new ProjectBackupValidationError(
          `Invalid project backup: document schema version ${document.schemaVersion} does not match the restored database schema version ${tempSchemaVersion}.`,
        );
      }

      options.hooks?.beforeInsert?.(tempDb);
      report('insertion', 3);
      insertProjectBackupRows(tempDb, document);
      options.hooks?.afterInsert?.(tempDb);
      report('verification', 4);
      assertProjectBackupRowCounts(tempDb, document);
      assertProjectBackupForeignKeys(tempDb);
      options.hooks?.beforePromotion?.();

      report('promotion', 5);
      const result = this.promoteRestoredDatabase(tempDb, tempPath, options.hooks?.afterRetainActive);
      report('complete', totalPhases);
      return result;
    } catch (error) {
      if (tempDb) {
        try {
          tempDb.close();
        } catch {
          // Already closed by a failed promotion; the temporary file is
          // removed below regardless.
        }
      }
      removeSqliteSidecars(tempPath);
      fs.rmSync(tempPath, { force: true });
      throw error;
    }
  },
});

export const backupInternals = defineMethods<BackupInternals>({
  /**
   * The recoverable same-filesystem swap: retain the active database under a
   * unique `*.prerecovery-*.sqlite` sibling and move the validated temporary
   * database into the active path.
   */
  promoteRestoredDatabase(
    tempDb: SqliteDatabase,
    tempPath: string,
    afterRetainActive?: () => void,
  ): ProjectRestoreResult {
    tempDb.pragma('wal_checkpoint(TRUNCATE)');
    tempDb.close();
    this.db.pragma('wal_checkpoint(TRUNCATE)');
    this.db.close();

    const retainedPath = nextUniqueSiblingPath(this.dbPath, 'prerecovery');
    try {
      fs.renameSync(this.dbPath, retainedPath);
      moveSqliteSidecars(this.dbPath, retainedPath);
    } catch (error) {
      this.reopenRepositoryConnection();
      throw error;
    }

    try {
      afterRetainActive?.();
      fs.renameSync(tempPath, this.dbPath);
      moveSqliteSidecars(tempPath, this.dbPath);
    } catch (error) {
      let rollbackError: unknown = null;
      try {
        fs.renameSync(retainedPath, this.dbPath);
        moveSqliteSidecars(retainedPath, this.dbPath);
      } catch (rollbackFailure) {
        rollbackError = rollbackFailure;
      }
      removeSqliteSidecars(tempPath);
      fs.rmSync(tempPath, { force: true });
      this.reopenRepositoryConnection();
      if (rollbackError !== null) {
        throw new Error(
          `Project recovery promotion failed and the previous database could not be moved back; it is retained at ${retainedPath}: ${String(rollbackError)}`,
          { cause: error },
        );
      }
      throw error;
    }

    removeSqliteSidecars(tempPath);
    this.reopenRepositoryConnection();
    return { snapshot: this.getSnapshot(), retainedDatabasePath: retainedPath };
  },

  reopenRepositoryConnection(): void {
    this.db = new SqliteDatabase(this.dbPath);
    applyConnectionTuning(this.db);
    // The promoted database is already at LATEST_SCHEMA_VERSION; running the
    // migrations again is a no-op. Seeding is deliberately skipped so the
    // restored state is reproduced faithfully even if the backup legitimately
    // contains no playlist rows.
    runMigrations(this.db, this.dbPath);
  },
});
