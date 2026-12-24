// Cue payload, automation, trigger binding and playback schedule codecs.

import { CUE_KINDS, MAX_STEP_DEPTH, MAX_WAIT_MS, MIN_DECISION_PATHS, MIN_PARALLEL_BRANCHES, OTHERWISE, STREAM_OUTPUTS, TRIGGER_TYPES, isClockTime, mediaSyncScheduleId, triggerProblem } from '@lumacast/automation';
import type { AutomationStep, CueClearLayer, CuePayload, LifecycleAction, PlaybackSchedule, TimeCondition } from '@lumacast/automation';
import type { CueCreateInput, CueUpdateInput, AutomationCreateInput, AutomationStepInput, AutomationUpdateInput, TriggerBindingCreateInput } from './rpc-inputs';
import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';
import * as d from './decoder';
import type { Decoder } from './decoder';
import { decodePersisted, expectArray, expectBoolean, expectEnum, expectFiniteNumber, expectNonEmptyString, expectString } from './codecs-primitives';


// ---------------------------------------------------------------------------
// Cue payloads
// ---------------------------------------------------------------------------

const CUE_CLEAR_LAYERS: readonly CueClearLayer[] = ['media', 'video', 'content', 'overlay'];
const LIFECYCLE_ACTIONS: readonly LifecycleAction[] = ['cancel', 'revert'];
const CUE_PAYLOAD_HEAD_KEYS = ['overlayId', 'assetId', 'stageId', 'layer', 'action', 'slideId', 'timerId', 'output', 'sourceId', 'sceneId'] as const;
/** What may, and must, come with a head key. */
const CUE_PAYLOAD_COMPANIONS: Partial<Record<(typeof CUE_PAYLOAD_HEAD_KEYS)[number], readonly string[]>> = {
  action: ['target'],
  sceneId: ['name'],
  sourceId: ['sceneId', 'name', 'sceneName'],
};

export function decodeCuePayload(value: unknown, context: CodecContext): CuePayload {
  if (!isRecord(value)) fail(context, 'cue payload must be an object');

  const keys = Object.keys(value);
  // A source sits in a scene, and names both.
  const heads = CUE_PAYLOAD_HEAD_KEYS.filter((key) => key in value && !(key === 'sceneId' && 'sourceId' in value));
  if (heads.length > 1) {
    fail(context, `must have exactly one payload discriminator, got [${heads.join(', ')}]`);
  }
  const head = heads[0];
  const companions = (head && CUE_PAYLOAD_COMPANIONS[head]) ?? [];
  for (const key of keys) {
    if (key !== head && !companions.includes(key)) fail(child(context, key), 'unknown cue payload key');
  }
  if (!head) return promoteValidated<CuePayload>(value);

  if (head === 'layer') expectEnum(value.layer, context, 'layer', CUE_CLEAR_LAYERS);
  else if (head === 'action') expectEnum(value.action, context, 'action', LIFECYCLE_ACTIONS);
  else if (head === 'output') expectEnum(value.output, context, 'output', STREAM_OUTPUTS);
  else expectString(value[head], context, head);
  for (const key of companions) expectString(value[key], context, key);
  return promoteValidated<CuePayload>(value);
}

export function decodeCuePayloadJson(json: string, context: CodecContext): CuePayload {
  return decodePersisted(json, decodeCuePayload, context);
}

// ---------------------------------------------------------------------------
// Automation: cues, automations, trigger bindings. Cue payload decoding reuses
// decodeCuePayload above rather than re-validating the discriminated union.
// ---------------------------------------------------------------------------

export const RPC_CUE_FAILURE_POLICIES = ['continue', 'abort'] as const;
export const RPC_SCOPE_LEVELS = ['global', 'item', 'slide'] as const;
export const RPC_ON_SCOPE_EXITS = ['cancel', 'revert', 'none'] as const;
export const RPC_TRIGGER_BINDING_TARGET_TYPES = ['cue', 'automation'] as const;

