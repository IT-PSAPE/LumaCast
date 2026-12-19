import type { AppMenuState } from '@lumacast/commands';
import { type ItemRef, type ItemType, type ThemeOwnerType } from '@lumacast/composition';
import { type CodecContext, CodecError } from '@lumacast/protocol';

export const ITEM_TYPES = ['presentation', 'lyric'] as const satisfies readonly ItemType[];
export const THEME_OWNER_TYPES = ['presentation', 'lyric', 'overlay'] as const satisfies readonly ThemeOwnerType[];

export function childContext(context: CodecContext, field: string): CodecContext {
  return { ...context, path: context.path ? `${context.path}.${field}` : field };
}

// #219 item-model refactor: `ItemRef` (decision D1's typed `{ type, id }`
// reference) crosses the wire on `applyThemeToItem`, `detachThemeFromItem`,
// and `addItemToPlaylist`, but is structural rather than a named RPC input
// type in @lumacast/protocol's rpc-inputs.ts — so unlike every other
// structured argument in this file, its codec lives here rather than being
// imported from `@lumacast/protocol`.
export function decodeItemRef(value: unknown, context: CodecContext): ItemRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CodecError(context, `must be an object, got ${value === null ? 'null' : typeof value}`);
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'type' && key !== 'id') throw new CodecError(childContext(context, key), 'unknown field');
  }
  const { type } = record;
  if (typeof type !== 'string' || !(ITEM_TYPES as readonly string[]).includes(type)) {
    throw new CodecError(childContext(context, 'type'), `must be one of [${ITEM_TYPES.join(', ')}], got ${JSON.stringify(type)}`);
  }
  const { id } = record;
  if (typeof id !== 'string') {
    throw new CodecError(childContext(context, 'id'), `must be a string, got ${JSON.stringify(id)}`);
  }
  return { type: type as ItemType, id };
}

const WORKBENCH_MODES = ['show', 'stream', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings'] as const satisfies readonly AppMenuState['workbenchMode'][];
const SLIDE_BROWSER_MODES = ['grid', 'list'] as const satisfies readonly AppMenuState['slideBrowserMode'][];
const APP_MENU_BOOLEAN_KEYS = [
  'hasCurrentPlaylist', 'hasCurrentItem', 'hasCurrentSlide', 'hasMultipleSlides', 'hasEditableSelection',
  'canUndo', 'canRedo', 'canCut', 'canCopy', 'canPaste', 'hasEditableFocus', 'canDuplicate', 'canDelete',
  'canClearSelection', 'canTakeSlide', 'canGoToPreviousSlide', 'canGoToNextSlide', 'canExportWorkspace',
  'audienceOutputEnabled', 'hasStageOutput', 'stageOutputEnabled',
  'canExportCurrentItem', 'canSave', 'canCreateStreamScene', 'canCreateStreamPlaylist', 'canSelectAll', 'hasBlockingOverlay',
] as const satisfies readonly (keyof AppMenuState)[];

/** Strict decode of the renderer's menu state: enums and booleans only, unknown keys dropped. */
export function decodeAppMenuState(value: unknown, context: CodecContext): AppMenuState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CodecError(context, `must be an object, got ${value === null ? 'null' : typeof value}`);
  }
  const record = value as Record<string, unknown>;
  const { workbenchMode, slideBrowserMode } = record;
  if (typeof workbenchMode !== 'string' || !(WORKBENCH_MODES as readonly string[]).includes(workbenchMode)) {
    throw new CodecError(childContext(context, 'workbenchMode'), `must be one of [${WORKBENCH_MODES.join(', ')}]`);
  }
  if (typeof slideBrowserMode !== 'string' || !(SLIDE_BROWSER_MODES as readonly string[]).includes(slideBrowserMode)) {
    throw new CodecError(childContext(context, 'slideBrowserMode'), `must be one of [${SLIDE_BROWSER_MODES.join(', ')}]`);
  }
  const state = {
    workbenchMode: workbenchMode as AppMenuState['workbenchMode'],
    slideBrowserMode: slideBrowserMode as AppMenuState['slideBrowserMode'],
  } as AppMenuState;
  for (const key of APP_MENU_BOOLEAN_KEYS) {
    const flag = record[key];
    if (typeof flag !== 'boolean') throw new CodecError(childContext(context, key), `must be a boolean, got ${typeof flag}`);
    state[key] = flag;
  }
  for (const key of ['undoLabel', 'redoLabel'] as const) {
    const label = record[key];
    if (label !== null && (typeof label !== 'string' || label.length > 200)) {
      throw new CodecError(childContext(context, key), 'must be a string of at most 200 characters or null');
    }
    state[key] = label;
  }
  return state;
}

export const MAX_NDI_FRAME_DIMENSION = 16_384;
const MAX_NDI_AUDIO_CHANNELS = 32;
const MAX_NDI_AUDIO_SAMPLES_PER_CHANNEL = 1 << 20;

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** Throws unless `width`/`height` are sane positive integers for a video frame. */
export function assertNdiFrameDimensions(width: unknown, height: unknown): void {
  if (!isIntInRange(width, 1, MAX_NDI_FRAME_DIMENSION) || !isIntInRange(height, 1, MAX_NDI_FRAME_DIMENSION)) {
    throw new Error('NDI frame dimensions must be positive integers within bounds');
  }
}

/** Throws unless the audio shape is sane and the buffer holds the declared float32 samples. */
export function assertNdiAudioShape(sampleRate: unknown, channels: unknown, samplesPerChannel: unknown, byteLength: number): void {
  if (
    !isIntInRange(sampleRate, 8_000, 384_000)
    || !isIntInRange(channels, 1, MAX_NDI_AUDIO_CHANNELS)
    || !isIntInRange(samplesPerChannel, 0, MAX_NDI_AUDIO_SAMPLES_PER_CHANNEL)
  ) {
    throw new Error('NDI audio shape is out of bounds');
  }
  if (byteLength % 4 !== 0 || byteLength < channels * samplesPerChannel * 4) {
    throw new Error('NDI audio buffer is smaller than its declared shape');
  }
}
