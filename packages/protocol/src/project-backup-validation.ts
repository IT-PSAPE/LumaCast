// Validation of current-format project backups (sync and async), run before any restore touches the database.

import { stampExplicitOverrides } from '@lumacast/composition';
import type { SlideElement } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { stepsFromLegacyCues } from '@lumacast/automation';
import type { LegacyCueRow } from '@lumacast/automation';
import { decodeAutomationStepsJson, decodePlaybackSchedule, decodeThemeOverrideKeys, promoteValidated } from './codecs';
import type { ProjectBackup, ProjectBackupTables } from './project-backup';
import { LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS, LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS, PROJECT_BACKUP_COLUMN_SPECS, PROJECT_BACKUP_COLUMN_SPECS_BEFORE_TIMERS, PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION, PROJECT_BACKUP_FORMAT, PROJECT_BACKUP_LEGACY_VERSION, PROJECT_BACKUP_PREVIOUS_SCHEMA_VERSION, PROJECT_BACKUP_PREVIOUS_VERSION, PROJECT_BACKUP_PRE_AUTOMATIONS_SCHEMA_VERSION, PROJECT_BACKUP_PRE_PLAYLIST_ICON_SCHEMA_VERSION, PROJECT_BACKUP_PRE_RUNTIME_BLANK_SCHEMA_VERSION, PROJECT_BACKUP_PRE_SLIDE_TAG_SCHEMA_VERSION, PROJECT_BACKUP_PRE_TIMERS_SCHEMA_VERSION, PROJECT_BACKUP_SCHEMA_33_COLUMN_SPECS, PROJECT_BACKUP_SCHEMA_33_TABLE_KEYS, PROJECT_BACKUP_SCHEMA_34_COLUMN_SPECS, PROJECT_BACKUP_SCHEMA_35_TABLE_KEYS, PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS, PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS, PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS, PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION, PROJECT_BACKUP_TABLE_KEYS, PROJECT_BACKUP_TABLE_KEYS_V30, PROJECT_BACKUP_VERSION, ProjectBackupValidationError } from './project-backup-specs';
import type { ProjectBackupColumnSpec } from './project-backup-specs';


export function describeProjectBackupValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

