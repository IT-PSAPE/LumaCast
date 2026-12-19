// Domain primitives (#153, split from app/core/types.ts): the automation
// family — cues, automations and their steps, and trigger bindings. Mutation input shapes
// (CueCreateInput and friends) are application contracts, not domain
// primitives, and stay in app/core/types.ts pending #154.
import type { Id } from '@lumacast/kernel';

export type CueFailurePolicy = 'continue' | 'abort';
export type CueClearLayer = 'media' | 'video' | 'content' | 'overlay';
export type CueKind =
  | 'overlay.activate'
  | 'overlay.clear'
  | 'overlay.clearAll'
  | 'mediaLayer.set'
  | 'video.arm'
  | 'video.clear'
  | 'audio.arm'
  | 'audio.clear'
  | 'stage.set'
  | 'stage.clear'
  | 'layer.clear'
  | 'layer.clearAll'
  | 'flow.lifecycle';
export type TriggerType = 'slide.take' | 'slide.activate' | 'slide.exit' | 'app.startup';
export type TriggerBindingTargetType = 'cue' | 'automation';

/** Level an automation's lifetime is bound to. The concrete context is captured from the trigger. */
export type ScopeLevel = 'global' | 'item' | 'slide';
/** What happens to an automation run when its bound scope context stops being live. */
export type OnScopeExit = 'cancel' | 'revert' | 'none';
/** Lifecycle action a `flow.lifecycle` cue performs against targeted runs. */
export type LifecycleAction = 'cancel' | 'revert';
/** `'*'` targets all active runs; an Id targets every running instance of that automation. */
export type LifecycleTarget = Id | '*';

export type CuePayload =
  | { overlayId: Id }
  | { assetId: Id }
  | { stageId: Id }
  | { layer: CueClearLayer }
  | { action: LifecycleAction; target: LifecycleTarget }
  | Record<string, never>;

export interface Cue {
  id: Id;
  kind: CueKind;
  payload: CuePayload;
  failurePolicy: CueFailurePolicy;
  createdAt: string;
  updatedAt: string;
}

/** A local time of day on a 24-hour clock, `HH:mm`. */
export type ClockTime = string;

/** What sends a run down a Decision path. Time of day is the only check there is. */
export type TimeCondition =
  | { kind: 'before'; time: ClockTime }
  /** At this time or later, until midnight. */
  | { kind: 'after'; time: ClockTime }
  /** From is included and to is not. Passes midnight when `to` is earlier than `from`. */
  | { kind: 'between'; from: ClockTime; to: ClockTime }
  /** During this one minute. */
  | { kind: 'at'; time: ClockTime };

/** How a stored step points at its shared Cue. The editor swaps this for an unsaved cue draft. */
export interface CueRef {
  cueId: Id;
}

export type CueStep<C = CueRef> = { id: Id; kind: 'cue' } & C;
/** Pauses the list it is in, and nothing else. */
export interface WaitStep {
  id: Id;
  kind: 'wait';
  durationMs: number;
}
export interface ParallelBranch<C = CueRef> {
  id: Id;
  steps: AutomationStep<C>[];
}
/** Starts every branch together and waits for all of them. */
export interface ParallelStep<C = CueRef> {
  id: Id;
  kind: 'parallel';
  branches: ParallelBranch<C>[];
}
export interface DecisionPath<C = CueRef> {
  id: Id;
  when: TimeCondition;
  steps: AutomationStep<C>[];
}
/** Follows exactly one path: the first whose condition holds, or `otherwise`. */
export interface DecisionStep<C = CueRef> {
  id: Id;
  kind: 'decision';
  paths: DecisionPath<C>[];
  otherwise: AutomationStep<C>[];
}
export type AutomationStep<C = CueRef> = CueStep<C> | WaitStep | ParallelStep<C> | DecisionStep<C>;

export interface Automation {
  id: Id;
  name: string;
  description: string;
  steps: AutomationStep[];
  /**
   * Position in the automation list panel, dense and 0-based. Added with the v28
   * `list-order-index` migration; before that automations were only ever ordered
   * by `updatedAt` descending.
   */
  order: number;
  scopeLevel: ScopeLevel;
  onScopeExit: OnScopeExit;
  loopEnabled: boolean;
  /** null = loop until scope exit / cancel; a number caps the iterations. */
  loopCount: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TriggerBinding {
  id: Id;
  triggerType: TriggerType;
  sourceId: Id | null;
  targetType: TriggerBindingTargetType;
  targetId: Id;
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}
