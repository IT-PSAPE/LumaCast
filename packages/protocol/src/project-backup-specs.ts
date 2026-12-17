// Project backup format constants and the per-version column specs that drive row validation.

import { SLIDE_TAG_COLOR_KEYS } from '@lumacast/composition';
import type { SlideBackgroundSource, SlideElement, SlideElementType, SlideKind, TimerFormat, TimerKind } from '@lumacast/composition';
import type { CueFailurePolicy, CueKind, OnScopeExit, ScopeLevel, TriggerBindingTargetType, TriggerType } from '@lumacast/automation';
import type { ProjectBackupTables } from './project-backup';


// ---------------------------------------------------------------------------
// Project backup (#145): document constants and the named validation function.
// The wire contract itself lives in app/contracts/project-backup.ts
// (`ProjectBackup`, a serialization contract, not a persistence DTO — see
// #215); this module is the single interpretation point for it — callers must
// not re-derive the supported format/version/schemaVersion inline. See
// ADR-0006.
// ---------------------------------------------------------------------------

export const PROJECT_BACKUP_FORMAT = 'cast-project-backup' as const;
export const PROJECT_BACKUP_VERSION = 3 as const;
// Format v2 spans schemas 30–32 and is accepted only as legacy import input;
// it is normalized to the current v3/schema-35 shape by discarding Talk content.
export const PROJECT_BACKUP_PREVIOUS_VERSION = 2 as const;
// Format v1 is pinned to schema 22 and uses the separate database-migration
// import path below.
export const PROJECT_BACKUP_LEGACY_VERSION = 1 as const;
// The exact `PRAGMA user_version` this build's backup contract serializes.
// The database layer's authoritative LATEST_SCHEMA_VERSION (ADR-0005) must
// match; the focused lockstep test in project-backup.test.ts fails on drift.
// Core keeps its own copy because the migrations module is unreachable here
// (core may not import the database layer).
export const PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION = 38 as const;
export const PROJECT_BACKUP_PRE_AUTOMATIONS_SCHEMA_VERSION = 37 as const;
export const PROJECT_BACKUP_PRE_PLAYLIST_ICON_SCHEMA_VERSION = 36 as const;
export const PROJECT_BACKUP_PRE_TIMERS_SCHEMA_VERSION = 35 as const;
export const PROJECT_BACKUP_PRE_RUNTIME_BLANK_SCHEMA_VERSION = 34 as const;
export const PROJECT_BACKUP_PRE_SLIDE_TAG_SCHEMA_VERSION = 33 as const;
// The last schema serialized by format v2.
export const PROJECT_BACKUP_PREVIOUS_SCHEMA_VERSION = 32 as const;
// The earliest accepted v2 schema version, predating migration v31's
// `playback_schedules` table. A v2 document at schema 30 is not rejected:
// `validateProjectBackupEnvelope` checks it against the 30 table set (every
// table except `playback_schedules`) and the 30 column set (slide element
// rows without the override column), then normalizes it to the current shape
// with an empty schedule list and `theme_override_keys_json: null` — a
// 30-era database could hold no schedules, so nothing is silently lost and
// no old file is rejected.
export const PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION = 30 as const;
// The one and only schema version a v1-format backup was ever exported at
// (PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION was hardcoded to 22 for the whole
// lifetime of format version 1). `validateLegacyProjectBackup` rejects any
// other schemaVersion on a version-1 document as unsupported, rather than
// guessing at an earlier historical table set.
export const PROJECT_BACKUP_LEGACY_SCHEMA_VERSION = 22 as const;

export type ProjectBackupTableKey = keyof ProjectBackupTables;

export class ProjectBackupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectBackupValidationError';
  }
}

