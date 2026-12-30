import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay, Stage } from '@lumacast/composition';
import type { Cue, CueClearLayer, CueKind, LifecycleAction, LifecycleTarget, SavedStreamOutput, StreamSceneTarget, StreamSourceTarget, TriggerType } from './model';
import { findNamed } from './trigger-watch';

export const CUE_KIND_LABELS: Record<CueKind, string> = {
  'overlay.activate': 'Activate overlay',
  'overlay.clear': 'Clear overlay',
  'overlay.clearAll': 'Clear all overlays',
  'mediaLayer.set': 'Set media layer',
  'video.arm': 'Arm video',
  'video.clear': 'Clear video',
  'audio.arm': 'Arm audio',
  'audio.clear': 'Clear audio',
  'stage.set': 'Set stage',
  'stage.clear': 'Clear stage',
  'layer.clear': 'Clear layer',
  'layer.clearAll': 'Clear all layers',
  'flow.lifecycle': 'Lifecycle control',
  'slide.next': 'Next slide',
  'slide.previous': 'Previous slide',
  'slide.show': 'Go to slide',
  'timer.start': 'Start timer',
  'timer.pause': 'Pause timer',
  'timer.reset': 'Reset timer',
  'scene.show': 'Go to scene',
  'source.show': 'Show source',
  'source.hide': 'Hide source',
  'source.mute': 'Mute source',
  'source.unmute': 'Unmute source',
  'output.start': 'Start stream or recording',
  'output.stop': 'Stop stream or recording',
  'replay.save': 'Save replay',
};

export const TRIGGER_TYPE_LABELS: Record<TriggerType, string> = {
  'slide.activate': 'Slide is activated',
  'slide.take': 'Slide is taken',
  'slide.exit': 'Slide is exited',
  'item.live': 'Item goes live',
  'item.exit': 'Item is exited',
  'overlay.shown': 'Overlay is shown',
  'overlay.hidden': 'Overlay is hidden',
  'media.started': 'Media starts playing',
  'media.ended': 'Media plays to the end',
  'clock.time': 'Clock reaches a time',
  'timer.started': 'Timer starts',
  'timer.reached': 'Timer reaches a time',
  'timer.ended': 'Timer ends',
  'scene.live': 'Scene goes on Program',
  'output.started': 'Stream or recording starts',
  'output.stopped': 'Stream or recording stops',
  'output.failed': 'Stream or recording fails',
  'app.startup': 'LumaCast starts',
  'page.opened': 'Page is opened',
};

/** The names Stream shows for its outputs, and those it used to have. */
export const STREAM_OUTPUT_LABELS: Record<SavedStreamOutput, string> = {
  youtube: 'YouTube',
  zoom: 'Zoom',
  custom: 'Custom server',
  recording: 'Recording',
  replay: 'Replay buffer',
  ndi: 'NDI',
};

const LIFECYCLE_ACTION_LABELS: Record<LifecycleAction, string> = {
  cancel: 'Cancel',
  revert: 'Revert',
};

export interface DescribeCueContext {
  overlays: Pick<Overlay, 'id' | 'name'>[];
  stages: Pick<Stage, 'id' | 'name'>[];
  mediaAssets: Pick<MediaAsset, 'id' | 'name' | 'type'>[];
  automations?: Array<{ id: Id; name: string }>;
  timers?: Array<{ id: Id; name: string }>;
  /** "Built to Last · Slide 3", or null when the slide is gone. */
  slideName?: (slideId: Id) => string | null;
  /** Null until Stream's scenes are known. A cue is then described by the names it was made with. */
  scenes?: readonly StreamSceneChoice[] | null;
}

/** A Stream scene and everything in it, for choosing from. */
export interface StreamSceneChoice {
  id: Id;
  name: string;
  /** `audio` when the source can be heard, so it can be muted. */
  sources: readonly { id: Id; name: string; audio?: boolean }[];
}

/** What a cue does, without its identity: an unsaved cue can be described too. */
export type DescribedCue = Pick<Cue, 'kind' | 'payload'>;

// Build a human-readable label for a cue. Cues have no stored name — the
// kind + payload IS the identity, so this derivation is what the user sees
// throughout the automation editor, slide menu, and bindings list.
export function describeCue(cue: DescribedCue | undefined, context: DescribeCueContext): string {
  if (!cue) return 'Unknown cue';
  const kindLabel = CUE_KIND_LABELS[cue.kind];
  const target = describeTarget(cue, context);
  return target ? `${kindLabel} → ${target}` : kindLabel;
}

/** Cues with nothing to choose that do not clear anything. */
const WHOLE: Partial<Record<CueKind, { action: string; target: string }>> = {
  'slide.next': { action: 'Go to', target: 'Next slide' },
  'slide.previous': { action: 'Go to', target: 'Previous slide' },
  'replay.save': { action: 'Save', target: 'Replay' },
};

const CLEARED: Partial<Record<CueKind, string>> = {
  'overlay.clearAll': 'All overlays',
  'video.clear': 'Video',
  'audio.clear': 'Audio',
  'stage.clear': 'Stage',
  'layer.clearAll': 'All layers',
};

