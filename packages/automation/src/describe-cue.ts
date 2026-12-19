import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay, Stage } from '@lumacast/composition';
import type { Cue, CueClearLayer, CueKind, LifecycleAction, LifecycleTarget } from './model';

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
};

/** A cue on two lines: what it does, and to what. `needsTarget` when that is not chosen or no longer exists. */
export function describeCueLines(cue: DescribedCue, context: DescribeCueContext): { action: string; target: string; needsTarget: boolean } {
  const cleared = CLEARED[cue.kind];
  if (cleared) return { action: 'Clear', target: cleared, needsTarget: false };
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
    default:
      return null;
  }
}

function findName(list: Array<{ id: Id; name: string }>, id: Id | undefined): string | null {
  if (!id) return null;
  return list.find((item) => item.id === id)?.name ?? null;
}