function assertProjectBackupRow(
  row: unknown,
  tableName: string,
  rowIndex: number,
  columnSpecs: Record<string, readonly ProjectBackupColumnSpec[]> = PROJECT_BACKUP_COLUMN_SPECS,
): void {
  const path = `tables.${tableName}[${rowIndex}]`;
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new ProjectBackupValidationError(`Invalid project backup: ${path} must be a row object.`);
  }
  const record = row as Record<string, unknown>;
  const specs = columnSpecs[tableName];
  const actualKeys = Object.keys(record).sort();
  const expectedKeys = specs.map((spec) => spec.name).sort();
  if (actualKeys.length !== expectedKeys.length || expectedKeys.some((key, index) => key !== actualKeys[index])) {
    throw new ProjectBackupValidationError(
      `Invalid project backup: ${path} must have exactly the columns [${expectedKeys.join(', ')}], got [${actualKeys.join(', ')}].`,
    );
  }
  for (const spec of specs) {
    const value = record[spec.name];
    const columnPath = `${path}.${spec.name}`;
    const isNull = value === null;
    if (isNull) {
      if (!spec.nullable) {
        throw new ProjectBackupValidationError(`Invalid project backup: ${columnPath} must not be null.`);
      }
      continue;
    }
    switch (spec.type) {
      case 'string':
        if (typeof value !== 'string') {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} must be a string, got ${describeProjectBackupValue(value)}.`,
          );
        }
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} must be a finite number, got ${describeProjectBackupValue(value)}.`,
          );
        }
        break;
      case 'json-string':
        if (typeof value !== 'string') {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} must be a JSON string, got ${describeProjectBackupValue(value)}.`,
          );
        }
        try {
          JSON.parse(value);
        } catch (error) {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} is not valid JSON (${(error as Error).message}).`,
          );
        }
        break;
      case 'enum': {
        if (typeof value !== 'string' || !spec.enum?.includes(value)) {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} must be one of [${spec.enum?.join(', ')}], got ${describeProjectBackupValue(value)}.`,
          );
        }
        break;
      }
      case 'flag':
        if (value !== 0 && value !== 1) {
          throw new ProjectBackupValidationError(
            `Invalid project backup: ${columnPath} must be 0 or 1, got ${describeProjectBackupValue(value)}.`,
          );
        }
        break;
    }
  }
  const isCurrentRowShape = columnSpecs === PROJECT_BACKUP_COLUMN_SPECS || columnSpecs === PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS || columnSpecs === PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS;
  if (columnSpecs === PROJECT_BACKUP_COLUMN_SPECS && tableName === 'automations') {
    try {
      decodeAutomationStepsJson(record.steps_json as string, { boundary: 'project-backup', operation: 'validateProjectBackup', path: `${path}.steps_json` });
    } catch (cause) {
      throw new ProjectBackupValidationError(`Invalid project backup: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (isCurrentRowShape && tableName === 'slide_elements' && record.theme_override_keys_json !== null) {
    try {
      decodeThemeOverrideKeys(JSON.parse(record.theme_override_keys_json as string), { boundary: 'project-backup', operation: 'validateProjectBackup', path });
    } catch (cause) {
      throw new ProjectBackupValidationError(`Invalid project backup: ${path}.theme_override_keys_json: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (isCurrentRowShape && tableName === 'playback_schedules') {
    try {
      const itemRef = record.item_ref_json === null ? null : JSON.parse(record.item_ref_json as string);
      const common = { id: record.id, itemRef, enabled: record.enabled === 1, kind: record.kind };
      const schedule = record.kind === 'slide-timing'
        ? { ...common, steps: record.steps_json === null ? null : JSON.parse(record.steps_json as string) }
        : { ...common, audioAssetId: record.audio_asset_id, markers: record.markers_json === null ? null : JSON.parse(record.markers_json as string) };
      if (record.kind === 'slide-timing' ? record.audio_asset_id !== null || record.markers_json !== null : record.steps_json !== null) {
        throw new Error('columns do not match schedule kind');
      }
      decodePlaybackSchedule(schedule, { boundary: 'project-backup', operation: 'validateProjectBackup', path });
    } catch (cause) {
      throw new ProjectBackupValidationError(`Invalid project backup: ${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
}

/**
 * The single named validation entry point for the project-backup contract.
 * Rejects documents with an unsupported (including future) format/version, a
 * `schemaVersion` other than 38 (current), 37 (pre-automations), 36 (pre-playlist-icon), 35 (pre-timers), 34 (pre-blank-
 * slide-mode), 33 (the pre-tag v3 shape), or 32, 31, or 30 (previous versions
 * — normalized to 38 by the envelope check below, never rejected: schema 37
 * and older have their `actions`/`action_steps` rows converted to `automations`
 * with step trees (and `macro` trigger targets renamed); schema 36
 * and older gain `playlists.icon: null`; schema 35
 * gains an empty `timers` table; schema 33 gains an empty `slide_tags` table
 * and null `slides.tag_id` values; schema 30 gains an
 * empty `playback_schedules` list, and 30/31 slide element rows gain
 * `theme_override_keys_json: null`), an envelope that is not exactly the
 * four keys `format`/`version`/`schemaVersion`/`tables`, missing or extra
 * tables, or rows that violate the per-column contract — including JSON
 * columns that do not parse and the slide owner-exclusivity rule the schema
 * CHECK enforces. Cross-table referential integrity is a restore-side
 * concern (#146), not part of this validation. Pure: never mutates its
 * input (a schema-30/31/32 document normalizes to a new object).
 *
 * Version 1 is handled through the separate schema-22 migration path below.
 */
interface ValidProjectBackupEnvelope {
  backup: ProjectBackup;
  tables: Record<string, unknown>;
  backfillLegacyOverrides: boolean;
}

function validateProjectBackupEnvelopeBeforeAutomations(input: unknown): ValidProjectBackupEnvelope {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ProjectBackupValidationError('Invalid project backup: must be an object.');
  }
  const candidate = input as Record<string, unknown>;

  if (candidate.format !== PROJECT_BACKUP_FORMAT) {
    throw new ProjectBackupValidationError(
      `Unsupported backup format: ${describeProjectBackupValue(candidate.format)}.`,
    );
  }

  if (candidate.version === PROJECT_BACKUP_LEGACY_VERSION) {
    throw new ProjectBackupValidationError(
      'This backup is from an older app version and must be restored through the legacy import path.',
    );
  }

  const isCurrentFormat = candidate.version === PROJECT_BACKUP_VERSION;
  const isLegacyV2Format = candidate.version === PROJECT_BACKUP_PREVIOUS_VERSION;
  if (!isCurrentFormat && !isLegacyV2Format) {
    if (typeof candidate.version === 'number' && candidate.version > PROJECT_BACKUP_VERSION) {
      throw new ProjectBackupValidationError(
        `Future backup format version ${candidate.version} is not supported; this build supports version ${PROJECT_BACKUP_VERSION}.`,
      );
    }
    throw new ProjectBackupValidationError(
      `Unsupported backup format version: ${describeProjectBackupValue(candidate.version)}.`,
    );
  }

  const schemaVersion = candidate.schemaVersion;
  const isCurrentSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION;
  const isPreAutomationsSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_PRE_AUTOMATIONS_SCHEMA_VERSION;
  const isPreIconSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_PRE_PLAYLIST_ICON_SCHEMA_VERSION;
  const isPreTimersSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_PRE_TIMERS_SCHEMA_VERSION;
  const isPreRuntimeBlankSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_PRE_RUNTIME_BLANK_SCHEMA_VERSION;
  const isPreSlideTagSchema = isCurrentFormat && schemaVersion === PROJECT_BACKUP_PRE_SLIDE_TAG_SCHEMA_VERSION;
  const isLegacyV2Schema = typeof schemaVersion === 'number'
    && isLegacyV2Format
    && Number.isInteger(schemaVersion)
    && schemaVersion >= PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION
    && schemaVersion <= PROJECT_BACKUP_PREVIOUS_SCHEMA_VERSION;
  const isEarliestSchema = schemaVersion === PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION;
  if (!isCurrentSchema && !isPreAutomationsSchema && !isPreIconSchema && !isPreTimersSchema && !isPreRuntimeBlankSchema && !isPreSlideTagSchema && !isLegacyV2Schema) {
    throw new ProjectBackupValidationError(
      `Unsupported backup format/schema version combination: version ${describeProjectBackupValue(candidate.version)}, schema ${describeProjectBackupValue(schemaVersion)}.`,
    );
  }

  const actualEnvelopeKeys = Object.keys(candidate).sort();
  const expectedEnvelopeKeys = ['format', 'version', 'schemaVersion', 'tables'].sort();
  if (
    actualEnvelopeKeys.length !== expectedEnvelopeKeys.length ||
    expectedEnvelopeKeys.some((key, index) => key !== actualEnvelopeKeys[index])
  ) {
    throw new ProjectBackupValidationError(
      `Invalid project backup: envelope must have exactly the keys [${expectedEnvelopeKeys.join(', ')}], got [${actualEnvelopeKeys.join(', ')}].`,
    );
  }

  const tables = candidate.tables;
  if (typeof tables !== 'object' || tables === null || Array.isArray(tables)) {
    throw new ProjectBackupValidationError('Invalid project backup: tables must be an object.');
  }
  const tablesRecord = tables as Record<string, unknown>;
  // A schema-30 document predates `playback_schedules`: it must carry exactly
  // the 30 table set (no more, no less), and is normalized here to the
  // current shape with an empty schedule list before any row is validated.
  // Schema-30/31 documents predate `theme_override_keys_json`: their slide
  // element rows must carry exactly the 31 column set and are normalized
  // with `theme_override_keys_json: null` (a 30/31-era database holds no
  // override metadata, so nothing is silently lost).
  const expectedKeys = isCurrentSchema
    ? PROJECT_BACKUP_TABLE_KEYS
    : isPreAutomationsSchema || isPreIconSchema
      ? PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS
      : isPreTimersSchema || isPreRuntimeBlankSchema
      ? PROJECT_BACKUP_SCHEMA_35_TABLE_KEYS
      : isPreSlideTagSchema
        ? PROJECT_BACKUP_SCHEMA_33_TABLE_KEYS
        : isEarliestSchema
          ? PROJECT_BACKUP_TABLE_KEYS_V30
          : LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS;
  const actualTableKeys = Object.keys(tablesRecord).sort();
  const expectedTableKeys = expectedKeys.slice().sort();
  if (
    actualTableKeys.length !== expectedTableKeys.length ||
    expectedTableKeys.some((key, index) => key !== actualTableKeys[index])
  ) {
    throw new ProjectBackupValidationError(
      `Invalid project backup: tables must have exactly [${expectedTableKeys.join(', ')}], got [${actualTableKeys.join(', ')}].`,
    );
  }

  if (isCurrentSchema) {
    return { backup: input as ProjectBackup, tables: tablesRecord, backfillLegacyOverrides: false };
  }

  // Schema 37 is the current shape with `actions` and `action_steps` where 38
  // has `automations`; `validateProjectBackupEnvelope` converts it.
  if (isPreAutomationsSchema) {
    for (const tableName of expectedKeys) {
      const rows = tablesRecord[tableName];
      if (!Array.isArray(rows)) throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
      rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS));
    }
    const normalized: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
      tables: promoteValidated<ProjectBackupTables>(tablesRecord),
    };
    return { backup: normalized, tables: tablesRecord, backfillLegacyOverrides: false };
  }

  if (isPreIconSchema) {
    for (const tableName of expectedKeys) {
      const rows = tablesRecord[tableName];
      if (!Array.isArray(rows)) throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
      rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS));
    }
    const normalizedTables: Record<string, unknown> = { ...tablesRecord, playlists: withNullPlaylistIcons(tablesRecord.playlists) };
    const normalized: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
      tables: promoteValidated<ProjectBackupTables>(normalizedTables),
    };
    return { backup: normalized, tables: normalizedTables, backfillLegacyOverrides: false };
  }

  if (isPreTimersSchema) {
    for (const tableName of expectedKeys) {
      const rows = tablesRecord[tableName];
      if (!Array.isArray(rows)) throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
      rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, PROJECT_BACKUP_COLUMN_SPECS_BEFORE_TIMERS));
    }
    const normalizedTables: Record<string, unknown> = { ...tablesRecord, playlists: withNullPlaylistIcons(tablesRecord.playlists), timers: [] };
    const normalized: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
      tables: promoteValidated<ProjectBackupTables>(normalizedTables),
    };
    return { backup: normalized, tables: normalizedTables, backfillLegacyOverrides: false };
  }

  if (isPreRuntimeBlankSchema) {
    for (const tableName of expectedKeys) {
      const rows = tablesRecord[tableName];
      if (!Array.isArray(rows)) throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
      rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, PROJECT_BACKUP_SCHEMA_34_COLUMN_SPECS));
    }
    const normalizedTables: Record<string, unknown> = { ...tablesRecord, playlists: withNullPlaylistIcons(tablesRecord.playlists), timers: [] };
    normalizedTables.lyrics = (tablesRecord.lyrics as Array<Record<string, unknown>>)
      .map((row) => ({ ...row, blank_slide_mode: 'none' }));
    const normalized: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
      tables: promoteValidated<ProjectBackupTables>(normalizedTables),
    };
    return { backup: normalized, tables: normalizedTables, backfillLegacyOverrides: false };
  }

  if (isPreSlideTagSchema) {
    for (const tableName of expectedKeys) {
      const rows = tablesRecord[tableName];
      if (!Array.isArray(rows)) {
        throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
      }
      rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, PROJECT_BACKUP_SCHEMA_33_COLUMN_SPECS));
    }
    const normalizedTables: Record<string, unknown> = {};
    for (const tableName of PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS) normalizedTables[tableName] = tablesRecord[tableName] ?? [];
    normalizedTables.slides = (tablesRecord.slides as Array<Record<string, unknown>>)
      .map((row) => ({ ...row, tag_id: null }));
    normalizedTables.slide_tags = [];
    normalizedTables.playlists = withNullPlaylistIcons(tablesRecord.playlists);
    normalizedTables.lyrics = (tablesRecord.lyrics as Array<Record<string, unknown>>)
      .map((row) => ({ ...row, blank_slide_mode: 'none' }));
    const normalized: ProjectBackup = {
      format: PROJECT_BACKUP_FORMAT,
      version: PROJECT_BACKUP_VERSION,
      schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
      tables: promoteValidated<ProjectBackupTables>(normalizedTables),
    };
    return { backup: normalized, tables: normalizedTables, backfillLegacyOverrides: false };
  }

  const legacySpecs = schemaVersion === 32
    ? LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS
    : {
        ...LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS,
        slide_elements: LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS.slide_elements.filter((spec) => spec.name !== 'theme_override_keys_json'),
      };
  for (const tableName of expectedKeys) {
    const rows = tablesRecord[tableName];
    if (!Array.isArray(rows)) {
      throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
    }
    rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex, legacySpecs));
  }

  const legacySlides = tablesRecord.slides as Array<Record<string, unknown>>;
  legacySlides.forEach((row, rowIndex) => {
    const ownerCount = [
      'presentation_id', 'lyric_id', 'talk_id', 'presentation_theme_id',
      'lyric_theme_id', 'talk_theme_id', 'overlay_theme_id', 'overlay_id', 'stage_id',
    ].filter((column) => row[column] !== null).length;
    if (ownerCount !== 1) {
      throw new ProjectBackupValidationError(`Invalid project backup: tables.slides[${rowIndex}] must have exactly one owner id, got ${ownerCount}.`);
    }
  });

  const discardedSlideIds = new Set(legacySlides
    .filter((row) => row.talk_id !== null || row.talk_theme_id !== null)
    .map((row) => row.id as Id));
  const legacyElements = tablesRecord.slide_elements as Array<Record<string, unknown>>;
  const discardedElementIds = new Set(legacyElements
    .filter((row) => discardedSlideIds.has(row.slide_id as Id))
    .map((row) => row.id as Id));
  const schedules = (isEarliestSchema ? [] : tablesRecord.playback_schedules as Array<Record<string, unknown>>)
    .filter((row) => {
      const itemRef = row.item_ref_json === null ? null : JSON.parse(row.item_ref_json as string) as { type?: unknown };
      if (itemRef?.type === 'talk') return false;
      const referencesDiscardedSlide = (json: unknown): boolean => {
        if (json === null) return false;
        const entries = JSON.parse(json as string) as unknown;
        return Array.isArray(entries)
          && entries.some((entry) => typeof entry?.slideId === 'string' && discardedSlideIds.has(entry.slideId));
      };
      return !referencesDiscardedSlide(row.steps_json) && !referencesDiscardedSlide(row.markers_json);
    });

  const normalizedTables: Record<string, unknown> = {};
  for (const tableName of PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS) {
    normalizedTables[tableName] = tablesRecord[tableName] ?? [];
  }
  normalizedTables.slides = legacySlides
    .filter((row) => !discardedSlideIds.has(row.id as Id))
    .map(({ talk_id: _talkId, talk_theme_id: _talkThemeId, ...row }) => ({ ...row, tag_id: null }));
  normalizedTables.slide_tags = [];
  normalizedTables.slide_elements = legacyElements
    .filter((row) => !discardedSlideIds.has(row.slide_id as Id))
    .map((row) => {
      const sourceWasDiscarded = typeof row.source_theme_element_id === 'string' && discardedElementIds.has(row.source_theme_element_id);
      return {
        ...row,
        source_theme_element_id: sourceWasDiscarded ? null : row.source_theme_element_id,
        theme_override_keys_json: schemaVersion === 32 && !sourceWasDiscarded ? row.theme_override_keys_json : null,
      };
    });
  normalizedTables.playlist_entries = (tablesRecord.playlist_entries as Array<Record<string, unknown>>)
    .filter((row) => row.talk_id === null)
    .map(({ talk_id: _talkId, ...row }) => row);
  normalizedTables.trigger_bindings = (tablesRecord.trigger_bindings as Array<Record<string, unknown>>)
    .filter((row) => typeof row.source_id !== 'string' || !discardedSlideIds.has(row.source_id));
  normalizedTables.playback_schedules = schedules;
  normalizedTables.playlists = withNullPlaylistIcons(tablesRecord.playlists);
  normalizedTables.lyrics = (tablesRecord.lyrics as Array<Record<string, unknown>>)
    .map((row) => ({ ...row, blank_slide_mode: 'none' }));
  const normalized: ProjectBackup = {
    format: PROJECT_BACKUP_FORMAT,
    version: PROJECT_BACKUP_VERSION,
    schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
    tables: promoteValidated<ProjectBackup['tables']>(normalizedTables),
  };
  return { backup: normalized, tables: normalizedTables, backfillLegacyOverrides: schemaVersion < 32 };
}

