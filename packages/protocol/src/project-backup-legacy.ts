// Detection and validation of legacy (v1) project backups.

import type { ProjectBackupV1, ProjectBackupV1ScopeLevel, ProjectBackupV1SlideKind, ProjectBackupV1Tables, ProjectBackupV1ThemeKind } from './project-backup';
import { CUE_FAILURE_POLICIES, CUE_KINDS, ON_SCOPE_EXITS, PROJECT_BACKUP_FORMAT, PROJECT_BACKUP_LEGACY_SCHEMA_VERSION, PROJECT_BACKUP_LEGACY_VERSION, ProjectBackupValidationError, SLIDE_BACKGROUND_SOURCES, SLIDE_ELEMENT_LAYERS, SLIDE_ELEMENT_TYPES, LEGACY_TRIGGER_TARGET_TYPES, TRIGGER_TYPES } from './project-backup-specs';
import type { ProjectBackupColumnSpec } from './project-backup-specs';
import { describeProjectBackupValue } from './project-backup-validation';


// ---------------------------------------------------------------------------
// Legacy (v1) project backup import (#219 item-model refactor, wave K).
// `validateProjectBackup` above validates current v3 and legacy v2 documents,
// and keeps rejecting version 1 directly. This section is a separate,
// deliberate opt-in: a caller that
// wants to import an old file, rather than reject it, first calls
// `isLegacyProjectBackup` to decide whether a document is even worth trying
// as legacy, then `validateLegacyProjectBackup` to fully structurally
// validate it against the frozen v22 schema (mirroring the pre-#219
// `validateProjectBackup` this module used to have, verbatim). A document
// that fails structural validation is rejected explicitly — it is never
// silently accepted or partially imported — with a message that always
// names it as coming from an older app version, whether the failure is a
// wrong schema version, a missing table, or a malformed row. The actual
// v1→v3 transform (materializing to schema 22, replaying migrations 23–33,
// reading the result back out) is @lumacast/persistence-sqlite's job — it
// owns the database this module may not import.
// ---------------------------------------------------------------------------

function legacyBackupError(message: string): never {
  throw new ProjectBackupValidationError(
    `This project backup is from an older app version (format version ${PROJECT_BACKUP_LEGACY_VERSION}): ${message}`,
  );
}

/**
 * Cheap, non-throwing classification: does this document even claim to be a
 * v1 project backup? Used by a caller to decide whether to attempt the
 * legacy import path (`validateLegacyProjectBackup`) instead of the normal
 * `validateProjectBackup`. Does not check `schemaVersion` or the table
 * shape — a document that passes this but fails `validateLegacyProjectBackup`
 * is legacy-labeled garbage, still rejected explicitly.
 */
export function isLegacyProjectBackup(input: unknown): input is { format: 'cast-project-backup'; version: 1 } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const candidate = input as Record<string, unknown>;
  return candidate.format === PROJECT_BACKUP_FORMAT && candidate.version === PROJECT_BACKUP_LEGACY_VERSION;
}

const LEGACY_SLIDE_KINDS: readonly ProjectBackupV1SlideKind[] = ['presentation', 'lyric', 'talk', 'theme', 'overlay', 'stage'];
const LEGACY_THEME_KINDS: readonly ProjectBackupV1ThemeKind[] = ['slides', 'lyrics', 'overlays'];
const LEGACY_SCOPE_LEVELS: readonly ProjectBackupV1ScopeLevel[] = ['global', 'deckItem', 'slide'];

const LEGACY_ITEM_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'title', type: 'string' },
  { name: 'theme_id', type: 'string', nullable: true },
  { name: 'collection_id', type: 'string' },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];

const LEGACY_MEDIA_ASSET_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'name', type: 'string' },
  { name: 'src', type: 'string' },
  { name: 'collection_id', type: 'string' },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];

const LEGACY_COLLECTION_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'name', type: 'string' },
  { name: 'order_index', type: 'number' },
  { name: 'is_default', type: 'flag' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];

