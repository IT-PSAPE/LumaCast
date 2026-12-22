// Search, bundle, project backup, NDI output, clipboard and log parameter schemas.

import { PLAYBACK_SCHEDULE_KINDS } from './codecs-automation';
import type { SlideElementType, SlideBackgroundSource, SlideKind } from '@lumacast/composition';
import { s } from './schema';
import type { Schema } from './schema';
import { fail } from './codecs';
import { PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION, ProjectBackupValidationError } from './project-backup-specs';
import { validateProjectBackup } from './project-backup-validation';
import type { SearchContentInput, BundleExportSelection } from './rpc-inputs';
import { NDI_FRAME_RATES } from './ndi-observability';
import type { NdiOutputConfig } from './ndi-observability';
import type { BundleConflictAction, BundleImportInput } from './rpc-results';
import type { ProjectBackup, ProjectBackupTables, ProjectBackupItemRow, ProjectBackupSlideRow, ProjectBackupSlideElementRow, ProjectBackupPlaylistRow, ProjectBackupPlaylistEntryRow, ProjectBackupMediaAssetRow, ProjectBackupOverlayRow, ProjectBackupThemeRow, ProjectBackupStageRow, ProjectBackupSlideTagRow, ProjectBackupTimerRow, ProjectBackupCueRow, ProjectBackupAutomationRow, ProjectBackupTriggerBindingRow, ProjectBackupPlaybackScheduleRow } from './project-backup';
import { idSchema } from './action-schemas-common';
import { TIMER_FORMAT_VALUES, TIMER_KIND_VALUES, elementLayerSchema } from './action-schemas-elements';
import { cueFailurePolicySchema, cueKindSchema, onScopeExitSchema, scopeLevelSchema, slideTagColorKeySchema, triggerBindingTargetTypeSchema, triggerTypeSchema } from './action-schemas-automation';


// ---------------------------------------------------------------------------
// Project / bundles
// ---------------------------------------------------------------------------

export const searchContentSchema = s.object({
  query: s.string(),
  limit: s.optional(s.number({ min: 0 }).describe('Defaults to 50')),
}) satisfies Schema<SearchContentInput>;

const bundleExportSelectionSchema = s.object({
  itemIds: s.array(idSchema).describe('Presentations and lyrics. Their themes go with them.'),
  themeIds: s.optional(s.array(idSchema)),
  overlayIds: s.optional(s.array(idSchema)),
  stageIds: s.optional(s.array(idSchema)),
  automationIds: s.optional(s.array(idSchema).describe('Automations travel with the cues they use')),
  includeMedia: s.optional(s.boolean().describe('Put the media files in the bundle. Defaults to false')),
}) satisfies Schema<BundleExportSelection>;

export const projectExportBundleSchema = s.object({
  filePath: s.string().describe('Absolute filesystem path to write the bundle file to'),
  selection: bundleExportSelectionSchema,
});

export const projectInspectBundleSchema = s.object({
  filePath: s.string().describe('Absolute filesystem path of a bundle file'),
});

const BUNDLE_CONFLICT_ACTION_VALUES = ['keep-both', 'replace', 'skip'] as const satisfies readonly BundleConflictAction[];

const bundleImportInputSchema = s.object({
  decisions: s.array(s.object({
    key: s.string().describe('A conflict key, exactly as reported by project.inspectBundle'),
    action: s.enum(BUNDLE_CONFLICT_ACTION_VALUES),
  })).describe('One per conflict. A conflict left out is skipped'),
  connections: s.array(s.object({
    key: s.string().describe('A connection key, exactly as reported by project.inspectBundle'),
    targetId: s.optional(idSchema.describe('A local overlay, stage or automation to use instead')),
    replacementPath: s.optional(s.string().describe('Absolute filesystem path of a replacement media file')),
  })).describe('Connections to make now. Anything left out waits to be connected'),
}) satisfies Schema<BundleImportInput>;

export const projectImportBundleSchema = s.object({
  filePath: s.string().describe('Absolute filesystem path of a bundle previously inspected via project.inspectBundle'),
  input: bundleImportInputSchema,
});

// --- project.restoreBackup: the full ProjectBackup envelope --------------

function backupTimestampProps() {
  return { created_at: s.string(), updated_at: s.string() };
}

const projectBackupItemRowProps = {
  id: idSchema,
  title: s.string(),
  theme_id: s.nullable(idSchema),
  order_index: s.number(),
  ...backupTimestampProps(),
};
const projectBackupItemRowSchema = s.object(projectBackupItemRowProps) satisfies Schema<ProjectBackupItemRow>;
const projectBackupLyricRowSchema = s.object({
  ...projectBackupItemRowProps,
  blank_slide_mode: s.enum(['none', 'start', 'end', 'both'] as const),
}) satisfies Schema<ProjectBackupItemRow>;