/**
 * Documents before schema 38 describe an automation as an `actions` row plus
 * `action_steps` rows, each cue with a delay before and after, and call an
 * automation trigger target `macro`. Converts them with the same
 * `stepsFromLegacyCues` the schema 38 database migration uses.
 */
function convertLegacyAutomationTables(tables: Record<string, unknown>): Record<string, unknown> {
  const { actions, action_steps: actionSteps, ...rest } = tables;
  const actionRows = actions as Array<Record<string, unknown>>;
  const cueIds = new Set((tables.cues as Array<{ id: string }>).map((row) => row.id));
  const actionIds = new Set(actionRows.map((row) => row.id as string));
  const rowsByAction = new Map<string, LegacyCueRow[]>();
  const orderedSteps = (actionSteps as Array<Record<string, unknown>>).slice().sort((left, right) =>
    (left.order_index as number) - (right.order_index as number)
    || (left.created_at as string).localeCompare(right.created_at as string)
    || (left.id as string).localeCompare(right.id as string));
  for (const step of orderedSteps) {
    const actionId = step.action_id as string;
    if (!actionIds.has(actionId)) {
      throw new ProjectBackupValidationError(`Invalid project backup: action_steps.action_id on row ${step.id} references missing id ${actionId}.`);
    }
    // A null cue id names nothing; the database migration drops such a row too.
    if (step.cue_id === null) continue;
    if (!cueIds.has(step.cue_id as string)) {
      throw new ProjectBackupValidationError(`Invalid project backup: action_steps.cue_id on row ${step.id} references missing id ${step.cue_id}.`);
    }
    const list = rowsByAction.get(actionId) ?? [];
    list.push({ cueId: step.cue_id as string, delayBeforeMs: step.delay_before_ms as number, delayAfterMs: step.delay_after_ms as number });
    rowsByAction.set(actionId, list);
  }
  return {
    ...rest,
    automations: actionRows.map((row) => ({ ...row, steps_json: JSON.stringify(stepsFromLegacyCues(rowsByAction.get(row.id as string) ?? [])) })),
    trigger_bindings: (tables.trigger_bindings as Array<Record<string, unknown>>)
      .map((row) => (row.target_type === 'macro' ? { ...row, target_type: 'automation' } : row)),
  };
}

