import fs from 'node:fs';

/** A rollback stopped before every file could be returned to its original path. */
export class SqliteFileRollbackError extends Error {}

interface SqliteFileMoves {
  move(source: string, target: string): void;
  moveDatabase(source: string, target: string): void;
}

/** Move related files as a group, reversing completed moves if any step fails. */
export function withSqliteFileMoves<T>(operation: (files: SqliteFileMoves) => T): T {
  const completed: Array<{ source: string; target: string }> = [];
  const move = (source: string, target: string): void => {
    // renameSync may replace an existing file on POSIX. Never overwrite it.
    if (fs.existsSync(target)) throw new Error(`Cannot move ${source}: ${target} already exists.`);
    fs.renameSync(source, target);
    completed.push({ source, target });
  };
  const moveDatabase = (source: string, target: string): void => {
    move(source, target);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${source}${suffix}`)) move(`${source}${suffix}`, `${target}${suffix}`);
    }
  };

  try {
    return operation({ move, moveDatabase });
  } catch (error) {
    for (const { source, target } of completed.reverse()) {
      try {
        if (fs.existsSync(source)) throw new Error(`${source} already exists`, { cause: error });
        fs.renameSync(target, source);
      } catch (rollbackError) {
        // Stop here. Later moves may need this path, and overwriting it could
        // destroy the only remaining copy of either database.
        throw new SqliteFileRollbackError(
          `SQLite file rollback failed moving ${target} back to ${source}. Files have been preserved for recovery. Original error: ${String(error)}`,
          { cause: rollbackError },
        );
      }
    }
    throw error;
  }
}
