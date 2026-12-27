// Cue, automation, trigger binding, playback schedule, slide tag and timer parameter schemas.

import { SLIDE_TAG_COLOR_KEYS } from '@lumacast/composition';
import type { TimerThreshold } from '@lumacast/composition';
import type { CuePayload, CueFailurePolicy, CueClearLayer, LifecycleAction, LifecycleTarget, ScopeLevel, OnScopeExit, TriggerBindingTargetType, PlaybackSchedule, SlideTimingStep, MediaSlideMarker, TimeCondition } from '@lumacast/automation';
import { CUE_KINDS, FORMER_STREAM_OUTPUTS, MAX_WAIT_MS, MIN_DECISION_PATHS, MIN_PARALLEL_BRANCHES, STREAM_OUTPUTS, TRIGGER_TYPES } from '@lumacast/automation';
import { s } from './schema';
import type { Schema } from './schema';
import type { CueCreateInput, CueUpdateInput, AutomationCreateInput, AutomationStepInput, AutomationUpdateInput, TriggerBindingCreateInput, SlideTagCreateInput, SlideTagUpdateInput, SlideTagAssignInput, TimerCreateInput, TimerUpdateInput } from './rpc-inputs';
import { findDuplicateStepId } from './codecs-automation';
import { ITEM_TYPE_VALUES, idSchema } from './action-schemas-common';
import { TIMER_FORMAT_VALUES, TIMER_KIND_VALUES } from './action-schemas-elements';


// ---------------------------------------------------------------------------
// Cues. `cuePayloadSchema` mirrors `decodeCuePayload` in codecs.ts exactly:
// each payload shape is validated independently of the cue's `kind` — the
// real RPC codec does not cross-validate kind against payload either (any
// structurally-valid `CuePayload` is accepted regardless of `kind`), so this
// is not a looser guard than the backend's, just an equally-loose one.
// ---------------------------------------------------------------------------

export const cueKindSchema = s.enum(CUE_KINDS);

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
  s.object({ slideId: idSchema }),
  s.object({ timerId: idSchema }),
  s.object({ output: s.enum([...STREAM_OUTPUTS, ...FORMER_STREAM_OUTPUTS]) }),
  s.object({ sceneId: idSchema, name: s.string().describe('The Stream scene\'s name') }),
  s.object({
    sourceId: idSchema, name: s.string().describe('The Stream source\'s name'),
    sceneId: idSchema, sceneName: s.string().describe('Name of the scene the source is in'),
  }),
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
// Automations / trigger bindings / playback schedules
// ---------------------------------------------------------------------------

const SCOPE_LEVEL_VALUES = ['global', 'item', 'slide'] as const satisfies readonly ScopeLevel[];
export const scopeLevelSchema = s.enum(SCOPE_LEVEL_VALUES);

const ON_SCOPE_EXIT_VALUES = ['cancel', 'revert', 'none'] as const satisfies readonly OnScopeExit[];
export const onScopeExitSchema = s.enum(ON_SCOPE_EXIT_VALUES);

// ---------------------------------------------------------------------------
// Automation steps. A tree: an automation is a list of steps, and
// a parallel step or a decision step holds further lists. Mirrors
// `decodeAutomationStepInputs` in codecs-automation.ts. Ids are optional on
// every step, branch and path; the repository fills in the ones left out.
// ---------------------------------------------------------------------------

const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const clockTimeSchema = s.string({ pattern: CLOCK_TIME_PATTERN }).describe('Local time of day on a 24-hour clock, "HH:mm", e.g. "09:30"');

const timeConditionSchema = s.discriminatedUnion('kind', [
  s.object({ kind: s.literal('before'), time: clockTimeSchema }),
  s.object({ kind: s.literal('after'), time: clockTimeSchema.describe('At this time or later, until midnight') }),
  s.object({
    kind: s.literal('between'),
    from: clockTimeSchema.describe('Start of the range, included'),
    to: clockTimeSchema.describe('End of the range, not included; an earlier time than "from" means the range passes midnight'),
  }),
  s.object({ kind: s.literal('at'), time: clockTimeSchema.describe('During this one minute') }),
]).describe('What sends a run down a decision path. The time of day on this computer is the only check there is') satisfies Schema<TimeCondition>;

const stepIdSchema = s.optional(idSchema.describe('Leave out for a new step; it is given an id when saved. Ids must be unique within the automation'));

const cueStepSchema = s.object({
  id: stepIdSchema,
  kind: s.literal('cue'),
  cueId: idSchema.describe('The cue to apply. Cues are shared: the same cue can be used by any number of automations'),
}).describe('Applies one cue');

const waitStepSchema = s.object({
  id: stepIdSchema,
  kind: s.literal('wait'),
  durationMs: s.number({ min: 0, max: MAX_WAIT_MS }).describe('How long to pause, in milliseconds. Pauses only the list the wait is in'),
}).describe('Pauses the list it is in, and nothing else');

const automationStepSchema: Schema<AutomationStepInput> = s.lazy(() => s.discriminatedUnion('kind', [
  cueStepSchema,
  waitStepSchema,
  parallelStepSchema,
  decisionStepSchema,
]));