// Validation mirrors of the type unions in @core/types. TypeScript cannot
// derive a value-level list from a union, so these arrays are the runtime
// domains the validator enforces; keep each in step with its union.
const SLIDE_KINDS: readonly SlideKind[] = [
  'presentation', 'lyric',
  'presentationTheme', 'lyricTheme', 'overlayTheme',
  'overlay', 'stage',
];
export const SLIDE_ELEMENT_TYPES: readonly SlideElementType[] = ['text', 'image', 'video', 'shape', 'group'];
export const SLIDE_ELEMENT_LAYERS: readonly SlideElement['layer'][] = ['background', 'media', 'content'];
export const SLIDE_BACKGROUND_SOURCES: readonly SlideBackgroundSource[] = ['theme', 'local'];
const PLAYLIST_ENTRY_KINDS = ['item', 'separator'] as const;
export const CUE_KINDS: readonly CueKind[] = [
  'overlay.activate',
  'overlay.clear',
  'overlay.clearAll',
  'mediaLayer.set',
  'video.arm',
  'video.clear',
  'audio.arm',
  'audio.clear',
  'stage.set',
  'stage.clear',
  'layer.clear',
  'layer.clearAll',
  'flow.lifecycle',
];
export const CUE_FAILURE_POLICIES: readonly CueFailurePolicy[] = ['continue', 'abort'];
const SCOPE_LEVELS: readonly ScopeLevel[] = ['global', 'item', 'slide'];
export const ON_SCOPE_EXITS: readonly OnScopeExit[] = ['cancel', 'revert', 'none'];
export const TRIGGER_TYPES: readonly TriggerType[] = ['slide.take', 'slide.activate', 'slide.exit', 'app.startup'];
export const TRIGGER_TARGET_TYPES: readonly TriggerBindingTargetType[] = ['cue', 'automation'];
/** What `target_type` held before migration v38 renamed macro bindings to automation. */
export const LEGACY_TRIGGER_TARGET_TYPES = ['cue', 'macro'] as const;
const PLAYBACK_SCHEDULE_KINDS = ['slide-timing', 'audio-sync'] as const;
const TIMER_KINDS: readonly TimerKind[] = ['countdown', 'countdown-to-time', 'elapsed'];
const TIMER_FORMATS: readonly TimerFormat[] = ['mm:ss', 'hh:mm:ss'];

type ProjectBackupColumnType = 'string' | 'number' | 'json-string' | 'enum' | 'flag';

export interface ProjectBackupColumnSpec {
  name: string;
  type: ProjectBackupColumnType;
  /** enum columns must be one of these values. */
  enum?: readonly string[];
  /** Whether null is a legal value for this column. */
  nullable?: boolean;
}

const ITEM_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'title', type: 'string' },
  { name: 'theme_id', type: 'string', nullable: true },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];
const LYRIC_ITEM_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  ...ITEM_ROW_SPEC,
  { name: 'blank_slide_mode', type: 'enum', enum: ['none', 'start', 'end', 'both'] },
];

const MEDIA_ASSET_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'name', type: 'string' },
  { name: 'src', type: 'string' },
  { name: 'width', type: 'number', nullable: true },
  { name: 'height', type: 'number', nullable: true },
  { name: 'duration', type: 'number', nullable: true },
  { name: 'codec', type: 'string', nullable: true },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];

const THEME_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'name', type: 'string' },
  { name: 'width', type: 'number' },
  { name: 'height', type: 'number' },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];