export const decodeCueCreateInput: Decoder<CueCreateInput> = d.object({
  required: { kind: d.enumOf(CUE_KINDS), payload: decodeCuePayload },
  optional: { failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

export const decodeCueUpdateInput: Decoder<CueUpdateInput> = d.object({
  required: { id: d.string },
  optional: { kind: d.enumOf(CUE_KINDS), payload: decodeCuePayload, failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

// ---------------------------------------------------------------------------
// Automation steps: a tree of cue, wait, parallel and decision
// steps. Decoded recursively and strictly: known kinds only, no unknown keys,
// at least MIN_PARALLEL_BRANCHES branches and MIN_DECISION_PATHS paths,
// clock times in `HH:mm`, and every id unique within the automation (steps,
// branches and paths share one id space). Lists nest at most MAX_STEP_DEPTH
// deep, and a wait lasts at most MAX_WAIT_MS.
// ---------------------------------------------------------------------------

const AUTOMATION_STEP_KINDS = ['cue', 'wait', 'parallel', 'decision'] as const;
const TIME_CONDITION_KINDS = ['before', 'after', 'between', 'at'] as const;

interface StepDecodeOptions {
  /** Persisted and restored data always carries ids; the RPC lets the caller leave them out. */
  requireIds: boolean;
  seenIds: Set<string>;
  /** How many lists this one sits inside. */
  depth: number;
}

function at(context: CodecContext, index: number): CodecContext {
  return { ...context, path: `${context.path}[${index}]` };
}

function decodeStepId(record: Record<string, unknown>, context: CodecContext, options: StepDecodeOptions, reservedOtherwise = false): void {
  if (record.id === undefined && !options.requireIds) return;
  const idContext = child(context, 'id');
  const value = expectNonEmptyString(record.id, context, 'id');
  if (reservedOtherwise && value === OTHERWISE) fail(idContext, `${JSON.stringify(OTHERWISE)} is reserved for a decision's otherwise list`);
  if (options.seenIds.has(value)) fail(idContext, `duplicate id ${JSON.stringify(value)}`);
  options.seenIds.add(value);
}

function decodeClockTime(value: unknown, context: CodecContext, field: string): void {
  if (!isClockTime(value)) fail(child(context, field), `must be a time of day as HH:mm, got ${describe(value)}`);
}

function decodeTimeCondition(value: unknown, context: CodecContext): TimeCondition {
  if (!isRecord(value)) fail(context, `must be an object, got ${describe(value)}`);
  const kind = expectEnum(value.kind, context, 'kind', TIME_CONDITION_KINDS);
  if (kind === 'between') {
    rejectUnknownKeys(value, context, ['kind', 'from', 'to']);
    decodeClockTime(value.from, context, 'from');
    decodeClockTime(value.to, context, 'to');
  } else {
    rejectUnknownKeys(value, context, ['kind', 'time']);
    decodeClockTime(value.time, context, 'time');
  }
  return promoteValidated<TimeCondition>(value);
}

function decodeStepList(value: unknown, context: CodecContext, options: StepDecodeOptions): AutomationStepInput[] {
  if (!Array.isArray(value)) fail(context, `must be an array, got ${describe(value)}`);
  if (options.depth > MAX_STEP_DEPTH) fail(context, `must not be nested more than ${MAX_STEP_DEPTH} levels deep`);
  const inner = { ...options, depth: options.depth + 1 };
  return value.map((entry, index) => decodeStep(entry, at(context, index), inner));
}

function decodeStep(value: unknown, context: CodecContext, options: StepDecodeOptions): AutomationStepInput {
  if (!isRecord(value)) fail(context, `must be an object, got ${describe(value)}`);
  const kind = expectEnum(value.kind, context, 'kind', AUTOMATION_STEP_KINDS);
  switch (kind) {
    case 'cue':
      rejectUnknownKeys(value, context, ['id', 'kind', 'cueId']);
      decodeStepId(value, context, options);
      expectNonEmptyString(value.cueId, context, 'cueId');
      break;
    case 'wait': {
      rejectUnknownKeys(value, context, ['id', 'kind', 'durationMs']);
      decodeStepId(value, context, options);
      const durationMs = expectFiniteNumber(value.durationMs, context, 'durationMs');
      if (durationMs < 0) fail(child(context, 'durationMs'), `must be >= 0, got ${durationMs}`);
      if (durationMs > MAX_WAIT_MS) fail(child(context, 'durationMs'), `must be <= ${MAX_WAIT_MS}, got ${durationMs}`);
      break;
    }
    case 'parallel': {
      rejectUnknownKeys(value, context, ['id', 'kind', 'branches']);
      decodeStepId(value, context, options);
      const branches = expectArray(value.branches, context, 'branches');
      if (branches.length < MIN_PARALLEL_BRANCHES) {
        fail(child(context, 'branches'), `must have at least ${MIN_PARALLEL_BRANCHES} branches, got ${branches.length}`);
      }
      branches.forEach((branch, index) => {
        const branchContext = at(child(context, 'branches'), index);
        if (!isRecord(branch)) fail(branchContext, `must be an object, got ${describe(branch)}`);
        rejectUnknownKeys(branch, branchContext, ['id', 'steps']);
        decodeStepId(branch, branchContext, options);
        decodeStepList(branch.steps, child(branchContext, 'steps'), options);
      });
      break;
    }
    case 'decision': {
      rejectUnknownKeys(value, context, ['id', 'kind', 'paths', 'otherwise']);
      decodeStepId(value, context, options);
      const paths = expectArray(value.paths, context, 'paths');
      if (paths.length < MIN_DECISION_PATHS) {
        fail(child(context, 'paths'), `must have at least ${MIN_DECISION_PATHS} path, got ${paths.length}`);
      }
      paths.forEach((path, index) => {
        const pathContext = at(child(context, 'paths'), index);
        if (!isRecord(path)) fail(pathContext, `must be an object, got ${describe(path)}`);
        rejectUnknownKeys(path, pathContext, ['id', 'when', 'steps']);
        decodeStepId(path, pathContext, options, true);
        decodeTimeCondition(path.when, child(pathContext, 'when'));
        decodeStepList(path.steps, child(pathContext, 'steps'), options);
      });
      decodeStepList(value.otherwise, child(context, 'otherwise'), options);
      break;
    }
  }
  return promoteValidated<AutomationStepInput>(value);
}

/**
 * The steps an RPC input carries (create/update automation, assistant actions).
 * Steps, branches and paths may leave out their `id`; those that have one must
 * not repeat another. Missing ids are filled in once, by the repository.
 */
export const decodeAutomationStepInputs: Decoder<AutomationStepInput[]> = (value, context) =>
  decodeStepList(value, context, { requireIds: false, seenIds: new Set(), depth: 0 });

/** A stored or restored step tree: every id present and unique. */
export function decodeAutomationSteps(value: unknown, context: CodecContext): AutomationStep[] {
  return promoteValidated<AutomationStep[]>(decodeStepList(value, context, { requireIds: true, seenIds: new Set(), depth: 0 }));
}

export function decodeAutomationStepsJson(json: string, context: CodecContext): AutomationStep[] {
  return decodePersisted(json, decodeAutomationSteps, context);
}

/** The first id that appears twice among the steps, branches and paths, or undefined. */
export function findDuplicateStepId(steps: readonly AutomationStepInput[]): string | undefined {
  const seen = new Set<string>();
  const visit = (list: readonly AutomationStepInput[]): string | undefined => {
    for (const step of list) {
      const duplicate = register(step.id)
        ?? (step.kind === 'parallel' ? step.branches.map((branch) => register(branch.id) ?? visit(branch.steps)).find(Boolean) : undefined)
        ?? (step.kind === 'decision'
          ? step.paths.map((path) => register(path.id) ?? visit(path.steps)).find(Boolean) ?? visit(step.otherwise)
          : undefined);
      if (duplicate !== undefined) return duplicate;
    }
    return undefined;
  };
  const register = (id: string | undefined): string | undefined => {
    if (id === undefined) return undefined;
    if (seen.has(id)) return id;
    seen.add(id);
    return undefined;
  };
  return visit(steps);
}

export const decodeAutomationCreateInput: Decoder<AutomationCreateInput> = d.object({
  required: { name: d.string },
  optional: {
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    steps: decodeAutomationStepInputs,
  },
});

export const decodeAutomationUpdateInput: Decoder<AutomationUpdateInput> = d.object({
  required: { id: d.string },
  optional: {
    name: d.string,
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    steps: decodeAutomationStepInputs,
  },
});

const decodeTriggerBindingShape: Decoder<TriggerBindingCreateInput> = d.object({
  required: {
    triggerType: d.enumOf(TRIGGER_TYPES),
    // The wire format has always allowed omitting `sourceId` (it means "any source").
    sourceId: d.defaulted(d.nullable(d.string), null),
    targetType: d.enumOf(RPC_TRIGGER_BINDING_TARGET_TYPES),
    targetId: d.string,
  },
  optional: { config: d.record, enabled: d.boolean },
});

/** A new trigger has to say enough to fire. Stored ones are only checked for shape, so an older file always opens. */
export const decodeTriggerBindingCreateInput: Decoder<TriggerBindingCreateInput> = (value, context) => {
  const input = decodeTriggerBindingShape(value, context);
  const problem = triggerProblem(input.triggerType, input.sourceId, input.config ?? {});
  if (problem) fail(context, problem);
  return input;
};

// ---------------------------------------------------------------------------
// Playback schedules (slide-timing / media sync automation records).
// `decodePlaybackSchedule` is the single reusable trust-boundary decoder for
// this family: the save RPC (`savePlaybackSchedule` in app/main/ipc.ts), the
// full-snapshot restore shape, and the snapshot-patch shape all route through
// it, so structural rules live in exactly one place. It validates shape only
// (discriminant, item-ref type/id/null, finite positive ms durations, unique
// step slides and marker ids/times) — never references. A schedule whose
// slides, item, or media asset were deleted still decodes structurally, so
// undo/redo restore and persisted reads keep permitting stale records; the
// strict new-save reference checks (slide ownership, media asset type,
// enabled-requires-bindings) live in the repository's `savePlaybackSchedule`,
// the one layer that holds the referenced rows.
// ---------------------------------------------------------------------------

/** Discriminant values for PlaybackSchedule (mirrors @lumacast/automation). */
export const PLAYBACK_SCHEDULE_KINDS = ['slide-timing', 'audio-sync', 'video-sync'] as const;

/**
 * Safe upper bound for step durations and marker times: 24 hours, well under
 * the 2^31-1 ms ceiling a timer handle can schedule against, and finite by
 * construction.
 */
export const MAX_PLAYBACK_SCHEDULE_DURATION_MS = 24 * 60 * 60 * 1000;

const PLAYBACK_SCHEDULE_ITEM_TYPES = ['presentation', 'lyric'] as const;

/** Stable schedule id for a slide-timing record bound to `itemRef` (as used by the UI). */
export function buildSlideTimingScheduleId(itemRef: { type: string; id: string }): string {
  return `timing:${itemRef.type}:${itemRef.id}`;
}

/** Stable schedule id for the audio-sync record owned by `audioAssetId` (as used by the UI). */
export function buildAudioSyncScheduleId(audioAssetId: string): string {
  return mediaSyncScheduleId('audio', audioAssetId);
}

function decodeScheduleItemRef(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, `must be an object, got ${describe(value)}`);
  rejectUnknownKeys(value, context, ['type', 'id']);
  expectEnum(value.type, context, 'type', PLAYBACK_SCHEDULE_ITEM_TYPES);
  expectNonEmptyString(value.id, context, 'id');
}

function decodeScheduleDurationMs(value: unknown, context: CodecContext, field: string): number {
  const durationMs = expectFiniteNumber(value, context, field);
  if (durationMs < 1) fail(child(context, field), `must be >= 1, got ${durationMs}`);
  if (durationMs > MAX_PLAYBACK_SCHEDULE_DURATION_MS) {
    fail(child(context, field), `must be <= ${MAX_PLAYBACK_SCHEDULE_DURATION_MS}, got ${durationMs}`);
  }
  return durationMs;
}

/**
 * Strict structural decode of one PlaybackSchedule. Rejects unknown
 * top-level keys, a missing/unknown `kind` discriminant, a malformed
 * nullable `itemRef`, non-finite or out-of-range ms durations, duplicate
 * step slides, and duplicate marker ids or times. Binding rules (only
 * enabled schedules require an itemRef and destinations) and reference
 * rules (slide ownership, media asset type) are intentionally NOT checked
 * here — see the section comment above.
 */
export function decodePlaybackSchedule(value: unknown, context: CodecContext): PlaybackSchedule {
  if (!isRecord(value)) fail(context, 'schedule must be an object');
  const assetKey = value.kind === 'video-sync' ? 'videoAssetId' : 'audioAssetId';
  rejectUnknownKeys(value, context, ['id', 'itemRef', 'enabled', 'kind', 'steps', assetKey, 'markers']);
  expectNonEmptyString(value.id, context, 'id');
  if (value.itemRef !== null) {
    decodeScheduleItemRef(value.itemRef, child(context, 'itemRef'));
  }
  expectBoolean(value.enabled, context, 'enabled');
  const kind = expectEnum(value.kind, context, 'kind', PLAYBACK_SCHEDULE_KINDS);

  if (kind === 'slide-timing') {
    if (value.audioAssetId !== undefined) fail(child(context, 'audioAssetId'), 'must not be present on a slide-timing schedule');
    if (value.markers !== undefined) fail(child(context, 'markers'), 'must not be present on a slide-timing schedule');
    const steps = expectArray(value.steps, context, 'steps');
    const seenSlides = new Set<string>();
    steps.forEach((step, index) => {
      const stepContext = child(context, `steps[${index}]`);
      if (!isRecord(step)) fail(stepContext, 'must be an object');
      rejectUnknownKeys(step, stepContext, ['slideId', 'durationMs']);
      const slideId = expectNonEmptyString(step.slideId, stepContext, 'slideId');
      decodeScheduleDurationMs(step.durationMs, stepContext, 'durationMs');
      if (seenSlides.has(slideId)) fail(child(stepContext, 'slideId'), `duplicate slide ${JSON.stringify(slideId)}`);
      seenSlides.add(slideId);
    });
  } else {
    if (value.steps !== undefined) fail(child(context, 'steps'), 'must not be present on a media sync schedule');
    expectNonEmptyString(value[assetKey], context, assetKey);
    const markers = expectArray(value.markers, context, 'markers');
    const seenIds = new Set<string>();
    const seenTimes = new Set<number>();
    markers.forEach((marker, index) => {
      const markerContext = child(context, `markers[${index}]`);
      if (!isRecord(marker)) fail(markerContext, 'must be an object');
      rejectUnknownKeys(marker, markerContext, ['id', 'timeMs', 'slideId']);
      const markerId = expectNonEmptyString(marker.id, markerContext, 'id');
      if (seenIds.has(markerId)) fail(child(markerContext, 'id'), `duplicate marker id ${JSON.stringify(markerId)}`);
      seenIds.add(markerId);
      const timeMs = expectFiniteNumber(marker.timeMs, markerContext, 'timeMs');
      if (timeMs < 0) fail(child(markerContext, 'timeMs'), `must be >= 0, got ${timeMs}`);
      if (timeMs > MAX_PLAYBACK_SCHEDULE_DURATION_MS) {
        fail(child(markerContext, 'timeMs'), `must be <= ${MAX_PLAYBACK_SCHEDULE_DURATION_MS}, got ${timeMs}`);
      }
      if (seenTimes.has(timeMs)) fail(child(markerContext, 'timeMs'), `duplicate marker time ${timeMs}`);
      seenTimes.add(timeMs);
      if (marker.slideId !== null) {
        expectNonEmptyString(marker.slideId, markerContext, 'slideId');
      }
    });
  }

  return promoteValidated<PlaybackSchedule>(value);
}