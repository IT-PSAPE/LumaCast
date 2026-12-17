import { describe, expect, it, vi } from 'vitest';
import type { ProjectBackup, ProjectBackupTables } from '../../../../packages/protocol/src/project-backup';
import {
  PROJECT_BACKUP_FORMAT,
  PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
  PROJECT_BACKUP_VERSION,
  validateProjectBackup,
  validateProjectBackupAsync,
} from '../../../../packages/protocol/src/deck-bundles';

function makeBackup(playlists: ProjectBackupTables['playlists'] = []): ProjectBackup {
  return {
    format: PROJECT_BACKUP_FORMAT,
    version: PROJECT_BACKUP_VERSION,
    schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
    tables: {
      presentations: [],
      lyrics: [],
      slides: [],
      slide_elements: [],
      slide_tags: [],
      timers: [],
      playlists,
      playlist_entries: [],
      image_assets: [],
      video_assets: [],
      audio_assets: [],
      overlays: [],
      presentation_themes: [],
      lyric_themes: [],
      overlay_themes: [],
      stages: [],
      cues: [],
      automations: [],
      trigger_bindings: [],
      playback_schedules: [],
    },
  };
}

/** Documents older than schema 38 hold actions and action_steps where a current one holds automations. */
function beforeAutomations<T extends Record<string, unknown>>(tables: T): Omit<T, 'automations'> & { actions: []; action_steps: [] } {
  const { automations: _automations, ...rest } = tables;
  return { ...rest, actions: [], action_steps: [] };
}

function makePlaylistRow(index: number): ProjectBackupTables['playlists'][number] {
  return {
    id: `playlist-${index}`,
    name: `Playlist ${index}`,
    icon: null,
    order_index: index,
    created_at: '2026-08-22T00:00:00.000Z',
    updated_at: '2026-08-22T00:00:00.000Z',
  };
}