export const PROJECT_BACKUP_COLUMN_SPECS: Record<ProjectBackupTableKey, readonly ProjectBackupColumnSpec[]> = {
  presentations: ITEM_ROW_SPEC,
  lyrics: LYRIC_ITEM_ROW_SPEC,
  slides: [
    { name: 'id', type: 'string' },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'presentation_theme_id', type: 'string', nullable: true },
    { name: 'lyric_theme_id', type: 'string', nullable: true },
    { name: 'overlay_theme_id', type: 'string', nullable: true },
    { name: 'overlay_id', type: 'string', nullable: true },
    { name: 'stage_id', type: 'string', nullable: true },
    { name: 'tag_id', type: 'string', nullable: true },
    { name: 'kind', type: 'enum', enum: SLIDE_KINDS },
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
    { name: 'theme_override_keys_json', type: 'json-string', nullable: true },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  slide_tags: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'color_key', type: 'enum', enum: SLIDE_TAG_COLOR_KEYS },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  timers: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'kind', type: 'enum', enum: TIMER_KINDS },
    { name: 'duration_seconds', type: 'number' },
    { name: 'target_time', type: 'string', nullable: true },
    { name: 'elapsed_start_seconds', type: 'number' },
    { name: 'elapsed_end_seconds', type: 'number', nullable: true },
    { name: 'allow_overrun', type: 'flag' },
    { name: 'format', type: 'enum', enum: TIMER_FORMATS },
    { name: 'thresholds_json', type: 'json-string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playlists: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'icon', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playlist_entries: [
    { name: 'id', type: 'string' },
    { name: 'playlist_id', type: 'string' },
    { name: 'kind', type: 'enum', enum: PLAYLIST_ENTRY_KINDS },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'label', type: 'string', nullable: true },
    { name: 'color_key', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  image_assets: MEDIA_ASSET_ROW_SPEC,
  video_assets: MEDIA_ASSET_ROW_SPEC,
  audio_assets: MEDIA_ASSET_ROW_SPEC,
  overlays: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'enabled', type: 'flag' },
    { name: 'animation_json', type: 'json-string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  presentation_themes: THEME_ROW_SPEC,
  lyric_themes: THEME_ROW_SPEC,
  overlay_themes: THEME_ROW_SPEC,
  stages: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'order_index', type: 'number' },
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
  automations: [
    { name: 'id', type: 'string' },
    { name: 'name', type: 'string' },
    { name: 'description', type: 'string' },
    { name: 'scope_level', type: 'enum', enum: SCOPE_LEVELS },
    { name: 'on_scope_exit', type: 'enum', enum: ON_SCOPE_EXITS },
    { name: 'loop_enabled', type: 'flag' },
    { name: 'loop_count', type: 'number', nullable: true },
    // The step tree (ADR-0149). Its structure is checked with the step decoder.
    { name: 'steps_json', type: 'json-string' },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  trigger_bindings: [
    { name: 'id', type: 'string' },
    { name: 'trigger_type', type: 'enum', enum: TRIGGER_TYPES },
    { name: 'source_id', type: 'string', nullable: true },
    { name: 'target_type', type: 'enum', enum: TRIGGER_TARGET_TYPES },
    { name: 'target_id', type: 'string' },
    { name: 'config_json', type: 'json-string' },
    { name: 'enabled', type: 'flag' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  playback_schedules: [
    { name: 'id', type: 'string' },
    { name: 'item_ref_json', type: 'json-string', nullable: true },
    { name: 'enabled', type: 'flag' },
    { name: 'kind', type: 'enum', enum: PLAYBACK_SCHEDULE_KINDS },
    { name: 'steps_json', type: 'json-string', nullable: true },
    { name: 'audio_asset_id', type: 'string', nullable: true },
    { name: 'markers_json', type: 'json-string', nullable: true },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
};

const LEGACY_V2_SLIDE_KINDS = [
  'presentation', 'lyric', 'talk', 'presentationTheme', 'lyricTheme',
  'talkTheme', 'overlayTheme', 'overlay', 'stage',
] as const;

// Schema 37 is the last that stored automations as `actions` rows plus an
// `action_steps` row per cue, each with a delay before and after (ADR-0149
// replaced them with `automations.steps_json`). Its trigger bindings name an
// automation target `macro`. Every older supported schema derives from these
// specs; `validateProjectBackupEnvelope` converts them on import.
const LEGACY_ACTION_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'name', type: 'string' },
  { name: 'description', type: 'string' },
  { name: 'scope_level', type: 'enum', enum: SCOPE_LEVELS },
  { name: 'on_scope_exit', type: 'enum', enum: ON_SCOPE_EXITS },
  { name: 'loop_enabled', type: 'flag' },
  { name: 'loop_count', type: 'number', nullable: true },
  { name: 'order_index', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];
const LEGACY_ACTION_STEP_ROW_SPEC: readonly ProjectBackupColumnSpec[] = [
  { name: 'id', type: 'string' },
  { name: 'action_id', type: 'string' },
  // kind/payload_json/failure_policy are the legacy denormalized copies of
  // the referenced cue (v15..v17 heritage).
  { name: 'kind', type: 'enum', enum: CUE_KINDS },
  { name: 'payload_json', type: 'json-string' },
  { name: 'failure_policy', type: 'enum', enum: CUE_FAILURE_POLICIES },
  // The physical column carries no NOT NULL constraint, so state written
  // outside the app may legally contain null here.
  { name: 'cue_id', type: 'string', nullable: true },
  { name: 'order_index', type: 'number' },
  { name: 'delay_before_ms', type: 'number' },
  { name: 'delay_after_ms', type: 'number' },
  { name: 'created_at', type: 'string' },
  { name: 'updated_at', type: 'string' },
];
export const PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS: Record<string, readonly ProjectBackupColumnSpec[]> = Object.fromEntries(
  Object.entries(PROJECT_BACKUP_COLUMN_SPECS).flatMap(([tableName, specs]): Array<[string, readonly ProjectBackupColumnSpec[]]> => {
    if (tableName === 'automations') return [['actions', LEGACY_ACTION_ROW_SPEC], ['action_steps', LEGACY_ACTION_STEP_ROW_SPEC]];
    if (tableName === 'trigger_bindings') {
      return [[tableName, specs.map((spec) => (spec.name === 'target_type' ? { ...spec, enum: LEGACY_TRIGGER_TARGET_TYPES } : spec))]];
    }
    return [[tableName, specs]];
  }),
);
export const PROJECT_BACKUP_SCHEMA_37_TABLE_KEYS = Object.keys(PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS);

// Schema 36 has the same table set as schema 37 but its playlist
// rows predate the `icon` column (added by migration v37); every older
// supported schema derives from these specs, so none of them carry it either.
export const PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS: Record<string, readonly ProjectBackupColumnSpec[]> = {
  ...PROJECT_BACKUP_SCHEMA_37_COLUMN_SPECS,
  playlists: PROJECT_BACKUP_COLUMN_SPECS.playlists.filter((spec) => spec.name !== 'icon'),
};
export const PROJECT_BACKUP_SCHEMA_36_TABLE_KEYS = Object.keys(PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS);

// Schema 35 (and 34, which shares its table set — see below) predates the
// `timers` table (added by migration v36 / ADR-0042).
export const PROJECT_BACKUP_COLUMN_SPECS_BEFORE_TIMERS = Object.fromEntries(
  Object.entries(PROJECT_BACKUP_SCHEMA_36_COLUMN_SPECS).filter(([tableName]) => tableName !== 'timers'),
) as Record<string, readonly ProjectBackupColumnSpec[]>;
export const PROJECT_BACKUP_SCHEMA_35_TABLE_KEYS = Object.keys(PROJECT_BACKUP_COLUMN_SPECS_BEFORE_TIMERS);

export const PROJECT_BACKUP_SCHEMA_34_COLUMN_SPECS: Record<string, readonly ProjectBackupColumnSpec[]> = {
  ...PROJECT_BACKUP_COLUMN_SPECS_BEFORE_TIMERS,
  lyrics: ITEM_ROW_SPEC,
};
const PROJECT_BACKUP_COLUMN_SPECS_BEFORE_SLIDE_TAGS = Object.fromEntries(
  Object.entries(PROJECT_BACKUP_SCHEMA_34_COLUMN_SPECS).filter(([tableName]) => tableName !== 'slide_tags'),
) as Record<string, readonly ProjectBackupColumnSpec[]>;
export const PROJECT_BACKUP_SCHEMA_33_COLUMN_SPECS: Record<string, readonly ProjectBackupColumnSpec[]> = {
  ...PROJECT_BACKUP_COLUMN_SPECS_BEFORE_SLIDE_TAGS,
  slides: PROJECT_BACKUP_COLUMN_SPECS.slides.filter((spec) => spec.name !== 'tag_id'),
};
export const PROJECT_BACKUP_SCHEMA_33_TABLE_KEYS = Object.keys(PROJECT_BACKUP_SCHEMA_33_COLUMN_SPECS);

export const LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS: Record<string, readonly ProjectBackupColumnSpec[]> = {
  ...PROJECT_BACKUP_COLUMN_SPECS_BEFORE_SLIDE_TAGS,
  talks: ITEM_ROW_SPEC,
  slides: [
    { name: 'id', type: 'string' },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'talk_id', type: 'string', nullable: true },
    { name: 'presentation_theme_id', type: 'string', nullable: true },
    { name: 'lyric_theme_id', type: 'string', nullable: true },
    { name: 'talk_theme_id', type: 'string', nullable: true },
    { name: 'overlay_theme_id', type: 'string', nullable: true },
    { name: 'overlay_id', type: 'string', nullable: true },
    { name: 'stage_id', type: 'string', nullable: true },
    { name: 'kind', type: 'enum', enum: LEGACY_V2_SLIDE_KINDS },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'notes', type: 'string' },
    { name: 'background_json', type: 'json-string', nullable: true },
    { name: 'background_source', type: 'enum', enum: SLIDE_BACKGROUND_SOURCES, nullable: true },
    { name: 'order_index', type: 'number' },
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
  playlist_entries: [
    { name: 'id', type: 'string' },
    { name: 'playlist_id', type: 'string' },
    { name: 'kind', type: 'enum', enum: PLAYLIST_ENTRY_KINDS },
    { name: 'presentation_id', type: 'string', nullable: true },
    { name: 'lyric_id', type: 'string', nullable: true },
    { name: 'talk_id', type: 'string', nullable: true },
    { name: 'label', type: 'string', nullable: true },
    { name: 'color_key', type: 'string', nullable: true },
    { name: 'order_index', type: 'number' },
    { name: 'created_at', type: 'string' },
    { name: 'updated_at', type: 'string' },
  ],
  talk_themes: THEME_ROW_SPEC,
};

export const PROJECT_BACKUP_TABLE_KEYS = Object.keys(PROJECT_BACKUP_COLUMN_SPECS) as ProjectBackupTableKey[];

export const LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS = Object.keys(LEGACY_V2_PROJECT_BACKUP_COLUMN_SPECS);

// The v2 table set before migration v31 introduced `playback_schedules`.
// A schema-30 document is validated against exactly this set, then
// normalized with an empty schedule list (see
// PROJECT_BACKUP_EARLIEST_SUPPORTED_SCHEMA_VERSION above).
export const PROJECT_BACKUP_TABLE_KEYS_V30 = LEGACY_V2_PROJECT_BACKUP_TABLE_KEYS.filter(
  (key) => key !== 'playback_schedules',
);