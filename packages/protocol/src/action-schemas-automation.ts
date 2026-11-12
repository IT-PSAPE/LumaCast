// Cue, macro, trigger binding, playback schedule, slide tag and timer parameter schemas.

import { SLIDE_TAG_COLOR_KEYS } from '@lumacast/composition';
import type { TimerThreshold } from '@lumacast/composition';
import type { CueKind, CuePayload, CueFailurePolicy, CueClearLayer, LifecycleAction, LifecycleTarget, ScopeLevel, OnScopeExit, TriggerType, TriggerBindingTargetType, PlaybackSchedule, SlideTimingStep, AudioSlideMarker } from '@lumacast/automation';
import { s } from './schema';
import type { Schema } from './schema';
import type { CueCreateInput, CueUpdateInput, MacroCreateInput, MacroUpdateInput, TriggerBindingCreateInput, SlideTagCreateInput, SlideTagUpdateInput, SlideTagAssignInput, TimerCreateInput, TimerUpdateInput } from './rpc-inputs';
import { ITEM_TYPE_VALUES, idSchema } from './action-schemas-common';
import { TIMER_FORMAT_VALUES, TIMER_KIND_VALUES } from './action-schemas-elements';


// ---------------------------------------------------------------------------
// Cues. `cuePayloadSchema` mirrors `decodeCuePayload` in codecs.ts exactly:
// each payload shape is validated independently of the cue's `kind` — the
// real RPC codec does not cross-validate kind against payload either (any
// structurally-valid `CuePayload` is accepted regardless of `kind`), so this
// is not a looser guard than the backend's, just an equally-loose one.
// ---------------------------------------------------------------------------

const CUE_KIND_VALUES = [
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
] as const satisfies readonly CueKind[];
export const cueKindSchema = s.enum(CUE_KIND_VALUES);

const CUE_CLEAR_LAYER_VALUES = ['media', 'video', 'content', 'overlay'] as const satisfies readonly CueClearLayer[];
const cueClearLayerSchema = s.enum(CUE_CLEAR_LAYER_VALUES);

const LIFECYCLE_ACTION_VALUES = ['cancel', 'revert'] as const satisfies readonly LifecycleAction[];
const lifecycleActionSchema = s.enum(LIFECYCLE_ACTION_VALUES);

const lifecycleTargetSchema = s.union([
  idSchema,
  s.literal('*').describe("'*' targets every currently active run"),
]) satisfies Schema<LifecycleTarget>;

const CUE_FAILURE_POLICY_VALUES = ['continue', 'abort'] as const satisfies readonly CueFailurePolicy[];
export const cueFailurePolicySchema = s.enum(CUE_FAILURE_POLICY_VALUES);

const cuePayloadSchema = s.union([
  s.object({ overlayId: idSchema }),
  s.object({ assetId: idSchema }),
  s.object({ stageId: idSchema }),
  s.object({ layer: cueClearLayerSchema }),
  s.object({ action: lifecycleActionSchema, target: lifecycleTargetSchema }),
  s.object({}),
]) satisfies Schema<CuePayload>;

export const cueCreateSchema = s.object({
  kind: cueKindSchema.describe('Which built-in operation this cue performs; determines the accepted payload shape'),
  payload: cuePayloadSchema,
  failurePolicy: s.optional(cueFailurePolicySchema),
}) satisfies Schema<CueCreateInput>;

export const cueUpdateSchema = s.object({
  id: idSchema,
  kind: s.optional(cueKindSchema),
  payload: s.optional(cuePayloadSchema),
  failurePolicy: s.optional(cueFailurePolicySchema),
}) satisfies Schema<CueUpdateInput>;

// ---------------------------------------------------------------------------
// Macros / trigger bindings / playback schedules
// ---------------------------------------------------------------------------

const SCOPE_LEVEL_VALUES = ['global', 'item', 'slide'] as const satisfies readonly ScopeLevel[];
export const scopeLevelSchema = s.enum(SCOPE_LEVEL_VALUES);

const ON_SCOPE_EXIT_VALUES = ['cancel', 'revert', 'none'] as const satisfies readonly OnScopeExit[];
export const onScopeExitSchema = s.enum(ON_SCOPE_EXIT_VALUES);

const macroCueCreateEntrySchema = s.object({
  cueId: idSchema,
  orderIndex: s.number().describe('0-based position of this cue within the macro'),
  delayBeforeMs: s.optional(s.number()),
  delayAfterMs: s.optional(s.number()),
}) satisfies Schema<NonNullable<MacroCreateInput['cues']>[number]>;

const macroCueUpdateEntrySchema = s.object({
  id: s.optional(idSchema.describe('Existing macro-cue row id; omit when adding a new cue to the macro')),
  cueId: idSchema,
  orderIndex: s.number().describe('0-based position of this cue within the macro'),
  delayBeforeMs: s.optional(s.number()),
  delayAfterMs: s.optional(s.number()),
}) satisfies Schema<NonNullable<MacroUpdateInput['cues']>[number]>;

export const macroCreateSchema = s.object({
  name: s.string(),
  description: s.optional(s.string()),
  scopeLevel: s.optional(scopeLevelSchema),
  onScopeExit: s.optional(onScopeExitSchema),
  loopEnabled: s.optional(s.boolean()),
  loopCount: s.optional(s.nullable(s.number().describe('Max loop iterations; null loops until scope exit or cancel'))),
  cues: s.optional(s.array(macroCueCreateEntrySchema)),
}) satisfies Schema<MacroCreateInput>;

