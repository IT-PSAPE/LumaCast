// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteDatabase } from '../../../../packages/persistence-sqlite/src/sqlite';

const openDatabases: SqliteDatabase[] = [];

function openMemoryDatabase(): SqliteDatabase {
  const db = new SqliteDatabase(':memory:');
  openDatabases.push(db);
  return db;
}

function closeMemoryDatabase(db: SqliteDatabase): void {
  const index = openDatabases.indexOf(db);
  if (index >= 0) {
    openDatabases.splice(index, 1);
  }
  db.close();
}

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

describe('SqliteDatabase.prepare', () => {
  it('reuses the same prepared statement for identical SQL and prepares distinct SQL separately', () => {
    const db = openMemoryDatabase();
    const raw = (db as unknown as { database: { prepare: (sql: string) => unknown } }).database;
    const prepareSpy = vi.spyOn(raw, 'prepare');

    const first = db.prepare('SELECT 1 AS value');
    const second = db.prepare('SELECT 1 AS value');
    const third = db.prepare('SELECT 2 AS value');

    expect(first).toBe(second);
    expect(third).not.toBe(first);
    expect(prepareSpy).toHaveBeenCalledTimes(2);
    expect(prepareSpy.mock.calls.map(([sql]) => sql)).toEqual([
      'SELECT 1 AS value',
      'SELECT 2 AS value',
    ]);
  });

  it('closes cached statements with the database and rejects new prepares afterward', () => {
    const db = openMemoryDatabase();
    const raw = (db as unknown as { database: { close: () => void } }).database;
    const closeSpy = vi.spyOn(raw, 'close');

    db.prepare('SELECT 1 AS value');
    closeMemoryDatabase(db);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(() => db.prepare('SELECT 1 AS value')).toThrow();
  });

  it('caps the cache with LRU eviction while keeping recently reused statements cached', () => {
    const db = openMemoryDatabase();
    const raw = (db as unknown as { database: { prepare: (sql: string) => unknown } }).database;
    const cache = (db as unknown as { statementCache: Map<string, unknown> }).statementCache;
    const prepareSpy = vi.spyOn(raw, 'prepare');

    const reusedSql = 'SELECT 0 AS value';
    db.prepare(reusedSql);
    for (let index = 1; index <= 127; index += 1) {
      db.prepare(`SELECT ${index} AS value`);
    }

    db.prepare(reusedSql);
    db.prepare('SELECT 128 AS value');

    expect(cache.size).toBe(128);
    expect(cache.has(reusedSql)).toBe(true);
    expect(cache.has('SELECT 1 AS value')).toBe(false);

    const preparesBeforeMiss = prepareSpy.mock.calls.length;
    db.prepare('SELECT 1 AS value');
    expect(prepareSpy).toHaveBeenCalledTimes(preparesBeforeMiss + 1);

    const preparesBeforeHit = prepareSpy.mock.calls.length;
    db.prepare(reusedSql);
    expect(prepareSpy).toHaveBeenCalledTimes(preparesBeforeHit);
  });
});

describe('SqliteDatabase.transaction', () => {
  function withTable(): SqliteDatabase {
    const db = openMemoryDatabase();
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)');
    return db;
  }
  const count = (db: SqliteDatabase) => (db.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n;

  it('nests via savepoints and commits both levels', () => {
    const db = withTable();
    const inner = db.transaction(() => db.exec('INSERT INTO t VALUES (2)'));
    db.transaction(() => {
      db.exec('INSERT INTO t VALUES (1)');
      inner();
    })();
    expect(count(db)).toBe(2);
  });

  it('rolls back only the inner level when the inner callback throws and the outer catches', () => {
    const db = withTable();
    const inner = db.transaction(() => {
      db.exec('INSERT INTO t VALUES (2)');
      throw new Error('inner');
    });
    db.transaction(() => {
      db.exec('INSERT INTO t VALUES (1)');
      expect(inner).toThrow('inner');
    })();
    expect(count(db)).toBe(1);
  });

  it('rolls everything back when the error propagates through the outer level', () => {
    const db = withTable();
    const inner = db.transaction(() => db.exec('INSERT INTO t VALUES (2)'));
    expect(() =>
      db.transaction(() => {
        db.exec('INSERT INTO t VALUES (1)');
        inner();
        throw new Error('outer');
      })()
    ).toThrow('outer');
    expect(count(db)).toBe(0);
    db.transaction(() => db.exec('INSERT INTO t VALUES (3)'))();
    expect(count(db)).toBe(1);
  });

  it('rejects async callbacks at the type level', () => {
    const db = withTable();
    // @ts-expect-error a Promise-returning callback would COMMIT before its work ran
    const asyncCallback = db.transaction(async () => db.exec('INSERT INTO t VALUES (1)'));
    expect(() => asyncCallback()).toThrow(/must be synchronous/);
    expect(count(db)).toBe(0);
  });

  it('throws and rolls back when a callback returns a thenable', () => {
    const db = withTable();
    const asyncCallback = db.transaction((async () => {
      db.exec('INSERT INTO t VALUES (1)');
    }) as () => void);
    expect(() => asyncCallback()).toThrow(/must be synchronous/);
    expect(count(db)).toBe(0);
    db.transaction(() => db.exec('INSERT INTO t VALUES (2)'))();
    expect(count(db)).toBe(1);
  });

  it('rolls a nested thenable back to its savepoint only', () => {
    const db = withTable();
    const inner = db.transaction((() => ({ then: () => undefined })) as () => void);
    db.transaction(() => {
      db.exec('INSERT INTO t VALUES (1)');
      expect(() => inner()).toThrow(/must be synchronous/);
    })();
    expect(count(db)).toBe(1);
  });

  it('does not mask the original error when ROLLBACK itself fails', () => {
    const db = withTable();
    const raw = (db as unknown as { database: { exec: (sql: string) => void } }).database;
    const realExec = raw.exec.bind(raw);
    raw.exec = (sql: string) => {
      if (sql === 'ROLLBACK') throw new Error('rollback boom');
      realExec(sql);
    };
    let caught: unknown;
    try {
      db.transaction(() => {
        throw new Error('original');
      })();
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toBe('original');
    expect(((caught as { rollbackError?: Error }).rollbackError)?.message).toBe('rollback boom');
    raw.exec = realExec;
    realExec('ROLLBACK');
  });
});
