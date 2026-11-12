// Cue payload, macro, trigger binding and playback schedule codecs.

import type { CueClearLayer, CuePayload, LifecycleAction, PlaybackSchedule } from '@lumacast/automation';
import type { CueCreateInput, CueUpdateInput, MacroCreateInput, MacroUpdateInput, TriggerBindingCreateInput } from './rpc-inputs';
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
const CUE_PAYLOAD_HEAD_KEYS = ['overlayId', 'assetId', 'stageId', 'layer', 'action'] as const;

export function decodeCuePayload(value: unknown, context: CodecContext): CuePayload {
  if (!isRecord(value)) fail(context, 'cue payload must be an object');

  const keys = Object.keys(value);
  for (const key of keys) {
    if (key !== 'target' && !(CUE_PAYLOAD_HEAD_KEYS as readonly string[]).includes(key)) {
      fail(child(context, key), 'unknown cue payload key');
    }
  }

  const heads = CUE_PAYLOAD_HEAD_KEYS.filter((key) => key in value);
  if (heads.length > 1) {
    fail(context, `must have exactly one payload discriminator, got [${heads.join(', ')}]`);
  }

  if (heads.length === 0) {
    if (keys.length === 0) return promoteValidated<CuePayload>(value);
    fail(context, `unexpected cue payload keys [${keys.join(', ')}]`);
  }

  const head = heads[0];
  switch (head) {
    case 'overlayId':
      expectString(value.overlayId, context, 'overlayId');
      break;
    case 'assetId':
      expectString(value.assetId, context, 'assetId');
      break;
    case 'stageId':
      expectString(value.stageId, context, 'stageId');
      break;
    case 'layer':
      expectEnum(value.layer, context, 'layer', CUE_CLEAR_LAYERS);
      break;
    case 'action':
      expectEnum(value.action, context, 'action', LIFECYCLE_ACTIONS);
      expectString(value.target, context, 'target');
      break;
  }
  return promoteValidated<CuePayload>(value);
}

export function decodeCuePayloadJson(json: string, context: CodecContext): CuePayload {
  return decodePersisted(json, decodeCuePayload, context);
}

// ---------------------------------------------------------------------------
// Automation: cues, macros, trigger bindings. Cue payload decoding reuses
// decodeCuePayload above rather than re-validating the discriminated union.
// ---------------------------------------------------------------------------

const RPC_CUE_KINDS = [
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
] as const;
const RPC_CUE_FAILURE_POLICIES = ['continue', 'abort'] as const;
const RPC_SCOPE_LEVELS = ['global', 'item', 'slide'] as const;
const RPC_ON_SCOPE_EXITS = ['cancel', 'revert', 'none'] as const;
const RPC_TRIGGER_TYPES = ['slide.take', 'slide.activate', 'slide.exit', 'app.startup'] as const;
const RPC_TRIGGER_BINDING_TARGET_TYPES = ['cue', 'macro'] as const;

export const decodeCueCreateInput: Decoder<CueCreateInput> = d.object({
  required: { kind: d.enumOf(RPC_CUE_KINDS), payload: decodeCuePayload },
  optional: { failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

export const decodeCueUpdateInput: Decoder<CueUpdateInput> = d.object({
  required: { id: d.string },
  optional: { kind: d.enumOf(RPC_CUE_KINDS), payload: decodeCuePayload, failurePolicy: d.enumOf(RPC_CUE_FAILURE_POLICIES) },
});

const MACRO_CUE_ENTRY_FIELDS = {
  required: { cueId: d.string, orderIndex: d.finiteNumber },
  optional: { delayBeforeMs: d.finiteNumber, delayAfterMs: d.finiteNumber },
};
const MACRO_CUE_ENTRY = d.object(MACRO_CUE_ENTRY_FIELDS);
const MACRO_CUE_ENTRY_WITH_ID = d.object({
  required: MACRO_CUE_ENTRY_FIELDS.required,
  optional: { id: d.string, ...MACRO_CUE_ENTRY_FIELDS.optional },
});

export const decodeMacroCreateInput: Decoder<MacroCreateInput> = d.object({
  required: { name: d.string },
  optional: {
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    cues: d.arrayOf(MACRO_CUE_ENTRY),
  },
});

export const decodeMacroUpdateInput: Decoder<MacroUpdateInput> = d.object({
  required: { id: d.string },
  optional: {
    name: d.string,
    description: d.string,
    scopeLevel: d.enumOf(RPC_SCOPE_LEVELS),
    onScopeExit: d.enumOf(RPC_ON_SCOPE_EXITS),
    loopEnabled: d.boolean,
    loopCount: d.nullable(d.finiteNumber),
    cues: d.arrayOf(MACRO_CUE_ENTRY_WITH_ID),
  },
});

/**
 * `config` is intentionally free-form (`Record<string, unknown>` in the
 * domain type) — only its own type (an object) is checked, not its keys.
 */
export const decodeTriggerBindingCreateInput: Decoder<TriggerBindingCreateInput> = d.object({
  required: {
    triggerType: d.enumOf(RPC_TRIGGER_TYPES),
    // The wire format has always allowed omitting `sourceId` (it means "any source").
    sourceId: d.defaulted(d.nullable(d.string), null),
    targetType: d.enumOf(RPC_TRIGGER_BINDING_TARGET_TYPES),
    targetId: d.string,
  },
  optional: { config: d.record, enabled: d.boolean },
});

// ---------------------------------------------------------------------------
// Playback schedules (slide-timing / audio-sync automation records).
// `decodePlaybackSchedule` is the single reusable trust-boundary decoder for
// this family: the save RPC (`savePlaybackSchedule` in app/main/ipc.ts), the
// full-snapshot restore shape, and the snapshot-patch shape all route through
// it, so structural rules live in exactly one place. It validates shape only
// (discriminant, item-ref type/id/null, finite positive ms durations, unique
// step slides and marker ids/times) — never references. A schedule whose
// slides, item, or audio asset were deleted still decodes structurally, so
// undo/redo restore and persisted reads keep permitting stale records; the
// strict new-save reference checks (slide ownership, audio-asset type,
// enabled-requires-bindings) live in the repository's `savePlaybackSchedule`,
// the one layer that holds the referenced rows.
// ---------------------------------------------------------------------------

/** Discriminant values for PlaybackSchedule (mirrors @lumacast/automation). */
export const PLAYBACK_SCHEDULE_KINDS = ['slide-timing', 'audio-sync'] as const;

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
  return `audio:${audioAssetId}`;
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
 * rules (slide ownership, audio-asset type) are intentionally NOT checked
 * here — see the section comment above.
 */
export function decodePlaybackSchedule(value: unknown, context: CodecContext): PlaybackSchedule {
  if (!isRecord(value)) fail(context, 'schedule must be an object');
  rejectUnknownKeys(value, context, ['id', 'itemRef', 'enabled', 'kind', 'steps', 'audioAssetId', 'markers']);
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
    if (value.steps !== undefined) fail(child(context, 'steps'), 'must not be present on an audio-sync schedule');
    expectNonEmptyString(value.audioAssetId, context, 'audioAssetId');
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