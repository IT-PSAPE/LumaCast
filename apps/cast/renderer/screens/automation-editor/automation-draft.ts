// The editor's working copy of an automation's steps. The tree is the saved one
// with each cue opened up, so an edit stays in the draft until it is saved and
// never reaches a cue that another automation shares.
import {
  cueIdsInSteps,
  isSourceTarget,
  mapSteps,
  type AutomationStep,
  type Cue,
  type CueFailurePolicy,
  type CueKind,
  type CuePayload,
  type CueStep,
  type DecisionPath,
  type LifecycleAction,
  type LifecycleTarget,
  type SavedStreamOutput,
  type StreamSceneTarget,
  type StreamSourceTarget,
  type TimeCondition,
} from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';

export interface CueDraft {
  cueKind: CueKind;
  payload: CuePayload;
  failurePolicy: CueFailurePolicy;
}
export type DraftStep = AutomationStep<CueDraft>;
export type DraftCueStep = CueStep<CueDraft>;
export type DraftPath = DecisionPath<CueDraft>;

export function draftSteps(steps: readonly AutomationStep[], cuesById: ReadonlyMap<Id, Cue>): DraftStep[] {
  return mapSteps<{ cueId: Id }, CueDraft>(steps, (step) => {
    if (step.kind !== 'cue') return step;
    if (!('cueId' in step)) return step;
    const cue = cuesById.get(step.cueId);
    return cue ? { id: step.id, kind: 'cue', cueKind: cue.kind, payload: cue.payload, failurePolicy: cue.failurePolicy } : null;
  });
}

/** The steps as they are saved. A cue that still needs its target is left out until it has one. */
export async function savedSteps(steps: readonly DraftStep[], ensureCue: (cue: { kind: CueKind; payload: CuePayload; failurePolicy: CueFailurePolicy }) => Promise<Cue>): Promise<AutomationStep[]> {
  const cueIds = new Map<Id, Id>();
  const cues: DraftCueStep[] = [];
  mapSteps<CueDraft>(steps, (step) => {
    if (step.kind === 'cue') cues.push(step);
    return step;
  });
  for (const step of cues) {
    if (!hasCompletePayload(step.cueKind, step.payload)) continue;
    const cue = await ensureCue({ kind: step.cueKind, payload: step.payload, failurePolicy: step.failurePolicy });
    cueIds.set(step.id, cue.id);
  }
  return mapSteps<CueDraft, { cueId: Id }>(steps, (step) => {
    if (step.kind !== 'cue') return step;
    const cueId = cueIds.get(step.id);
    return cueId ? { id: step.id, kind: 'cue', cueId } : null;
  });
}

export function sameSteps<C>(a: readonly AutomationStep<C>[], b: readonly AutomationStep<C>[]): boolean {
  return canonical(a) === canonical(b);
}

// Property order differs between a cue from the store and one edited here.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => (
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
      : entry
  ));
}

/** Whether every cue the saved steps point at has loaded, so a draft made from them is complete. */
export function hasEveryCue(steps: readonly AutomationStep[], cuesById: ReadonlyMap<Id, Cue>): boolean {
  return cueIdsInSteps(steps).every((id) => cuesById.has(id));
}

/** A cue can be saved once its target is chosen. Kinds without a target are complete straight away. */
export function hasCompletePayload(kind: CueKind, payload: CuePayload): boolean {
  const filled = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
  switch (kind) {
    case 'overlay.activate':
    case 'overlay.clear':
      return filled((payload as { overlayId?: Id }).overlayId);
    case 'mediaLayer.set':
    case 'video.arm':
    case 'audio.arm':
      return filled((payload as { assetId?: Id }).assetId);
    case 'stage.set':
      return filled((payload as { stageId?: Id }).stageId);
    case 'layer.clear':
      return filled((payload as { layer?: string }).layer);
    case 'slide.show':
      return filled((payload as { slideId?: Id }).slideId);
    case 'timer.start':
    case 'timer.pause':
    case 'timer.reset':
      return filled((payload as { timerId?: Id }).timerId);
    case 'scene.show':
      return filled((payload as Partial<StreamSceneTarget>).sceneId) && filled((payload as Partial<StreamSceneTarget>).name);
    case 'source.show':
    case 'source.hide':
    case 'source.mute':
    case 'source.unmute':
      return isSourceTarget(payload as Partial<StreamSourceTarget>);
    case 'output.start':
    case 'output.stop':
      return filled((payload as { output?: SavedStreamOutput }).output);
    case 'flow.lifecycle': {
      const { action, target } = payload as { action?: LifecycleAction; target?: LifecycleTarget };
      return (action === 'cancel' || action === 'revert') && filled(target);
    }
    default:
      return true;
  }
}

/** What a new cue starts with. A cue that needs a target starts without one, so nothing plays that was not chosen. */
export function emptyPayload(kind: CueKind): CuePayload {
  if (kind === 'layer.clear') return { layer: 'media' };
  if (kind === 'flow.lifecycle') return { action: 'cancel', target: '*' };
  return {};
}

export const DEFAULT_WAIT_MS = 1000;
export const FIRST_PATH: TimeCondition = { kind: 'before', time: '11:00' };

/** A new path picks up where the last one leaves off, six hours on. */
export function nextPathCondition(paths: readonly DraftPath[]): TimeCondition {
  const last = paths.at(-1)?.when;
  if (!last) return FIRST_PATH;
  const [hours, minutes] = (last.kind === 'between' ? last.to : last.time).split(':').map(Number);
  return { kind: 'before', time: hours >= 18 ? '23:59' : `${String(hours + 6).padStart(2, '0')}:${String(minutes).padStart(2, '0')}` };
}