const SLIDE_KIND_VALUES = [
  'presentation',
  'lyric',
  'presentationTheme',
  'lyricTheme',
  'overlayTheme',
  'overlay',
  'stage',
] as const satisfies readonly SlideKind[];

const BACKGROUND_SOURCE_VALUES = ['theme', 'local'] as const satisfies readonly SlideBackgroundSource[];

const projectBackupSlideRowSchema = s.object({
  id: idSchema,
  presentation_id: s.nullable(idSchema),
  lyric_id: s.nullable(idSchema),
  presentation_theme_id: s.nullable(idSchema),
  lyric_theme_id: s.nullable(idSchema),
  overlay_theme_id: s.nullable(idSchema),
  overlay_id: s.nullable(idSchema),
  stage_id: s.nullable(idSchema),
  tag_id: s.nullable(idSchema),
  kind: s.enum(SLIDE_KIND_VALUES),
  width: s.number(),
  height: s.number(),
  notes: s.string(),
  background_json: s.nullable(s.string()),
  background_source: s.nullable(s.enum(BACKGROUND_SOURCE_VALUES)),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupSlideRow>;

const SLIDE_ELEMENT_TYPE_VALUES = ['text', 'image', 'video', 'shape', 'group'] as const satisfies readonly SlideElementType[];

const projectBackupSlideElementRowSchema = s.object({
  id: idSchema,
  slide_id: idSchema,
  type: s.enum(SLIDE_ELEMENT_TYPE_VALUES),
  x: s.number(),
  y: s.number(),
  width: s.number(),
  height: s.number(),
  rotation: s.number(),
  opacity: s.number(),
  z_index: s.number(),
  layer: elementLayerSchema,
  payload_json: s.string(),
  source_theme_element_id: s.nullable(idSchema),
  theme_override_keys_json: s.nullable(s.string()),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupSlideElementRow>;

const projectBackupPlaylistRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  icon: s.nullable(s.string()),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupPlaylistRow>;

const PLAYLIST_ENTRY_KIND_VALUES = ['item', 'separator'] as const;

const projectBackupPlaylistEntryRowSchema = s.object({
  id: idSchema,
  playlist_id: idSchema,
  kind: s.enum(PLAYLIST_ENTRY_KIND_VALUES),
  presentation_id: s.nullable(idSchema),
  lyric_id: s.nullable(idSchema),
  label: s.nullable(s.string()),
  color_key: s.nullable(s.string()),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupPlaylistEntryRow>;

const projectBackupMediaAssetRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  src: s.string(),
  width: s.nullable(s.number()),
  height: s.nullable(s.number()),
  duration: s.nullable(s.number()),
  codec: s.nullable(s.string()),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupMediaAssetRow>;

const projectBackupOverlayRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  enabled: s.number().describe('0 or 1'),
  animation_json: s.string(),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupOverlayRow>;

const projectBackupThemeRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  width: s.number(),
  height: s.number(),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupThemeRow>;

const projectBackupStageRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  width: s.number(),
  height: s.number(),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupStageRow>;

const projectBackupSlideTagRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  color_key: slideTagColorKeySchema,
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupSlideTagRow>;

const projectBackupTimerRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  kind: s.enum(TIMER_KIND_VALUES),
  duration_seconds: s.number(),
  target_time: s.nullable(s.string()),
  elapsed_start_seconds: s.number(),
  elapsed_end_seconds: s.nullable(s.number()),
  allow_overrun: s.number().describe('0 or 1'),
  format: s.enum(TIMER_FORMAT_VALUES),
  thresholds_json: s.string(),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupTimerRow>;

const projectBackupCueRowSchema = s.object({
  id: idSchema,
  kind: cueKindSchema,
  payload_json: s.string(),
  failure_policy: cueFailurePolicySchema,
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupCueRow>;

const projectBackupAutomationRowSchema = s.object({
  id: idSchema,
  name: s.string(),
  description: s.string(),
  scope_level: scopeLevelSchema,
  on_scope_exit: onScopeExitSchema,
  loop_enabled: s.number().describe('0 or 1'),
  loop_count: s.nullable(s.number()),
  steps_json: s.string().describe('The automation steps as a JSON string'),
  order_index: s.number(),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupAutomationRow>;

const projectBackupTriggerBindingRowSchema = s.object({
  id: idSchema,
  trigger_type: triggerTypeSchema,
  source_id: s.nullable(idSchema),
  target_type: triggerBindingTargetTypeSchema,
  target_id: idSchema,
  config_json: s.string(),
  enabled: s.number().describe('0 or 1'),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupTriggerBindingRow>;

const projectBackupPlaybackScheduleRowSchema = s.object({
  id: idSchema,
  item_ref_json: s.nullable(s.string()),
  enabled: s.number().describe('0 or 1'),
  kind: s.enum(PLAYBACK_SCHEDULE_KINDS),
  steps_json: s.nullable(s.string()),
  audio_asset_id: s.nullable(idSchema),
  markers_json: s.nullable(s.string()),
  ...backupTimestampProps(),
}) satisfies Schema<ProjectBackupPlaybackScheduleRow>;

const projectBackupTablesSchema = s.object({
  presentations: s.array(projectBackupItemRowSchema),
  lyrics: s.array(projectBackupLyricRowSchema),
  slides: s.array(projectBackupSlideRowSchema),
  slide_elements: s.array(projectBackupSlideElementRowSchema),
  slide_tags: s.array(projectBackupSlideTagRowSchema),
  timers: s.array(projectBackupTimerRowSchema),
  playlists: s.array(projectBackupPlaylistRowSchema),
  playlist_entries: s.array(projectBackupPlaylistEntryRowSchema),
  image_assets: s.array(projectBackupMediaAssetRowSchema),
  video_assets: s.array(projectBackupMediaAssetRowSchema),
  audio_assets: s.array(projectBackupMediaAssetRowSchema),
  overlays: s.array(projectBackupOverlayRowSchema),
  presentation_themes: s.array(projectBackupThemeRowSchema),
  lyric_themes: s.array(projectBackupThemeRowSchema),
  overlay_themes: s.array(projectBackupThemeRowSchema),
  stages: s.array(projectBackupStageRowSchema),
  cues: s.array(projectBackupCueRowSchema),
  automations: s.array(projectBackupAutomationRowSchema),
  trigger_bindings: s.array(projectBackupTriggerBindingRowSchema),
  playback_schedules: s.array(projectBackupPlaybackScheduleRowSchema),
}) satisfies Schema<ProjectBackupTables>;

const currentProjectBackupSchema = s.object({
  format: s.literal('cast-project-backup'),
  version: s.literal(3),
  schemaVersion: s.literal(PROJECT_BACKUP_SUPPORTED_SCHEMA_VERSION).describe('The database PRAGMA user_version this backup was exported at'),
  tables: projectBackupTablesSchema,
}) satisfies Schema<ProjectBackup>;

// The advertised tool schema describes the current export format. Existing
// backups may use older supported formats, which must be validated and
// normalized before applying the current action contract.
function restoreBackupSchema(description?: string): Schema<ProjectBackup> {
  return {
    decode(value, context) {
      let backup: ProjectBackup;
      try {
        backup = validateProjectBackup(value);
      } catch (error) {
        if (error instanceof ProjectBackupValidationError) fail(context, error.message);
        throw error;
      }
      return currentProjectBackupSchema.decode(backup, context);
    },
    toJsonSchema() {
      const json = currentProjectBackupSchema.toJsonSchema();
      return description === undefined ? json : { ...json, description };
    },
    describe: restoreBackupSchema,
  };
}

export const projectRestoreBackupSchema = restoreBackupSchema(
  'Current project backup format. Existing format v2 backups at schemas 30–32 and v3 backups at schemas 33–38 are validated and normalized before restoration.',
);

// ---------------------------------------------------------------------------
// Output / NDI
// ---------------------------------------------------------------------------

// The two built-in outputs. Outputs an operator adds have no fixed name an action could use.
const ndiOutputNameSchema = s.enum(['audience', 'stage']);

export const outputSetEnabledSchema = s.object({ name: ndiOutputNameSchema, enabled: s.boolean() });

const ndiOutputConfigPatchSchema = s.object({
  senderName: s.optional(s.string()),
  withAlpha: s.optional(s.boolean()),
  frameRate: s.optional(s.union(NDI_FRAME_RATES.map((rate) => s.literal(rate)))),
}) satisfies Schema<Partial<NdiOutputConfig>>;

export const outputUpdateConfigSchema = s.object({ name: ndiOutputNameSchema, config: ndiOutputConfigPatchSchema });

// ---------------------------------------------------------------------------
// System: clipboard / logs
// ---------------------------------------------------------------------------

export const clipboardWriteSchema = s.object({ text: s.string() });

export const logsReadSessionSchema = s.object({
  filePath: s.string().describe('Session log file path, from logs.listSessions'),
  offset: s.number().describe('Byte offset to start reading from; 0 for the beginning'),
  limit: s.number().describe('Maximum number of lines to read'),
});
