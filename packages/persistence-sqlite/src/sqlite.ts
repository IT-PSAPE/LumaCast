import { createRequire } from 'node:module';
import type { DatabaseSync as NodeSqliteDatabaseSync, StatementSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

interface DatabaseOptions {
  readonly?: boolean;
}

interface PragmaOptions {
  simple?: boolean;
}

const STATEMENT_CACHE_MAX_SIZE = 128;

function normalizeRow<T>(row: T): T {
  if (!row || Array.isArray(row) || typeof row !== 'object') {
    return row;
  }

  return { ...(row as Record<string, unknown>) } as T;
}

function executeStatement<TResult>(method: (...parameters: never[]) => TResult, parameters: unknown[]): TResult {
  if (parameters.length === 1) {
    const [firstParameter] = parameters;

    if (Array.isArray(firstParameter)) {
      return method(...(firstParameter as never[]));
    }

    if (firstParameter != null && typeof firstParameter === 'object') {
      return method(firstParameter as never);
    }
  }

  return method(...(parameters as never[]));
}

/** Resolves to `never` for a Promise-like return, so an async callback fails to type-check. */
export type SynchronousResult<T> = T extends PromiseLike<unknown> ? never : T;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as { then?: unknown }).then === 'function';
}

export class SqliteStatement {
  constructor(private statement: StatementSync) {}

  run(...parameters: unknown[]): ReturnType<StatementSync['run']> {
    return executeStatement(this.statement.run.bind(this.statement) as (...parameters: never[]) => ReturnType<StatementSync['run']>, parameters);
  }

  get<T>(...parameters: unknown[]): T {
    return normalizeRow(
      executeStatement(this.statement.get.bind(this.statement) as (...parameters: never[]) => T, parameters)
    );
  }

  all<T>(...parameters: unknown[]): T[] {
    const rows = executeStatement(this.statement.all.bind(this.statement) as (...parameters: never[]) => T[], parameters);
    return rows.map((row) => normalizeRow(row));
  }

  /**
   * `all` for a read of thousands of rows. node:sqlite builds every row object
   * as a slow dictionary that then has to be copied, so this asks for arrays
   * and names the columns itself, which gives the same rows in about half the time.
   */
  scan<T>(...parameters: unknown[]): T[] {
    this.statement.setReturnArrays(true);
    try {
      const names = this.statement.columns().map((column) => column.name);
      const rows = executeStatement(this.statement.all.bind(this.statement) as unknown as (...parameters: never[]) => unknown[][], parameters);
      return rows.map((values) => {
        const row: Record<string, unknown> = {};
        for (let index = 0; index < names.length; index += 1) row[names[index]] = values[index];
        return row as T;
      });
    } finally {
      this.statement.setReturnArrays(false);
    }
  }
}

export class SqliteDatabase {
  private database: NodeSqliteDatabaseSync;
  private statementCache = new Map<string, SqliteStatement>();
  private closed = false;

  constructor(filename: string, options: DatabaseOptions = {}) {
    this.database = new DatabaseSync(filename, { readOnly: options.readonly ?? false });
  }

  close(): void {
    if (this.closed) return;
    this.statementCache.clear();
    this.closed = true;
    this.database.close();
  }

  exec(sql: string): void {
    this.database.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    if (this.closed) {
      throw new Error('Cannot prepare statements on a closed database.');
    }

    const cached = this.statementCache.get(sql);
    if (cached) {
      this.statementCache.delete(sql);
      this.statementCache.set(sql, cached);
      return cached;
    }

    const statement = new SqliteStatement(this.database.prepare(sql));
    if (this.statementCache.size >= STATEMENT_CACHE_MAX_SIZE) {
      const oldestSql = this.statementCache.keys().next().value;
      if (oldestSql !== undefined) {
        this.statementCache.delete(oldestSql);
      }
    }
    this.statementCache.set(sql, statement);
    return statement;
  }

  pragma(command: string, options: PragmaOptions = {}): unknown {
    const normalizedCommand = command.trim().replace(/;$/, '');

    if (normalizedCommand.includes('=')) {
      this.database.exec(`PRAGMA ${normalizedCommand}`);
      return undefined;
    }

    const row = normalizeRow<Record<string, unknown> | undefined>(
      this.database.prepare(`PRAGMA ${normalizedCommand}`).get() as Record<string, unknown> | undefined
    );

    if (!row) {
      return undefined;
    }

    if (options.simple) {
      return Object.values(row)[0];
    }

    return row;
  }

  private transactionDepth = 0;

  /**
   * Wraps `callback` in a transaction. The outermost call uses
   * `BEGIN IMMEDIATE`; nested calls use SAVEPOINTs so transactional methods
   * can safely call each other. A failing ROLLBACK never masks the original
   * error: the original is rethrown with the rollback failure attached as
   * `rollbackError`. The callback must be synchronous: a Promise-returning
   * callback is a type error and, if one slips through a cast, a runtime
   * `TypeError` that rolls the transaction back.
   */
  transaction<TArgs extends unknown[], TResult>(callback: (...args: TArgs) => SynchronousResult<TResult>): (...args: TArgs) => TResult {
    return (...args: TArgs) => {
      const nested = this.transactionDepth > 0;
      const savepoint = `lumacast_sp_${this.transactionDepth}`;
      this.database.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
      this.transactionDepth += 1;

      try {
        const result = callback(...args);
        // A thenable would COMMIT before its awaited work ran and never roll
        // back on a later rejection; the type forbids it, this catches casts.
        if (isThenable(result)) {
          throw new TypeError('SqliteDatabase.transaction callbacks must be synchronous; got a thenable. Await outside the transaction.');
        }
        this.database.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
        return result;
      } catch (error) {
        try {
          if (nested) {
            this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
          } else {
            this.database.exec('ROLLBACK');
          }
        } catch (rollbackError) {
          if (error instanceof Error) {
            (error as Error & { rollbackError?: unknown }).rollbackError = rollbackError;
          }
        }
        throw error;
      } finally {
        this.transactionDepth -= 1;
      }
    };
  }
}
