// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteDatabase } from '../../../../../packages/persistence-sqlite/src/sqlite';
import { MIGRATIONS } from '../../../../../packages/persistence-sqlite/src/migrations';

const tempPaths: string[] = [];

function openAtVersion(version: number): SqliteDatabase {
  const dbPath = path.join(os.tmpdir(), `lumacast-playlist-icon-migration-${Date.now()}-${Math.random()}.sqlite`);
  tempPaths.push(dbPath);
  const db = new SqliteDatabase(dbPath);
  for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= version)) {
    const foreignKeysWereEnabled = migration.requiresForeignKeysOff
      ? Boolean(db.pragma('foreign_keys', { simple: true }))
      : null;
    if (migration.requiresForeignKeysOff) db.pragma('foreign_keys = OFF');
    try {
      const apply = db.transaction(() => {
        migration.up(db);
        db.pragma(`user_version = ${migration.version}`);
      });
      apply();
    } finally {
      if (migration.requiresForeignKeysOff) db.pragma(`foreign_keys = ${foreignKeysWereEnabled ? 'ON' : 'OFF'}`);
    }
  }
  return db;
}

function playlistColumns(db: SqliteDatabase): Array<{ name: string; type: string; notnull: number }> {
  return db.prepare('PRAGMA table_info(playlists)').all() as Array<{ name: string; type: string; notnull: number }>;
}

afterEach(() => {
  for (const dbPath of tempPaths.splice(0)) fs.rmSync(dbPath, { force: true });
});

describe('v37 playlist icon migration', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === 37);

  it('is registered as version 37, directly after timers', () => {
    expect(migration?.name).toBe('playlist-icon');
    expect(MIGRATIONS.find((candidate) => candidate.version === 36)?.name).toBe('timers');
  });

  it('adds a nullable icon column and leaves existing playlists with a null icon', () => {
    const db = openAtVersion(36);
    try {
      expect(playlistColumns(db).some((column) => column.name === 'icon')).toBe(false);
      db.prepare('INSERT INTO playlists (id, name, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run('pl-1', 'Sunday', 0, 'now', 'now');

      migration!.up(db);

      const icon = playlistColumns(db).find((column) => column.name === 'icon');
      expect(icon).toMatchObject({ type: 'TEXT', notnull: 0 });
      expect(db.prepare('SELECT id, name, icon FROM playlists').all()).toEqual([{ id: 'pl-1', name: 'Sunday', icon: null }]);
    } finally {
      db.close();
    }
  });

  it('is safe to run again and keeps an icon that was already stored', () => {
    const db = openAtVersion(37);
    try {
      db.prepare('INSERT INTO playlists (id, name, icon, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('pl-1', 'Sunday', 'church', 0, 'now', 'now');

      expect(() => migration!.up(db)).not.toThrow();

      expect(playlistColumns(db).filter((column) => column.name === 'icon')).toHaveLength(1);
      expect(db.prepare('SELECT icon FROM playlists WHERE id = ?').get('pl-1')).toEqual({ icon: 'church' });
    } finally {
      db.close();
    }
  });
});
