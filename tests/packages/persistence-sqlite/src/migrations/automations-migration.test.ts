// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteDatabase } from '../../../../../packages/persistence-sqlite/src/sqlite';
import { MIGRATIONS } from '../../../../../packages/persistence-sqlite/src/migrations';
import { LEGACY_ACTION_STEPS, LEGACY_EXPECTED_STEPS, stripStepIds } from '../automation-fixtures';

const tempPaths: string[] = [];

function openAtVersion(version: number): SqliteDatabase {
  const dbPath = path.join(os.tmpdir(), `lumacast-automations-migration-${Date.now()}-${Math.random()}.sqlite`);
  tempPaths.push(dbPath);
  const db = new SqliteDatabase(dbPath);
  for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= version)) {
    const apply = db.transaction(() => {
      migration.up(db);
      db.pragma(`user_version = ${migration.version}`);
    });
    apply();
  }
  return db;
}

const T = '2026-01-01T00:00:00.000Z';

function insertCue(db: SqliteDatabase, id: string): void {
  db.prepare('INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'overlay.clearAll', '{}', 'continue', T, T);
}

function insertAction(db: SqliteDatabase, id: string, name: string, scope: string, loop: [number, number | null], order: number): void {
  db.prepare(
    `INSERT INTO actions (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, name, `${name} description`, scope, 'revert', loop[0], loop[1], order, T, T);
}

function insertStep(db: SqliteDatabase, id: string, actionId: string, cueId: string | null, order: number, before: number, after: number): void {
  db.prepare(
    `INSERT INTO action_steps (id, action_id, kind, payload_json, failure_policy, cue_id, order_index, delay_before_ms, delay_after_ms, created_at, updated_at)
     VALUES (?, ?, 'overlay.clearAll', '{}', 'continue', ?, ?, ?, ?, ?, ?)`,
  ).run(id, actionId, cueId, order, before, after, T, T);
}

function tableExists(db: SqliteDatabase, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

afterEach(() => {
  for (const dbPath of tempPaths.splice(0)) fs.rmSync(dbPath, { force: true });
});

describe('v38 automations migration', () => {
  const migration = MIGRATIONS.find((candidate) => candidate.version === 38);

  it('is registered as version 38, directly after playlist-icon', () => {
    expect(migration?.name).toBe('automations');
    expect(MIGRATIONS.find((candidate) => candidate.version === 37)?.name).toBe('playlist-icon');
  });

  it('turns each cue step and its delays into cue and wait steps, in order, keeping everything else on the automation', () => {
    const db = openAtVersion(37);
    try {
      insertCue(db, 'cue-a');
      insertCue(db, 'cue-b');
      insertCue(db, 'cue-c');
      insertAction(db, 'auto-1', 'Opening', 'item', [1, 3], 0);
      insertAction(db, 'auto-2', 'Zero delays', 'slide', [0, null], 1);
      insertAction(db, 'auto-3', 'Empty', 'global', [0, null], 2);
      // Inserted out of order on purpose: order_index decides.
      insertStep(db, 's-2', 'auto-1', 'cue-b', 1, 500, 0);
      insertStep(db, 's-1', 'auto-1', 'cue-a', 0, 0, 250);
      insertStep(db, 's-3', 'auto-1', 'cue-c', 2, 100, 200);
      insertStep(db, 's-4', 'auto-2', 'cue-a', 0, 0, 0);
      insertStep(db, 's-5', 'auto-2', 'cue-b', 1, 0, 0);

      migration!.up(db);

      expect(tableExists(db, 'actions')).toBe(false);
      expect(tableExists(db, 'action_steps')).toBe(false);
      const rows = db.prepare('SELECT * FROM automations ORDER BY order_index').all() as Array<Record<string, unknown>>;
      expect(rows.map(({ steps_json: _steps, ...rest }) => rest)).toEqual([
        { id: 'auto-1', name: 'Opening', description: 'Opening description', scope_level: 'item', on_scope_exit: 'revert', loop_enabled: 1, loop_count: 3, order_index: 0, created_at: T, updated_at: T },
        { id: 'auto-2', name: 'Zero delays', description: 'Zero delays description', scope_level: 'slide', on_scope_exit: 'revert', loop_enabled: 0, loop_count: null, order_index: 1, created_at: T, updated_at: T },
        { id: 'auto-3', name: 'Empty', description: 'Empty description', scope_level: 'global', on_scope_exit: 'revert', loop_enabled: 0, loop_count: null, order_index: 2, created_at: T, updated_at: T },
      ]);
      const steps = rows.map((row) => JSON.parse(row.steps_json as string));
      expect(stripStepIds(steps[0])).toEqual([
        { kind: 'cue', cueId: 'cue-a' },
        { kind: 'wait', durationMs: 250 },
        { kind: 'wait', durationMs: 500 },
        { kind: 'cue', cueId: 'cue-b' },
        { kind: 'wait', durationMs: 100 },
        { kind: 'cue', cueId: 'cue-c' },
        { kind: 'wait', durationMs: 200 },
      ]);
      expect(stripStepIds(steps[1])).toEqual([
        { kind: 'cue', cueId: 'cue-a' },
        { kind: 'cue', cueId: 'cue-b' },
      ]);
      expect(steps[2]).toEqual([]);

      const ids = steps.flat().map((step: { id: string }) => step.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id: unknown) => typeof id === 'string' && id.length > 0)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('gives the same steps as restoring the same rows from a schema-37 backup', () => {
    const db = openAtVersion(37);
    try {
      for (const cue of ['cue-1', 'cue-2', 'cue-3']) insertCue(db, cue);
      insertAction(db, 'automation-1', 'First', 'item', [0, null], 0);
      insertAction(db, 'automation-2', 'Second', 'slide', [1, 3], 1);
      for (const row of LEGACY_ACTION_STEPS) {
        insertStep(db, row.id, row.action_id, row.cue_id, row.order_index, row.delay_before_ms, row.delay_after_ms);
      }

      migration!.up(db);

      const rows = db.prepare('SELECT id, steps_json FROM automations ORDER BY order_index').all() as Array<{ id: string; steps_json: string }>;
      for (const row of rows) expect(stripStepIds(JSON.parse(row.steps_json))).toEqual(LEGACY_EXPECTED_STEPS[row.id]);
    } finally {
      db.close();
    }
  });

  it('keeps cues untouched and renames only the automation bindings', () => {
    const db = openAtVersion(37);
    try {
      insertCue(db, 'cue-a');
      insertAction(db, 'auto-1', 'Opening', 'global', [0, null], 0);
      insertStep(db, 's-1', 'auto-1', 'cue-a', 0, 0, 0);
      db.prepare(
        `INSERT INTO trigger_bindings (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', 1, ?, ?)`,
      ).run('binding-cue', 'slide.take', 'slide-1', 'cue', 'cue-a', T, T);
      db.prepare(
        `INSERT INTO trigger_bindings (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', 0, ?, ?)`,
      ).run('binding-macro', 'app.startup', null, 'macro', 'auto-1', T, T);

      migration!.up(db);

      expect(db.prepare('SELECT id, target_type, target_id, enabled FROM trigger_bindings ORDER BY id').all()).toEqual([
        { id: 'binding-cue', target_type: 'cue', target_id: 'cue-a', enabled: 1 },
        { id: 'binding-macro', target_type: 'automation', target_id: 'auto-1', enabled: 0 },
      ]);
      expect(db.prepare('SELECT id, kind, payload_json FROM cues').all()).toEqual([{ id: 'cue-a', kind: 'overlay.clearAll', payload_json: '{}' }]);
    } finally {
      db.close();
    }
  });

  it('drops a step whose cue is gone', () => {
    const db = openAtVersion(37);
    try {
      insertCue(db, 'cue-a');
      insertAction(db, 'auto-1', 'Opening', 'global', [0, null], 0);
      insertStep(db, 's-1', 'auto-1', 'cue-a', 0, 0, 0);
      insertStep(db, 's-2', 'auto-1', null, 1, 400, 400);

      migration!.up(db);

      const row = db.prepare('SELECT steps_json FROM automations').get() as { steps_json: string };
      expect(stripStepIds(JSON.parse(row.steps_json))).toEqual([{ kind: 'cue', cueId: 'cue-a' }]);
    } finally {
      db.close();
    }
  });

  it('indexes automations by order and runs cleanly on an empty database', () => {
    const db = openAtVersion(37);
    try {
      migration!.up(db);

      expect(db.prepare('SELECT COUNT(*) AS count FROM automations').get()).toEqual({ count: 0 });
      const index = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_automations%'").all();
      expect(index).toEqual([{ name: 'idx_automations_order_index' }]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
