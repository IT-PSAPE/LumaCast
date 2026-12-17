import { describe, expect, it } from 'vitest';
import { ACTION_SCHEMAS, CodecError, decodeActionParams } from '@lumacast/protocol';
import {
  LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS,
  PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS,
  PROJECT_BACKUP_TABLE_KEYS,
} from '../../../../packages/protocol/src/project-backup-specs';

const context = { boundary: 'agent-tool', operation: 'project.restoreBackup', path: '' };
const emptyTables = (keys: readonly string[]): Record<string, unknown[]> => Object.fromEntries(keys.map((key) => [key, []]));
const decode = (input: unknown) => decodeActionParams('project.restoreBackup', input, context);
const timestamp = { created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' };

describe('project.restoreBackup action', () => {
  it('accepts a current backup and advertises the strict current export shape', () => {
    const backup = { format: 'cast-project-backup', version: 3, schemaVersion: 38, tables: emptyTables(PROJECT_BACKUP_TABLE_KEYS) };
    expect(decode(backup)).toEqual(backup);
    const schema = ACTION_SCHEMAS['project.restoreBackup'].params.toJsonSchema();
    expect(schema).toMatchObject({ type: 'object', additionalProperties: false, properties: {
      version: { const: 3 }, schemaVersion: { const: 38 }, tables: { type: 'object', additionalProperties: false },
    } });
  });

  it('normalizes an older playlist without changing the input', () => {
    const { automations: _automations, ...tables } = emptyTables(PROJECT_BACKUP_TABLE_KEYS);
    const playlist = { id: 'playlist-1', name: 'Service', order_index: 0, ...timestamp };
    const backup = { format: 'cast-project-backup', version: 3, schemaVersion: 36, tables: {
      ...tables, actions: [], action_steps: [], playlists: [playlist],
    } };
    const original = structuredClone(backup);
    expect(decode(backup)).toMatchObject({ version: 3, schemaVersion: 38, tables: {
      playlists: [{ ...playlist, icon: null }], automations: [],
    } });
    expect(backup).toEqual(original);
  });

  it('converts schema 37 actions and macro bindings to current automations', () => {
    const tables = emptyTables(PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS);
    const backup = { format: 'cast-project-backup', version: 3, schemaVersion: 37, tables: {
      ...tables,
      cues: [{ id: 'cue-1', kind: 'overlay.clearAll', payload_json: '{}', failure_policy: 'continue', ...timestamp }],
      actions: [{ id: 'action-1', name: 'Start', description: '', scope_level: 'global', on_scope_exit: 'cancel', loop_enabled: 0, loop_count: null, order_index: 0, ...timestamp }],
      action_steps: [{ id: 'step-1', action_id: 'action-1', kind: 'overlay.clearAll', payload_json: '{}', failure_policy: 'continue', cue_id: 'cue-1', order_index: 0, delay_before_ms: 0, delay_after_ms: 0, ...timestamp }],
      trigger_bindings: [{ id: 'binding-1', trigger_type: 'app.startup', source_id: null, target_type: 'macro', target_id: 'action-1', config_json: '{}', enabled: 1, ...timestamp }],
    } };
    const result = decode(backup) as { schemaVersion: number; tables: { automations: Array<{ steps_json: string }>; trigger_bindings: unknown[] } };
    expect(result.schemaVersion).toBe(38);
    expect(JSON.parse(result.tables.automations[0].steps_json)).toEqual([{ id: expect.any(String), kind: 'cue', cueId: 'cue-1' }]);
    expect(result.tables.trigger_bindings[0]).toMatchObject({ target_type: 'automation', target_id: 'action-1' });
    expect(result.tables).not.toHaveProperty('actions');
  });

  it.each([30, 31, 32])('normalizes format 2 schema %i and discards Talk content', (schemaVersion) => {
    const tables = emptyTables(LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS);
    if (schemaVersion === 30) delete tables.playback_schedules;
    tables.talks = [{ id: 'talk-1', title: 'Old talk', theme_id: null, order_index: 0, ...timestamp }];
    expect(decode({ format: 'cast-project-backup', version: 2, schemaVersion, tables })).toMatchObject({
      version: 3, schemaVersion: 38, tables: { presentations: [], lyrics: [], automations: [], playback_schedules: [] },
    });
  });

  it('rejects unsupported versions, unexpected fields and malformed legacy rows at the tool boundary', () => {
    const backup = { format: 'cast-project-backup', version: 3, schemaVersion: 36, tables: {
      ...emptyTables(PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS),
      playlists: [{ id: 'p', name: 4, order_index: 0, ...timestamp }],
    } };
    expect(() => decode(backup)).toThrow(CodecError);
    expect(() => decode(backup)).toThrow(/tables.playlists\[0\].name/);
    expect(() => decode({ ...backup, schemaVersion: 39 })).toThrow(/Unsupported backup format\/schema/);
    expect(() => decode({ ...backup, version: 1 })).toThrow(/legacy import path/);
    expect(() => decode({ ...backup, extra: true })).toThrow(/envelope must have exactly/);
  });
});