function validateProjectBackupEnvelope(input: unknown): ValidProjectBackupEnvelope {
  const envelope = validateProjectBackupEnvelopeBeforeAutomations(input);
  if (!Array.isArray(envelope.tables.actions)) return envelope;
  const tables = convertLegacyAutomationTables(envelope.tables);
  const backup: ProjectBackup = {
    format: PROJECT_BACKUP_FORMAT,
    version: PROJECT_BACKUP_VERSION,
    schemaVersion: PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION,
    tables: promoteValidated<ProjectBackupTables>(tables),
  };
  return { ...envelope, backup, tables };
}

/** Older documents predate `playlists.icon`: every playlist row imports with the default (null) icon. */
function withNullPlaylistIcons(rows: unknown): Array<Record<string, unknown>> {
  return (rows as Array<Record<string, unknown>>).map((row) => ({ ...row, icon: null }));
}

function assertProjectBackupSlideOwner(
  row: ProjectBackupTables['slides'][number],
  rowIndex: number,
): void {
  const ownerCount =
    (row.presentation_id !== null ? 1 : 0) +
    (row.lyric_id !== null ? 1 : 0) +
    (row.presentation_theme_id !== null ? 1 : 0) +
    (row.lyric_theme_id !== null ? 1 : 0) +
    (row.overlay_theme_id !== null ? 1 : 0) +
    (row.overlay_id !== null ? 1 : 0) +
    (row.stage_id !== null ? 1 : 0);
  if (ownerCount !== 1) {
    throw new ProjectBackupValidationError(
      `Invalid project backup: tables.slides[${rowIndex}] must have exactly one owner id (presentation/lyric/presentationTheme/lyricTheme/overlayTheme/overlay/stage), got ${ownerCount}.`,
    );
  }
}