/** What a cue still needs, worded as the thing to do. Kinds without a target have none. */
export const CUE_TARGET_PROMPTS: Partial<Record<CueKind, string>> = {
  'overlay.activate': 'Choose an overlay',
  'overlay.clear': 'Choose an overlay',
  'mediaLayer.set': 'Choose an image or video',
  'video.arm': 'Choose a video',
  'audio.arm': 'Choose audio',
  'stage.set': 'Choose a stage',
  'slide.show': 'Choose a slide',
  'timer.start': 'Choose a timer',
  'timer.pause': 'Choose a timer',
  'timer.reset': 'Choose a timer',
  'scene.show': 'Choose a scene',
  'source.show': 'Choose a source',
  'source.hide': 'Choose a source',
  'source.mute': 'Choose a source',
  'source.unmute': 'Choose a source',
  'output.start': 'Choose where to',
  'output.stop': 'Choose which one',
};

/** A cue on two lines: what it does, and to what. `needsTarget` when that is not chosen or no longer exists. */
export function describeCueLines(cue: DescribedCue, context: DescribeCueContext): { action: string; target: string; needsTarget: boolean } {
  const cleared = CLEARED[cue.kind];
  if (cleared) return { action: 'Clear', target: cleared, needsTarget: false };
  const whole = WHOLE[cue.kind];
  if (whole) return { ...whole, needsTarget: false };
  if (cue.kind === 'flow.lifecycle') {
    const { action = 'cancel', target = '*' } = cue.payload as { action?: LifecycleAction; target?: LifecycleTarget };
    const name = target === '*' ? 'All active automations' : findName(context.automations ?? [], target);
    return { action: LIFECYCLE_ACTION_LABELS[action], target: name ?? 'Choose an automation', needsTarget: name === null };
  }
  const target = describeTarget(cue, context);
  const prompt = CUE_TARGET_PROMPTS[cue.kind];
  if (target === null) return { action: CUE_KIND_LABELS[cue.kind], target: prompt ?? '', needsTarget: prompt !== undefined };
  return { action: CUE_KIND_LABELS[cue.kind], target: cue.kind === 'layer.clear' ? target.charAt(0).toUpperCase() + target.slice(1) : target, needsTarget: false };
}

function describeTarget(cue: DescribedCue, context: DescribeCueContext): string | null {
  switch (cue.kind) {
    case 'overlay.activate':
    case 'overlay.clear': {
      const id = (cue.payload as { overlayId?: Id }).overlayId;
      return findName(context.overlays, id);
    }
    case 'mediaLayer.set':
    case 'video.arm':
    case 'audio.arm': {
      const id = (cue.payload as { assetId?: Id }).assetId;
      return findName(context.mediaAssets, id);
    }
    case 'stage.set': {
      const id = (cue.payload as { stageId?: Id }).stageId;
      return findName(context.stages, id);
    }
    case 'layer.clear': {
      const layer = (cue.payload as { layer?: CueClearLayer }).layer;
      return layer ?? null;
    }
    case 'flow.lifecycle': {
      const { action, target } = cue.payload as { action?: LifecycleAction; target?: LifecycleTarget };
      if (!action) return null;
      const actionLabel = LIFECYCLE_ACTION_LABELS[action];
      if (target === '*') return `${actionLabel} all active`;
      const automationName = target ? findName(context.automations ?? [], target) : null;
      return `${actionLabel} ${automationName ?? 'automation'}`;
    }
    case 'slide.show': {
      const id = (cue.payload as { slideId?: Id }).slideId;
      return (id && context.slideName?.(id)) ?? null;
    }
    case 'timer.start':
    case 'timer.pause':
    case 'timer.reset':
      return findName(context.timers ?? [], (cue.payload as { timerId?: Id }).timerId);
    case 'scene.show': {
      const { sceneId, name } = cue.payload as Partial<StreamSceneTarget>;
      if (!sceneId || !name) return null;
      return context.scenes ? findNamed(context.scenes, sceneId, name)?.name ?? null : name;
    }
    case 'source.show':
    case 'source.hide':
    case 'source.mute':
    case 'source.unmute': {
      const target = cue.payload as Partial<StreamSourceTarget>;
      if (!isSourceTarget(target)) return null;
      const found = context.scenes ? findSource(context.scenes, target) : { scene: { name: target.sceneName }, source: { name: target.name } };
      return found && `${found.source.name} · ${found.scene.name}`;
    }
    case 'output.start':
    case 'output.stop': {
      const output = (cue.payload as { output?: SavedStreamOutput }).output;
      return output ? STREAM_OUTPUT_LABELS[output] : null;
    }
    default:
      return null;
  }
}

export function isSourceTarget(target: Partial<StreamSourceTarget>): target is StreamSourceTarget {
  return Boolean(target.sourceId && target.sceneId && target.name && target.sceneName);
}

/** The scene and source a cue means: the ones it was made with, or on another computer the ones with their names. */
export function findSource<T extends StreamSceneChoice>(scenes: readonly T[], target: StreamSourceTarget): { scene: T; source: T['sources'][number] } | null {
  const scene = findNamed(scenes, target.sceneId, target.sceneName);
  const source = scene && findNamed(scene.sources, target.sourceId, target.name);
  return scene && source ? { scene, source } : null;
}

function findName(list: Array<{ id: Id; name: string }>, id: Id | undefined): string | null {
  if (!id) return null;
  return list.find((item) => item.id === id)?.name ?? null;
}
