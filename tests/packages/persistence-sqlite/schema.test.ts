import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { applyMigrationsThroughVersion } from '../../../packages/persistence-sqlite/src/migrations';
import { SqliteDatabase } from '../../../packages/persistence-sqlite/src/sqlite';

// Fingerprints shipped with the last legacy backup and pre-automation schemas.
// Pin the inputs independently of the migrations that construct them.
const historical = [
  [22, 'c4a78006c3da1642ef0c034db0ba2358624d1b5634e36a359833c7bc813e1962'],
  [37, '09adde957600e70b195df2b19c48ee337034628e9d03220a0fe8718b49864685'],
] as const;

it('reproduces the shipped schema at each legacy import boundary', () => {
  const db = new SqliteDatabase(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    for (const [version, fingerprint] of historical) {
      applyMigrationsThroughVersion(db, version);
      const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
        .all<{ type: string; name: string; sql: string | null }>()
        .map((row) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ').trim() ?? null }));
      const tables = Object.fromEntries(objects.filter(({ type }) => type === 'table').map(({ name }) => [name, {
        columns: db.prepare('SELECT * FROM pragma_table_info(?) ORDER BY cid').all(name),
        foreignKeys: db.prepare('SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq').all(name),
        indexes: db.prepare('SELECT * FROM pragma_index_list(?) ORDER BY seq').all<{ name: string }>(name)
          .map((index) => ({ ...index, columns: db.prepare('SELECT * FROM pragma_index_xinfo(?) ORDER BY seqno').all(index.name) })),
      }]));
      const schema = {
        userVersion: db.pragma('user_version', { simple: true }),
        foreignKeysEnabled: db.pragma('foreign_keys', { simple: true }),
        objects, tables, foreignKeyCheck: db.prepare('PRAGMA foreign_key_check').all(),
      };
      expect(createHash('sha256').update(JSON.stringify(schema)).digest('hex'), `schema v${version}`).toBe(fingerprint);
    }
  } finally {
    db.close();
  }
});