const LEGACY_PROJECT_BACKUP_COLUMN_SPECS: Record<keyof ProjectBackupV1Tables, readonly ProjectBackupColumnSpec[]> = {
  libraries: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  presentations: LEGACY_ITEM_ROW_SPEC,
  lyrics: LEGACY_ITEM_ROW_SPEC,
  talks: LEGACY_ITEM_ROW_SPEC,
  slides: [
    { name: 'id', type: 'string' },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'talk_id', type: 'string', nullable: true },
    { name: 'theme_id', type: 'string', nullable: true },
    { name: 'overlay_id', type: 'string', nullable: true },
    { name: 'stage_id', type: 'string', nullable: true },
    { name: 'kind', type: 'enum', enum: LEGACY_SLIDE_KINDS },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'notes', type: 'string' },
    { name: 'background_json', type: 'json-string', nullable: true },
    { name: 'background_source', type: 'enum', enum: SLIDE_BACKGROUND_SOURCES, nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  slide_elements: [
    { name: 'id', type: 'string' },
    { name: 'slide_id', type: 'string' },
    { name: 'type', type: 'enum', enum: SLIDE_ELEMENT_TYPES },
    { name: 'x', type: 'number' },
    { name: 'y', type: 'number' },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'rotation', type: 'number' },
    { name: 'opacity', type: 'number' },
    { name: 'z_index', type: 'number' },
    { name: 'layer', type: 'enum', enum: SLIDE_ELEMENT_LAYERS },
    { name: 'payload_json', type: 'json-string' },
    { name: 'source_theme_element_id', type: 'string', nullable: true },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  talk_script_blocks: [
    { name: 'id', type: 'string' },
    { name: 'slide_id', type: 'string' },
    { name: 'text', type: 'string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playlists: [
    { name: 'id', type: 'string' },
    { name: 'library_id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playlist_groups: [
    { name: 'id', type: 'string' },
    { name: 'playlist_id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'color_key', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playlist_entries: [
    { name: 'id', type: 'string' },
    { name: 'group_id', type: 'string' },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'talk_id', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  image_assets: LEGACY_MEDIA_ASSET_ROW_SPEC,
  video_assets: LEGACY_MEDIA_ASSET_ROW_SPEC,
  audio_assets: LEGACY_MEDIA_ASSET_ROW_SPEC,
  overlays: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'enabled', type: 'flag' },
    { name: 'animation_json', type: 'json-string' },
    { name: 'collection_id', type: 'string' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  themes: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'kind', type: 'enum', enum: LEGACY_THEME_KINDS },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'order_index', type: 'number' },
    { name: 'collection_id', type: 'string' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  stages: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'order_index', type: 'number' },
    { name: 'collection_id', type: 'string' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  cues: [
    { name: 'id', type: 'string' },
    { name: 'kind', type: 'enum', enum: CUE_KINDS },
    { name: 'payload_json', type: 'json-string' },
    { name: 'failure_policy', type: 'enum', enum: CUE_FAILURE_POLICIES },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  actions: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'description', type: 'string' },
    { name: 'collection_id', type: 'string' },
    { name: 'scope_level', type: 'enum', enum: LEGACY_SCOPE_LEVELS },
    { name: 'on_scope_exit', type: 'enum', enum: ON_SCOPE_EXITS },
    { name: 'loop_enabled', type: 'flag' },
    { name: 'loop_count', type: 'number', nullable: true },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  action_steps: [
    { name: 'id', type: 'string' },
    { name: 'action_id', type: 'string' },
    { name: 'kind', type: 'enum', enum: CUE_KINDS },
    { name: 'payload_json', type: 'json-string' },
    { name: 'failure_policy', type: 'enum', enum: CUE_FAILURE_POLICIES },
    { name: 'cue_id', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'delay_before_ms', type: 'number' },
    { name: 'delay_after_ms', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  trigger_bindings: [
    { name: 'id', type: 'string' },
    { name: 'trigger_type', type: 'enum', enum: TRIGGER_TYPES },
    { name: 'source_id', type: 'string', nullable: true },
    { name: 'target_type', type: 'enum', enum: LEGACY_TRIGGER_TARGET_TYPES },
    { name: 'target_id', type: 'string' },
    { name: 'config_json', type: 'json-string' },
    { name: 'enabled', type: 'flag' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  deck_collections: LEGACY_COLLECTION_ROW_SPEC,
  image_collections: LEGACY_COLLECTION_ROW_SPEC,
  video_collections: LEGACY_COLLECTION_ROW_SPEC,
  audio_collections: LEGACY_COLLECTION_ROW_SPEC,
  theme_collections: LEGACY_COLLECTION_ROW_SPEC,
  overlay_collections: LEGACY_COLLECTION_ROW_SPEC,
  stage_collections: LEGACY_COLLECTION_ROW_SPEC,
  macro_collections: LEGACY_COLLECTION_ROW_SPEC,
};

const LEGACY_PROJECT_BACKUP_TABLE_KEYS = Object.keys(LEGACY_PROJECT_BACKUP_COLUMN_SPECS) as (keyof ProjectBackupV1Tables)[];

function assertLegacyProjectBackupRow(
  row: unknown,
  tableName: keyof ProjectBackupV1Tables,
  rowIndex: number,
): void {
  const path = `tables.${tableName}[${rowIndex}]`;
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    legacyBackupError(`${path} must be a row object.`);
  }
  const record = row as Record<string, unknown>;
  const specs = LEGACY_PROJECT_BACKUP_COLUMN_SPECS[tableName];
  const actualKeys = Object.keys(record).sort();
  const expectedKeys = specs.map((spec) => spec.name).sort();
  if (actualKeys.length !== expectedKeys.length || expectedKeys.some((key, index) => key !== actualKeys[index])) {
    legacyBackupError(`${path} must have exactly the columns [${expectedKeys.join(', ')}], got [${actualKeys.join(', ')}].`);
  }
  for (const spec of specs) {
    const value = record[spec.name];
    const columnPath = `${path}.${spec.name}`;
    if (value === null) {
      if (!spec.nullable) legacyBackupError(`${columnPath} must not be null.`);
      continue;
    }
    switch (spec.type) {
      case 'string':
        if (typeof value !== 'string') legacyBackupError(`${columnPath} must be a string, got ${describeProjectBackupValue(value)}.`);
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) legacyBackupError(`${columnPath} must be a finite number, got ${describeProjectBackupValue(value)}.`);
        break;
      case 'json-string':
        if (typeof value !== 'string') {
          legacyBackupError(`${columnPath} must be a JSON string, got ${describeProjectBackupValue(value)}.`);
        }
        try {
          JSON.parse(value as string);
        } catch (error) {
          legacyBackupError(`${columnPath} is not valid JSON (${(error as Error).message}).`);
        }
        break;
      case 'enum':
        if (typeof value !== 'string' || !spec.enum?.includes(value)) {
          legacyBackupError(`${columnPath} must be one of [${spec.enum?.join(', ')}], got ${describeProjectBackupValue(value)}.`);
        }
        break;
      case 'flag':
        if (value !== 0 && value !== 1) legacyBackupError(`${columnPath} must be 0 or 1, got ${describeProjectBackupValue(value)}.`);
        break;
    }
  }
}

/**
 * Full structural validation of a v1/schema-22 project backup — the single
 * named entry point a caller uses to classify a v1 document as "legacy but
 * structurally plausible" (returns normally) versus garbage (throws). Mirrors
 * the pre-#219 `validateProjectBackup` verbatim: exact envelope keys, exact
 * v22 table set (28 tables — libraries, the eight per-bin collection tables,
 * the single kind-tagged `themes` table, `playlist_groups`, and
 * `playlist_entries.group_id`), per-column type/nullability/enum contracts,
 * and the six-owner slide exclusivity rule. Cross-table referential
 * integrity is, as with the current validator, a restore-side concern. Every
 * rejection names this as an older-app-version document. Pure: never
 * mutates anything.
 */
export function validateLegacyProjectBackup(input: unknown): ProjectBackupV1 {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    legacyBackupError('must be an object.');
  }
  const candidate = input as Record<string, unknown>;

  if (candidate.format !== PROJECT_BACKUP_FORMAT) {
    legacyBackupError(`unsupported backup format ${describeProjectBackupValue(candidate.format)}.`);
  }
  if (candidate.version !== PROJECT_BACKUP_LEGACY_VERSION) {
    legacyBackupError(`expected format version ${PROJECT_BACKUP_LEGACY_VERSION}, got ${describeProjectBackupValue(candidate.version)}.`);
  }
  if (candidate.schemaVersion !== PROJECT_BACKUP_LEGACY_SCHEMA_VERSION) {
    legacyBackupError(
      `unsupported legacy schema version ${describeProjectBackupValue(candidate.schemaVersion)}; the only supported legacy schema version is ${PROJECT_BACKUP_LEGACY_SCHEMA_VERSION}.`,
    );
  }

  const actualEnvelopeKeys = Object.keys(candidate).sort();
  const expectedEnvelopeKeys = ['format', 'version', 'schemaVersion', 'tables'].sort();
  if (
    actualEnvelopeKeys.length !== expectedEnvelopeKeys.length ||
    expectedEnvelopeKeys.some((key, index) => key !== actualEnvelopeKeys[index])
  ) {
    legacyBackupError(`envelope must have exactly the keys [${expectedEnvelopeKeys.join(', ')}], got [${actualEnvelopeKeys.join(', ')}].`);
  }

  const tables = candidate.tables;
  if (typeof tables !== 'object' || tables === null || Array.isArray(tables)) {
    legacyBackupError('tables must be an object.');
  }
  const tablesRecord = tables as Record<string, unknown>;
  const actualTableKeys = Object.keys(tablesRecord).sort();
  const expectedTableKeys = LEGACY_PROJECT_BACKUP_TABLE_KEYS.slice().sort();
  if (
    actualTableKeys.length !== expectedTableKeys.length ||
    expectedTableKeys.some((key, index) => key !== actualTableKeys[index])
  ) {
    legacyBackupError(`tables must have exactly [${expectedTableKeys.join(', ')}], got [${actualTableKeys.join(', ')}].`);
  }

  for (const tableName of LEGACY_PROJECT_BACKUP_TABLE_KEYS) {
    const rows = tablesRecord[tableName];
    if (!Array.isArray(rows)) {
      legacyBackupError(`tables.${tableName} must be an array.`);
    }
    (rows as unknown[]).forEach((row, rowIndex) => assertLegacyProjectBackupRow(row, tableName, rowIndex));
  }

  const slides = tablesRecord.slides as ProjectBackupV1Tables['slides'];
  slides.forEach((row, rowIndex) => {
    const ownerCount =
      (row.presentation_id !== null ? 1 : 0) +
      (row.lyric_id !== null ? 1 : 0) +
      (row.talk_id !== null ? 1 : 0) +
      (row.theme_id !== null ? 1 : 0) +
      (row.overlay_id !== null ? 1 : 0) +
      (row.stage_id !== null ? 1 : 0);
    if (ownerCount !== 1) {
      legacyBackupError(`tables.slides[${rowIndex}] must have exactly one owner id (presentation/lyric/talk/theme/overlay/stage), got ${ownerCount}.`);
    }
  });

  return input as ProjectBackupV1;
}