/** Apply the same conservative override inference to older backups as a live database upgrade. */
function backfillLegacyBackupThemeOverrides(backup: ProjectBackup): ProjectBackup {
  const tables = backup.tables;
  const slidesById = new Map(tables.slides.map((slide) => [slide.id, slide]));
  const owners = {
    presentation: new Map(tables.presentations.map((item) => [item.id, item])),
    lyric: new Map(tables.lyrics.map((item) => [item.id, item])),
  };
  const elementsById = new Map(tables.slide_elements.map((row) => [row.id, row]));
  function asElement(row: ProjectBackupTables['slide_elements'][number]): SlideElement {
    return {
      id: row.id, slideId: row.slide_id, type: row.type,
      x: row.x, y: row.y, width: row.width, height: row.height,
      rotation: row.rotation, opacity: row.opacity, zIndex: row.z_index, layer: row.layer,
      payload: JSON.parse(row.payload_json), sourceThemeElementId: row.source_theme_element_id,
      themeOverrideKeys: null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  const rows = tables.slide_elements.map((row) => {
    if (!row.source_theme_element_id) return row;
    const slide = slidesById.get(row.slide_id);
    const sourceRow = elementsById.get(row.source_theme_element_id);
    const sourceSlide = sourceRow ? slidesById.get(sourceRow.slide_id) : null;
    if (!slide || !sourceRow || !sourceSlide) return row;
    const matches = slide.presentation_id
      ? owners.presentation.get(slide.presentation_id)?.theme_id === sourceSlide.presentation_theme_id && sourceSlide.presentation_theme_id !== null
      : slide.lyric_id
        ? owners.lyric.get(slide.lyric_id)?.theme_id === sourceSlide.lyric_theme_id && sourceSlide.lyric_theme_id !== null
        : false;
    if (!matches) return row;
    try {
      const element = asElement(row);
      const themeElement = asElement(sourceRow);
      const stamped = stampExplicitOverrides({ elements: [themeElement], updatedAt: sourceRow.updated_at }, [element])[0];
      return { ...row, theme_override_keys_json: stamped.themeOverrideKeys?.length ? JSON.stringify(stamped.themeOverrideKeys) : null,
        payload_json: JSON.stringify(stamped.payload) };
    } catch (cause) {
      throw new ProjectBackupValidationError(`Invalid project backup: element ${row.id}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  });
  return { ...backup, tables: { ...tables, slide_elements: rows } };
}

export function validateProjectBackup(input: unknown): ProjectBackup {
  const { backup, tables: tablesRecord, backfillLegacyOverrides } = validateProjectBackupEnvelope(input);

  for (const tableName of PROJECT_BACKUP_TABLE_KEYS) {
    const rows = tablesRecord[tableName];
    if (!Array.isArray(rows)) {
      throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
    }
    rows.forEach((row, rowIndex) => assertProjectBackupRow(row, tableName, rowIndex));
  }

  const slides = tablesRecord.slides as ProjectBackupTables['slides'];
  slides.forEach(assertProjectBackupSlideOwner);

  return backfillLegacyOverrides ? backfillLegacyBackupThemeOverrides(backup) : backup;
}

export interface ProjectBackupValidationProgress {
  validatedRows: number;
  totalRows: number;
}

export interface ValidateProjectBackupAsyncOptions {
  /** Maximum row-validation operations performed before yielding. */
  batchSize?: number;
  onProgress?: (progress: ProjectBackupValidationProgress) => void;
  /** Injectable for deterministic tests; defaults to a zero-delay timer. */
  yieldToEventLoop?: () => Promise<void>;
}

function defaultProjectBackupValidationYield(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function reportProjectBackupValidationProgress(
  observer: ValidateProjectBackupAsyncOptions['onProgress'],
  progress: ProjectBackupValidationProgress,
): void {
  try {
    observer?.(progress);
  } catch {
    // Progress is observational and cannot alter trust-boundary validation.
  }
}

/**
 * Asynchronous counterpart to `validateProjectBackup` for large restore
 * payloads. It preserves the synchronous validator's accepted values and
 * error messages while yielding between bounded row batches.
 */
export async function validateProjectBackupAsync(
  input: unknown,
  options: ValidateProjectBackupAsyncOptions = {},
): Promise<ProjectBackup> {
  const { backup, tables: tablesRecord, backfillLegacyOverrides } = validateProjectBackupEnvelope(input);
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? 250));
  const yieldToEventLoop = options.yieldToEventLoop ?? defaultProjectBackupValidationYield;

  let totalRows = 0;
  for (const tableName of PROJECT_BACKUP_TABLE_KEYS) {
    const rows = tablesRecord[tableName];
    if (Array.isArray(rows)) totalRows += rows.length;
  }

  let validatedRows = 0;
  let rowsSinceYield = 0;
  for (const tableName of PROJECT_BACKUP_TABLE_KEYS) {
    const rows = tablesRecord[tableName];
    if (!Array.isArray(rows)) {
      throw new ProjectBackupValidationError(`Invalid project backup: tables.${tableName} must be an array.`);
    }
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      assertProjectBackupRow(rows[rowIndex], tableName, rowIndex);
      validatedRows += 1;
      rowsSinceYield += 1;
      if (rowsSinceYield >= batchSize && validatedRows < totalRows) {
        reportProjectBackupValidationProgress(options.onProgress, { validatedRows, totalRows });
        await yieldToEventLoop();
        rowsSinceYield = 0;
      }
    }
  }
  const slides = tablesRecord.slides as ProjectBackupTables['slides'];
  for (let rowIndex = 0; rowIndex < slides.length; rowIndex += 1) {
    assertProjectBackupSlideOwner(slides[rowIndex], rowIndex);
    if ((rowIndex + 1) % batchSize === 0 && rowIndex + 1 < slides.length) {
      await yieldToEventLoop();
    }
  }

  if (totalRows > 0) {
    reportProjectBackupValidationProgress(options.onProgress, { validatedRows, totalRows });
  }

  return backfillLegacyOverrides ? backfillLegacyBackupThemeOverrides(backup) : backup;
}