export const macroUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  description: s.optional(s.string()),
  scopeLevel: s.optional(scopeLevelSchema),
  onScopeExit: s.optional(onScopeExitSchema),
  loopEnabled: s.optional(s.boolean()),
  loopCount: s.optional(s.nullable(s.number())),
  cues: s.optional(s.array(macroCueUpdateEntrySchema)),
}) satisfies Schema<MacroUpdateInput>;

const TRIGGER_TYPE_VALUES = ['slide.take', 'slide.activate', 'slide.exit', 'app.startup'] as const satisfies readonly TriggerType[];
export const triggerTypeSchema = s.enum(TRIGGER_TYPE_VALUES);

const TRIGGER_BINDING_TARGET_TYPE_VALUES = ['cue', 'macro'] as const satisfies readonly TriggerBindingTargetType[];
export const triggerBindingTargetTypeSchema = s.enum(TRIGGER_BINDING_TARGET_TYPE_VALUES);

export const triggerBindingCreateSchema = s.object({
  triggerType: triggerTypeSchema,
  sourceId: s.nullable(idSchema.describe('Id the trigger fires from (e.g. a specific slide); null for a global trigger like app.startup')),
  targetType: triggerBindingTargetTypeSchema,
  targetId: idSchema,
  config: s.optional(s.record(s.unknown())),
  enabled: s.optional(s.boolean()),
}) satisfies Schema<TriggerBindingCreateInput>;

const slideTimingStepSchema = s.object({
  slideId: idSchema,
  durationMs: s.number().describe('Step duration in milliseconds'),
}) satisfies Schema<SlideTimingStep>;

const audioSlideMarkerSchema = s.object({
  id: idSchema,
  timeMs: s.number().describe('Marker time in milliseconds from the track start'),
  slideId: s.nullable(idSchema),
}) satisfies Schema<AudioSlideMarker>;

const scheduleItemRefSchema = s.object({
  type: s.enum(ITEM_TYPE_VALUES),
  id: idSchema,
});

const slideTimingScheduleSchema = s.object({
  id: idSchema,
  itemRef: s.nullable(scheduleItemRefSchema),
  enabled: s.boolean(),
  kind: s.literal('slide-timing'),
  steps: s.array(slideTimingStepSchema),
});

const audioSyncScheduleSchema = s.object({
  id: idSchema,
  itemRef: s.nullable(scheduleItemRefSchema),
  enabled: s.boolean(),
  kind: s.literal('audio-sync'),
  audioAssetId: idSchema,
  markers: s.array(audioSlideMarkerSchema),
});

const playbackScheduleSchema = s.discriminatedUnion('kind', [
  slideTimingScheduleSchema,
  audioSyncScheduleSchema,
]) satisfies Schema<PlaybackSchedule>;

export const scheduleSaveSchema = s.object({ schedule: playbackScheduleSchema });

// ---------------------------------------------------------------------------
// Slide tags
// ---------------------------------------------------------------------------

export const slideTagColorKeySchema = s.enum(SLIDE_TAG_COLOR_KEYS);

export const slideTagCreateSchema = s.object({
  name: s.string(),
  colorKey: slideTagColorKeySchema,
}) satisfies Schema<SlideTagCreateInput>;

export const slideTagUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  colorKey: s.optional(slideTagColorKeySchema),
  order: s.optional(s.number().describe('0-based position in the slide tag list')),
}) satisfies Schema<SlideTagUpdateInput>;

export const slideTagAssignSchema = s.object({
  slideIds: s.array(idSchema),
  tagId: s.nullable(idSchema.describe('Tag to assign; null clears the assignment')),
}) satisfies Schema<SlideTagAssignInput>;

// ---------------------------------------------------------------------------
// Timers (ADR-0042)
// ---------------------------------------------------------------------------

const timerThresholdSchema = s.object({
  id: idSchema,
  atSeconds: s.number().describe('Countdown kinds: fires when remaining <= atSeconds. Elapsed: fires when elapsed >= atSeconds'),
  color: s.string().describe('CSS colour applied to linked text while this threshold is active'),
}) satisfies Schema<TimerThreshold>;

export const timerCreateSchema = s.object({
  name: s.optional(s.string().describe('Defaults to "Timer N"')),
  kind: s.optional(s.enum(TIMER_KIND_VALUES)),
  durationSeconds: s.optional(s.number().describe('countdown')),
  targetTime: s.optional(s.nullable(s.string().describe('countdown-to-time, local 24h "HH:mm" or "HH:mm:ss"'))),
  elapsedStartSeconds: s.optional(s.number().describe('elapsed (usually 0)')),
  elapsedEndSeconds: s.optional(s.nullable(s.number().describe('elapsed; null = run forever'))),
  allowOverrun: s.optional(s.boolean()),
  format: s.optional(s.enum(TIMER_FORMAT_VALUES)),
  thresholds: s.optional(s.array(timerThresholdSchema)),
}) satisfies Schema<TimerCreateInput>;

export const timerUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  kind: s.optional(s.enum(TIMER_KIND_VALUES)),
  durationSeconds: s.optional(s.number()),
  targetTime: s.optional(s.nullable(s.string())),
  elapsedStartSeconds: s.optional(s.number()),
  elapsedEndSeconds: s.optional(s.nullable(s.number())),
  allowOverrun: s.optional(s.boolean()),
  format: s.optional(s.enum(TIMER_FORMAT_VALUES)),
  thresholds: s.optional(s.array(timerThresholdSchema)),
  order: s.optional(s.number().describe('0-based position in the timers list')),
}) satisfies Schema<TimerUpdateInput>;