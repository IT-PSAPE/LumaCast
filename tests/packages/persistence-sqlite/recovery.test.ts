import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CastRepository, FutureSchemaVersionError, LATEST_SCHEMA_VERSION, runMigrations } from '@lumacast/persistence-sqlite';
import { applyMigrationsThroughVersion } from '../../../packages/persistence-sqlite/src/migrations';
import { SqliteDatabase } from '../../../packages/persistence-sqlite/src/sqlite';

function withDatabasePath(test: (dbPath: string, root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-recovery-test-'));
  try {
    test(path.join(root, 'project.sqlite'), root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function openRepository(dbPath: string, root: string): CastRepository {
  return new CastRepository({ dbPath, userDataPath: root, documentsPath: root, seed: false });
}

describe('project persistence and recovery', () => {
  it('restores a backup and preserves the previous database across reopening', () => {
    withDatabasePath((dbPath, root) => {
      let repository = openRepository(dbPath, root);
      try {
        repository.createItem({ type: 'presentation', title: 'Opening' });
        const backup = repository.exportProjectBackup();
        repository.createItem({ type: 'presentation', title: 'Closing' });
        const result = repository.restoreProjectBackup(backup);
        expect(fs.existsSync(result.retainedDatabasePath)).toBe(true);
        expect(repository.getSnapshot().presentations.map((item) => item.title)).toEqual(['Opening']);
        repository.close();
        repository = openRepository(dbPath, root);
        expect(repository.exportProjectBackup()).toEqual(backup);
      } finally {
        repository.close();
      }
    });
  });

  it('rejects missing references without changing the active project', () => {
    withDatabasePath((dbPath, root) => {
      const repository = openRepository(dbPath, root);
      try {
        repository.createItem({ type: 'presentation', title: 'Keep' });
        const original = repository.exportProjectBackup();
        const invalid = structuredClone(original);
        invalid.tables.presentations[0]!.theme_id = 'missing-theme';
        expect(() => repository.restoreProjectBackup(invalid)).toThrow(/references missing id missing-theme/);
        expect(repository.exportProjectBackup()).toEqual(original);
      } finally {
        repository.close();
      }
    });
  });

  it('rolls back a failed promotion and leaves the repository usable', () => {
    withDatabasePath((dbPath, root) => {
      const repository = openRepository(dbPath, root);
      try {
        const empty = repository.exportProjectBackup();
        repository.createItem({ type: 'lyric', title: 'Keep' });
        expect(() => repository.restoreProjectBackup(empty, {
          hooks: { afterRetainActive: () => { throw new Error('promotion interrupted'); } },
        })).toThrow('promotion interrupted');
        expect(repository.getSnapshot().lyrics.map((item) => item.title)).toEqual(['Keep']);
        repository.createItem({ type: 'lyric', title: 'Next' });
        expect(repository.getSnapshot().lyrics).toHaveLength(2);
      } finally {
        repository.close();
      }
    });
  });

  it('migrates ordered legacy cue delays into automation steps', () => {
    withDatabasePath((dbPath, root) => {
      const legacy = new SqliteDatabase(dbPath);
      try {
        applyMigrationsThroughVersion(legacy, 37);
        legacy.exec(`
          INSERT INTO actions (id, name, description, created_at, updated_at)
            VALUES ('action', 'Sequence', '', '2026-01-01', '2026-01-01');
          INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at)
            VALUES ('cue', 'overlay.clearAll', '{}', 'continue', '2026-01-01', '2026-01-01');
          INSERT INTO action_steps
            (id, action_id, kind, payload_json, failure_policy, created_at, updated_at, cue_id, order_index, delay_before_ms, delay_after_ms)
            VALUES ('step', 'action', 'overlay.clearAll', '{}', 'continue', '2026-01-01', '2026-01-01', 'cue', 0, 100, 200);
          INSERT INTO trigger_bindings (id, trigger_type, target_type, target_id, created_at, updated_at)
            VALUES ('binding', 'app.startup', 'macro', 'action', '2026-01-01', '2026-01-01');
        `);
      } finally {
        legacy.close();
      }
      const repository = openRepository(dbPath, root);
      try {
        const snapshot = repository.getSnapshot();
        expect(snapshot.automations[0]?.steps).toEqual([
          expect.objectContaining({ kind: 'wait', durationMs: 100 }),
          expect.objectContaining({ kind: 'cue', cueId: 'cue' }),
          expect.objectContaining({ kind: 'wait', durationMs: 200 }),
        ]);
        expect(snapshot.triggerBindings[0]).toMatchObject({ targetType: 'automation', targetId: 'action' });
      } finally {
        repository.close();
      }
    });
  });

  it('refuses a future schema without modifying its version', () => {
    const db = new SqliteDatabase(':memory:');
    try {
      db.pragma(`user_version = ${LATEST_SCHEMA_VERSION + 1}`);
      expect(() => runMigrations(db, ':memory:')).toThrow(FutureSchemaVersionError);
      expect(db.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION + 1);
    } finally {
      db.close();
    }
  });
});