const stepListSchema = (description: string): Schema<AutomationStepInput[]> =>
  s.lazy(() => s.array(automationStepSchema)).describe(description);

const parallelStepSchema = s.object({
  id: stepIdSchema,
  kind: s.literal('parallel'),
  branches: s.array(
    s.object({
      id: stepIdSchema,
      steps: stepListSchema('The steps of this branch, in order. A branch is a list like the automation itself'),
    }),
    { minItems: MIN_PARALLEL_BRANCHES },
  ).describe(`At least ${MIN_PARALLEL_BRANCHES} branches. All branches start together`),
}).describe('Starts all its branches together and waits for every one of them before the next step');

const decisionStepSchema = s.object({
  id: stepIdSchema,
  kind: s.literal('decision'),
  paths: s.array(
    s.object({
      id: stepIdSchema,
      when: timeConditionSchema,
      steps: stepListSchema('The steps to run when this path is followed, in order'),
    }),
    { minItems: MIN_DECISION_PATHS },
  ).describe(`At least ${MIN_DECISION_PATHS} path. Paths are tried in order and the first whose time condition holds is followed`),
  otherwise: stepListSchema('The steps to run when no path matches. Always last; may be empty'),
}).describe('Checked when the run reaches it. Follows exactly one path: the first whose time of day condition holds, otherwise the "otherwise" list');

const automationStepsSchema = s.refine(
  s.array(automationStepSchema),
  (steps) => findDuplicateStepId(steps) === undefined,
  'step, branch and path ids must be unique within the automation',
).describe('The automation, as an ordered list of steps run one after another: cues, waits, branches that run in parallel and decisions on the time of day. Parallel branches and decision paths hold further lists of steps');

export const automationCreateSchema = s.object({
  name: s.string(),
  description: s.optional(s.string()),
  scopeLevel: s.optional(scopeLevelSchema),
  onScopeExit: s.optional(onScopeExitSchema),
  loopEnabled: s.optional(s.boolean()),
  loopCount: s.optional(s.nullable(s.number().describe('Max loop iterations; null loops until scope exit or cancel'))),
  steps: s.optional(automationStepsSchema),
}) satisfies Schema<AutomationCreateInput>;

export const automationUpdateSchema = s.object({
  id: idSchema,
  name: s.optional(s.string()),
  description: s.optional(s.string()),
  scopeLevel: s.optional(scopeLevelSchema),
  onScopeExit: s.optional(onScopeExitSchema),
  loopEnabled: s.optional(s.boolean()),
  loopCount: s.optional(s.nullable(s.number())),
  steps: s.optional(automationStepsSchema.describe('Replaces all the steps of the automation. Leave out to keep them')),
}) satisfies Schema<AutomationUpdateInput>;

export const triggerTypeSchema = s.enum(TRIGGER_TYPES);

const TRIGGER_BINDING_TARGET_TYPE_VALUES = ['cue', 'automation'] as const satisfies readonly TriggerBindingTargetType[];
export const triggerBindingTargetTypeSchema = s.enum(TRIGGER_BINDING_TARGET_TYPE_VALUES);

export const triggerBindingCreateSchema = s.object({
  triggerType: triggerTypeSchema,
  sourceId: s.nullable(idSchema.describe(
    'What the trigger watches. slide.*: a slide id. item.*: a presentation or lyric id. media.*: a video or audio asset id. overlay.*: an overlay id. '
    + 'timer.*: a timer id. scene.live: a Stream scene id. output.*: youtube, zoom, custom, recording, replay, ndi, or stream for any of the first three. '
    + 'page.opened: show or stream. Null for clock.time and app.startup',
  )),
  targetType: triggerBindingTargetTypeSchema,
  targetId: idSchema,
  config: s.optional(s.record(s.unknown()).describe(
    'clock.time needs { time: "HH:mm", days: [0-6, 0 is Sunday] }. timer.reached needs { seconds }: left on a countdown, gone by on a stopwatch. '
    + 'scene.live takes { name }, the scene\'s name. The rest take nothing',
  )),
  enabled: s.optional(s.boolean()),
}) satisfies Schema<TriggerBindingCreateInput>;

const slideTimingStepSchema = s.object({
  slideId: idSchema,
  durationMs: s.number().describe('Step duration in milliseconds'),
}) satisfies Schema<SlideTimingStep>;

const mediaSlideMarkerSchema = s.object({
  id: idSchema,
  timeMs: s.number().describe('Marker time in milliseconds from the track start'),
  slideId: s.nullable(idSchema),
}) satisfies Schema<MediaSlideMarker>;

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

const mediaSyncFields = {
  id: idSchema,
  itemRef: s.nullable(scheduleItemRefSchema),
  enabled: s.boolean(),
  markers: s.array(mediaSlideMarkerSchema),
};

const playbackScheduleSchema = s.discriminatedUnion('kind', [
  slideTimingScheduleSchema,
  s.object({ ...mediaSyncFields, kind: s.literal('audio-sync'), audioAssetId: idSchema }),
  s.object({ ...mediaSyncFields, kind: s.literal('video-sync'), videoAssetId: idSchema }),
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
// Timers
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