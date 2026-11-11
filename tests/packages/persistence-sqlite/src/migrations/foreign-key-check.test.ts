// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteDatabase } from '../../../../../packages/persistence-sqlite/src/sqlite';
import { LATEST_SCHEMA_VERSION, runMigrations } from '../../../../../packages/persistence-sqlite/src/migrations/runner';
import type { Migration } from '../../../../../packages/persistence-sqlite/src/migrations/types';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function upgradedDb(): { db: SqliteDatabase; dbPath: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-fk-check-'));
  dirs.push(dir);
  const dbPath = path.join(dir, 'lumacast.sqlite');
  const db = new SqliteDatabase(dbPath);
  runMigrations(db, dbPath);
  return { db, dbPath, dir };
}

function fixture(requiresForeignKeysOff: boolean): Migration {
  return {
    version: LATEST_SCHEMA_VERSION + 1,
    name: 'fixture-orphan',
    requiresForeignKeysOff,
    up(db) {
      db.exec('CREATE TABLE fx_parent (id TEXT PRIMARY KEY)');
      db.exec('CREATE TABLE fx_child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES fx_parent(id))');
      db.exec("INSERT INTO fx_child (id, parent_id) VALUES ('c1', 'missing')");
    },
  };
}

describe('runMigrations foreign_key_check', () => {
  it('rolls back and keeps the backup when a foreign-keys-off migration leaves an orphan', () => {
    const { db, dbPath, dir } = upgradedDb();
    let backup: string | undefined;
    expect(() =>
      runMigrations(db, dbPath, {
        migrations: [fixture(true)],
        onBackupCreated: (p) => {
          backup = p;
        },
      })
    ).toThrow(/foreign key violation/);

    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'fx_child'").get()).toBeUndefined();
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(backup && fs.existsSync(backup)).toBe(true);
    expect(fs.readdirSync(dir).length).toBeGreaterThan(1);
    db.close();
  });

  it('commits a foreign-keys-off migration with no violations', () => {
    const { db, dbPath } = upgradedDb();
    const clean: Migration = {
      version: LATEST_SCHEMA_VERSION + 1,
      name: 'fixture-clean',
      requiresForeignKeysOff: true,
      up: (d) => d.exec('CREATE TABLE fx_ok (id TEXT PRIMARY KEY)'),
    };
    runMigrations(db, dbPath, { migrations: [clean] });
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION + 1);
    db.close();
  });
});