describe('validateProjectBackupAsync', () => {
  it('preserves Exit bindings in synchronous and asynchronous backup validation', async () => {
    const backup = makeBackup();
    backup.tables.trigger_bindings.push({
      id: 'exit', trigger_type: 'slide.exit', source_id: 'slide-1', target_type: 'cue', target_id: 'cue-1',
      config_json: '{}', enabled: 1, created_at: 'now', updated_at: 'now',
    });
    expect(validateProjectBackup(backup).tables.trigger_bindings[0].trigger_type).toBe('slide.exit');
    expect((await validateProjectBackupAsync(backup)).tables.trigger_bindings[0].trigger_type).toBe('slide.exit');
  });

  it('returns the original valid backup object', async () => {
    const backup = makeBackup([makePlaylistRow(0)]);

    await expect(validateProjectBackupAsync(backup)).resolves.toBe(backup);
  });

  it('normalizes a pre-tag v3/schema-33 backup with empty tags and null slide assignments', async () => {
    const backup = makeBackup();
    backup.tables.slides.push({
      id: 'slide-1',
      presentation_id: 'presentation-1',
      lyric_id: null,
      presentation_theme_id: null,
      lyric_theme_id: null,
      overlay_theme_id: null,
      overlay_id: null,
      stage_id: null,
      tag_id: null,
      kind: 'presentation',
      width: 1920,
      height: 1080,
      notes: '',
      background_json: null,
      background_source: null,
      order_index: 0,
      created_at: '2026-08-22T00:00:00.000Z',
      updated_at: '2026-08-22T00:00:00.000Z',
    });
    const legacyTables = JSON.parse(JSON.stringify(backup.tables)) as Record<string, unknown>;
    delete legacyTables.slide_tags;
    delete legacyTables.timers;
    legacyTables.slides = (legacyTables.slides as Array<Record<string, unknown>>).map(({ tag_id: _tagId, ...slide }) => slide);
    const legacy = { ...backup, schemaVersion: 33, tables: beforeAutomations(legacyTables) };

    const normalized = validateProjectBackup(legacy);
    await expect(validateProjectBackupAsync(legacy)).resolves.toEqual(normalized);
    expect(normalized.schemaVersion).toBe(PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION);
    expect(normalized.tables.slide_tags).toEqual([]);
    expect(normalized.tables.slides[0].tag_id).toBeNull();
  });

  it('normalizes a schema-34 lyric to no runtime blank slides', () => {
    const backup = makeBackup();
    const lyric = {
      id: 'lyric-1', title: 'Song', theme_id: null, order_index: 0,
      created_at: '2026-08-22T00:00:00.000Z', updated_at: '2026-08-22T00:00:00.000Z',
    };
    const { timers: _timers, ...tablesWithoutTimers } = backup.tables;
    const legacy = {
      ...backup,
      schemaVersion: 34,
      tables: beforeAutomations({ ...tablesWithoutTimers, lyrics: [lyric] }),
    };

    expect(validateProjectBackup(legacy).tables.lyrics[0]?.blank_slide_mode).toBe('none');
  });

  it('normalizes a pre-timers schema-35 backup with an empty timers table', async () => {
    const backup = makeBackup();
    const { timers: _timers, ...tablesWithoutTimers } = backup.tables;
    const legacy = { ...backup, schemaVersion: 35, tables: beforeAutomations(tablesWithoutTimers) };

    const normalized = validateProjectBackup(legacy);
    await expect(validateProjectBackupAsync(legacy)).resolves.toEqual(normalized);
    expect(normalized.schemaVersion).toBe(PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION);
    expect(normalized.tables.timers).toEqual([]);
  });

  it('normalizes a pre-icon schema-36 backup with null playlist icons', async () => {
    const backup = makeBackup([makePlaylistRow(0)]);
    const legacyPlaylists = backup.tables.playlists.map(({ icon: _icon, ...playlist }) => playlist);
    const legacy = { ...backup, schemaVersion: 36, tables: beforeAutomations({ ...backup.tables, playlists: legacyPlaylists }) };

    const normalized = validateProjectBackup(legacy);
    await expect(validateProjectBackupAsync(legacy)).resolves.toEqual(normalized);
    expect(normalized.schemaVersion).toBe(PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION);
    expect(normalized.tables.playlists[0]?.icon).toBeNull();
  });

  describe('schema 37 automations', () => {
    const T = '2026-08-22T00:00:00.000Z';
    const cueRow = (id: string) => ({ id, kind: 'overlay.clearAll', payload_json: '{}', failure_policy: 'continue', created_at: T, updated_at: T });
    const actionRow = { id: 'action-1', name: 'Open', description: '', scope_level: 'global', on_scope_exit: 'cancel', loop_enabled: 0, loop_count: null, order_index: 0, created_at: T, updated_at: T };
    const stepRow = (id: string, order: number, cueId: string | null, before: number, after: number) => ({
      id, action_id: 'action-1', kind: 'overlay.clearAll', payload_json: '{}', failure_policy: 'continue', cue_id: cueId,
      order_index: order, delay_before_ms: before, delay_after_ms: after, created_at: T, updated_at: T,
    });
    const binding = (id: string, targetType: string, targetId: string) => ({
      id, trigger_type: 'app.startup', source_id: null, target_type: targetType, target_id: targetId, config_json: '{}', enabled: 1, created_at: T, updated_at: T,
    });

    function schema37(steps: unknown[]) {
      const backup = makeBackup();
      const { automations: _automations, ...rest } = backup.tables;
      return {
        ...backup,
        schemaVersion: 37,
        tables: {
          ...rest,
          cues: [cueRow('cue-1'), cueRow('cue-2')],
          actions: [actionRow],
          action_steps: steps,
          trigger_bindings: [binding('b-1', 'macro', 'action-1'), binding('b-2', 'cue', 'cue-1')],
        },
      };
    }

    it('converts actions and action_steps to automations with step trees, and macro bindings to automation bindings', async () => {
      const legacy = schema37([stepRow('s-2', 1, 'cue-2', 500, 0), stepRow('s-1', 0, 'cue-1', 0, 250)]);

      // Converted step ids are generated on every call, so two conversions of one document differ only there.
      const normalized = validateProjectBackup(legacy);
      const asynchronous = await validateProjectBackupAsync(legacy);
      expect(asynchronous.tables.automations.map((row) => row.id)).toEqual(['action-1']);

      expect(normalized.schemaVersion).toBe(PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION);
      expect(normalized.tables).not.toHaveProperty('actions');
      expect(normalized.tables).not.toHaveProperty('action_steps');
      expect(normalized.tables.automations).toHaveLength(1);
      const row = normalized.tables.automations[0]!;
      expect(row).toMatchObject({ id: 'action-1', name: 'Open', scope_level: 'global', loop_enabled: 0, loop_count: null, order_index: 0 });
      const steps = JSON.parse(row.steps_json) as Array<Record<string, unknown>>;
      expect(steps.map(({ id: _id, ...step }) => step)).toEqual([
        { kind: 'cue', cueId: 'cue-1' },
        { kind: 'wait', durationMs: 250 },
        { kind: 'wait', durationMs: 500 },
        { kind: 'cue', cueId: 'cue-2' },
      ]);
      expect(new Set(steps.map((step) => step.id)).size).toBe(steps.length);
      expect(normalized.tables.trigger_bindings.map((row) => row.target_type)).toEqual(['automation', 'cue']);
    });

    it('rejects a step whose action or cue does not exist', () => {
      expect(() => validateProjectBackup(schema37([{ ...stepRow('s-1', 0, 'cue-1', 0, 0), action_id: 'action-9' }]))).toThrow(/action-9/);
      expect(() => validateProjectBackup(schema37([stepRow('s-1', 0, 'cue-9', 0, 0)]))).toThrow(/cue-9/);
    });

    it('rejects an automation target type at schema 37 and a macro target type at schema 38', () => {
      const legacy = schema37([]);
      legacy.tables.trigger_bindings = [binding('b-1', 'automation', 'action-1')];
      expect(() => validateProjectBackup(legacy)).toThrow(/target_type/);

      const current = makeBackup();
      current.tables.trigger_bindings = [binding('b-1', 'macro', 'x')] as never;
      expect(() => validateProjectBackup(current)).toThrow(/target_type/);
    });
  });

  it('adds null playlist icons when normalizing older schemas (35 and 33)', () => {
    const backup = makeBackup([makePlaylistRow(0)]);
    const legacyPlaylists = backup.tables.playlists.map(({ icon: _icon, ...playlist }) => playlist);
    const { timers: _timers, ...tablesWithoutTimers } = backup.tables;
    const schema35 = { ...backup, schemaVersion: 35, tables: beforeAutomations({ ...tablesWithoutTimers, playlists: legacyPlaylists }) };
    expect(validateProjectBackup(schema35).tables.playlists[0]?.icon).toBeNull();

    const { slide_tags: _tags, ...tablesWithoutTags } = tablesWithoutTimers;
    const schema33 = { ...backup, schemaVersion: 33, tables: beforeAutomations({ ...tablesWithoutTags, playlists: legacyPlaylists }) };
    expect(validateProjectBackup(schema33).tables.playlists[0]?.icon).toBeNull();
  });

  it('keeps a playlist icon on a current-schema backup and rejects a pre-icon row at the current schema', () => {
    const withIcon = makeBackup([{ ...makePlaylistRow(0), icon: 'calendar-blank' }]);
    expect(validateProjectBackup(withIcon).tables.playlists[0]?.icon).toBe('calendar-blank');

    const { icon: _icon, ...withoutIcon } = makePlaylistRow(0);
    const missingColumn = makeBackup([withoutIcon as unknown as ProjectBackupTables['playlists'][number]]);
    expect(() => validateProjectBackup(missingColumn)).toThrow('must have exactly the columns');
  });

  it('rejects a malformed row with the synchronous validator message', async () => {
    const backup = makeBackup([
      { ...makePlaylistRow(0), order_index: 'zero' } as unknown as ProjectBackupTables['playlists'][number],
    ]);
    const expectedMessage =
      'Invalid project backup: tables.playlists[0].order_index must be a finite number, got "zero".';

    expect(() => validateProjectBackup(backup)).toThrow(expectedMessage);
    await expect(validateProjectBackupAsync(backup)).rejects.toThrow(expectedMessage);
  });

  it('preserves synchronous first-error ordering when multiple tables are malformed', async () => {
    const backup = makeBackup();
    const malformed = {
      ...backup,
      tables: {
        ...backup.tables,
        presentations: [null],
        lyrics: 'not-an-array',
      },
    };
    const expectedMessage = 'Invalid project backup: tables.presentations[0] must be a row object.';

    expect(() => validateProjectBackup(malformed)).toThrow(expectedMessage);
    await expect(validateProjectBackupAsync(malformed)).rejects.toThrow(expectedMessage);
  });

  it('does not report completion before slide owner validation succeeds', async () => {
    const backup = makeBackup();
    backup.tables.slides.push({
      id: 'slide-1',
      presentation_id: null,
      lyric_id: null,
      presentation_theme_id: null,
      lyric_theme_id: null,
      overlay_theme_id: null,
      overlay_id: null,
      stage_id: null,
      tag_id: null,
      kind: 'presentation',
      width: 1920,
      height: 1080,
      notes: '',
      background_json: null,
      background_source: null,
      order_index: 0,
      created_at: '2026-08-22T00:00:00.000Z',
      updated_at: '2026-08-22T00:00:00.000Z',
    });
    const progress: Array<{ validatedRows: number; totalRows: number }> = [];

    await expect(validateProjectBackupAsync(backup, {
      onProgress: (update) => progress.push(update),
    })).rejects.toThrow('Invalid project backup: tables.slides[0] must have exactly one owner id');
    expect(progress).toEqual([]);
  });

  it('yields and reports progress between bounded batches', async () => {
    const backup = makeBackup(Array.from({ length: 7 }, (_, index) => makePlaylistRow(index)));
    const progress: Array<{ validatedRows: number; totalRows: number }> = [];
    let yieldCount = 0;

    await validateProjectBackupAsync(backup, {
      batchSize: 2,
      onProgress: (update) => progress.push(update),
      yieldToEventLoop: async () => {
        yieldCount += 1;
      },
    });

    expect(yieldCount).toBe(3);
    expect(progress).toEqual([
      { validatedRows: 2, totalRows: 7 },
      { validatedRows: 4, totalRows: 7 },
      { validatedRows: 6, totalRows: 7 },
      { validatedRows: 7, totalRows: 7 },
    ]);
  });

  it('does not let a progress observer change validation semantics', async () => {
    const backup = makeBackup(Array.from({ length: 3 }, (_, index) => makePlaylistRow(index)));
    const observer = vi.fn(() => { throw new Error('observer failed'); });

    await expect(validateProjectBackupAsync(backup, {
      batchSize: 1,
      onProgress: observer,
      yieldToEventLoop: async () => undefined,
    })).resolves.toBe(backup);
    expect(observer).toHaveBeenCalled();
  });
});


it('rejects structurally invalid schedule JSON before restoring a backup', async () => {
  const backup = makeBackup();
  backup.tables.playback_schedules.push({
    id: 'timing:presentation:p', item_ref_json: JSON.stringify({ type: 'presentation', id: 'p' }),
    enabled: 1, kind: 'slide-timing', steps_json: JSON.stringify([{ slideId: 's', durationMs: -1 }]),
    audio_asset_id: null, markers_json: null, created_at: 'now', updated_at: 'now',
  });
  expect(() => validateProjectBackup(backup)).toThrow(/durationMs/);
  await expect(validateProjectBackupAsync(backup)).rejects.toThrow(/durationMs/);
});
