// Domain primitives (#153, split from app/core/types.ts): the automation
// family — cues, automations and their steps, and trigger bindings. Mutation input shapes
// (CueCreateInput and friends) are application contracts, not domain
// primitives, and stay in app/core/types.ts pending #154.
import type { Id } from '@lumacast/kernel';

export type CueFailurePolicy = 'continue' | 'abort';
export type CueClearLayer = 'media' | 'video' | 'content' | 'overlay';
/** Every kind of cue, in the order pickers list them. Validation everywhere reads this list. */
export const CUE_KINDS = [
  'overlay.activate',
  'mediaLayer.set',
  'video.arm',
  'audio.arm',
  'stage.set',
  'slide.next',
  'slide.previous',
  'slide.show',
  'overlay.clear',
  'overlay.clearAll',
  'video.clear',
  'audio.clear',
  'stage.clear',
  'layer.clear',
  'layer.clearAll',
  'timer.start',
  'timer.pause',
  'timer.reset',
  'scene.show',
  'source.show',
  'source.hide',
  'source.mute',
  'source.unmute',
  'output.start',
  'output.stop',
  'replay.save',
  'flow.lifecycle',
] as const;
export type CueKind = (typeof CUE_KINDS)[number];

/** Triggers that come from one slide. Only these travel with it in an exported file. */
export const SLIDE_TRIGGER_TYPES = ['slide.activate', 'slide.take', 'slide.exit'] as const;
export type SlideTriggerType = (typeof SLIDE_TRIGGER_TYPES)[number];
/** Every kind of trigger, in the order pickers list them. Validation everywhere reads this list. */
export const TRIGGER_TYPES = [
  ...SLIDE_TRIGGER_TYPES,
  'item.live',
  'item.exit',
  'media.started',
  'media.ended',
  'overlay.shown',
  'overlay.hidden',
  'clock.time',
  'timer.started',
  'timer.ended',
  'timer.reached',
  'output.started',
  'output.stopped',
  'output.failed',
  'scene.live',
  'app.startup',
  'page.opened',
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/** Where Stream can send its Program picture, plus the two files it can write. */
export const STREAM_OUTPUTS = ['youtube', 'zoom', 'recording', 'replay'] as const;
export type StreamOutput = (typeof STREAM_OUTPUTS)[number];
/** Stream had these up to LumaCast 0.6.0. A cue or trigger saved with one still opens, but the output is gone. */
export const FORMER_STREAM_OUTPUTS = ['custom', 'ndi'] as const;
export type SavedStreamOutput = StreamOutput | (typeof FORMER_STREAM_OUTPUTS)[number];
export const isStreamOutput = (value: unknown): value is StreamOutput => (STREAM_OUTPUTS as readonly unknown[]).includes(value);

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
  | { slideId: Id }
  | { timerId: Id }
  | { output: SavedStreamOutput }
  | StreamSceneTarget
  | StreamSourceTarget
  | Record<string, never>;

/** Stream keeps its scenes per computer, so a scene is also known by name: another computer can have the same one under another id. */
export interface StreamSceneTarget {
  sceneId: Id;
  name: string;
}
export interface StreamSourceTarget extends StreamSceneTarget {
  sourceId: Id;
  /** `name` is the source's here. */
  sceneName: string;
}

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
  /** What the trigger watches: a slide, item, timer, scene… Null when there is only one of it. */
  sourceId: Id | null;
  targetType: TriggerBindingTargetType;
  targetId: Id;
  /** Read through `trigger-settings.ts`. */
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}
