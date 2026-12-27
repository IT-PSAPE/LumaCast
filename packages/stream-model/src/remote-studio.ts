// What a machine that is not running the studio can see and ask of the one that is. A deliberate summary: device ids,
// paths, URLs and stream keys stay on the host. Values are absolute, so a repeated command does nothing new.

export type RemoteStudioView = 'program' | 'preview';

export interface RemoteStudioSource {
  id: string;
  name: string;
  kind: string;
  visible: boolean;
  /** Nesting inside groups; 0 at the top. */
  depth: number;
}

export interface RemoteStudioScene {
  id: string;
  name: string;
  /** Front to back, as the sources dock lists them. */
  sources: RemoteStudioSource[];
}

export interface RemoteStudioMixerInput {
  sourceId: string;
  name: string;
  volume: number;
  muted: boolean;
}

/** Where Stream can send its Program picture, plus the two files it can write. */
export const REMOTE_CHANNEL_IDS = ['youtube', 'zoom', 'recording', 'replay'] as const;
export type RemoteChannelId = (typeof REMOTE_CHANNEL_IDS)[number];

export interface RemoteStudioChannel {
  id: RemoteChannelId;
  name: string;
  state: 'off' | 'starting' | 'on' | 'paused' | 'error';
  message: string | null;
  /** Wall clock on the host. */
  startedAtMs: number | null;
  /** False when the host still has to set it up on its own screen. */
  canStart: boolean;
  /** Replay only: whether there is footage to save yet. */
  canSave?: boolean;
}

export interface RemoteStudioState {
  /** Increases with every change; an older one is ignored. */
  revision: number;
  studioMode: boolean;
  previewSceneId: string;
  programSceneId: string;
  scenes: RemoteStudioScene[];
  transition: { type: string; color: string; durationMs: number; active: boolean; types: string[] };
  canTransition: boolean;
  mixer: RemoteStudioMixerInput[];
  channels: RemoteStudioChannel[];
}

export type RemoteStudioCommand =
  | { type: 'chooseScene'; sceneId: string }
  | { type: 'transition'; sceneId: string }
  | { type: 'setTransition'; transitionType: string; color: string; durationMs: number }
  | { type: 'setStudioMode'; enabled: boolean }
  | { type: 'setSourceVisible'; sceneId: string; sourceId: string; visible: boolean }
  | { type: 'setMixer'; sourceId: string; volume?: number; muted?: boolean }
  | { type: 'startChannel'; channelId: RemoteChannelId }
  | { type: 'stopChannel'; channelId: RemoteChannelId }
  | { type: 'saveReplay' };

type Shape = Record<string, unknown>;

const isShape = (value: unknown): value is Shape => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = 512): value is string => typeof value === 'string' && value.length <= max;
const isId = (value: unknown): value is string => isText(value, 256) && value.length > 0;
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isNumber = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && value >= min && value <= max;
const isListOf = (value: unknown, max: number, item: (entry: Shape) => boolean): boolean => (
  Array.isArray(value) && value.length <= max && value.every((entry) => isShape(entry) && item(entry))
);
const isChannelId = (value: unknown): value is RemoteChannelId => (REMOTE_CHANNEL_IDS as readonly unknown[]).includes(value);
const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** The highest fader position the mixer allows. */
export const REMOTE_MIXER_MAX_VOLUME = 2;

/** Returns null for anything this version does not understand. */
export function parseRemoteStudioCommand(value: unknown): RemoteStudioCommand | null {
  if (!isShape(value)) return null;
  const { type, sceneId, sourceId, channelId } = value;
  switch (type) {
    case 'chooseScene':
    case 'transition':
      return isId(sceneId) ? { type, sceneId } : null;
    case 'setTransition':
      return isText(value.transitionType, 64) && isColor(value.color) && isNumber(value.durationMs, 0, 60_000)
        ? { type, transitionType: value.transitionType, color: value.color, durationMs: value.durationMs } : null;
    case 'setStudioMode':
      return isFlag(value.enabled) ? { type, enabled: value.enabled } : null;
    case 'setSourceVisible':
      return isId(sceneId) && isId(sourceId) && isFlag(value.visible) ? { type, sceneId, sourceId, visible: value.visible } : null;
    case 'setMixer': {
      const { volume, muted } = value;
      if (!isId(sourceId) || (volume === undefined && muted === undefined)) return null;
      if (volume !== undefined && !isNumber(volume, 0, REMOTE_MIXER_MAX_VOLUME)) return null;
      if (muted !== undefined && !isFlag(muted)) return null;
      return { type, sourceId, ...(volume === undefined ? {} : { volume }), ...(muted === undefined ? {} : { muted }) };
    }
    case 'startChannel':
    case 'stopChannel':
      return isChannelId(channelId) ? { type, channelId } : null;
    case 'saveReplay':
      return { type };
    default:
      return null;
  }
}

/** Returns null when a host sends something this version cannot show. Channels only another version has are left out. */
export function parseRemoteStudioState(value: unknown): RemoteStudioState | null {
  if (!isShape(value) || !isShape(value.transition)) return null;
  const { transition } = value;
  const valid = isNumber(value.revision, 0, Number.MAX_SAFE_INTEGER)
    && isFlag(value.studioMode) && isFlag(value.canTransition) && isText(value.previewSceneId) && isText(value.programSceneId)
    && isText(transition.type, 64) && isColor(transition.color) && isNumber(transition.durationMs, 0, 60_000) && isFlag(transition.active)
    && Array.isArray(transition.types) && transition.types.length <= 64 && transition.types.every((type) => isText(type, 64))
    && isListOf(value.scenes, 1000, (scene) => isId(scene.id) && isText(scene.name)
      && isListOf(scene.sources, 1000, (source) => isId(source.id) && isText(source.name) && isText(source.kind, 64)
        && isFlag(source.visible) && isNumber(source.depth, 0, 64)))
    && isListOf(value.mixer, 1000, (input) => isId(input.sourceId) && isText(input.name)
      && isNumber(input.volume, 0, REMOTE_MIXER_MAX_VOLUME) && isFlag(input.muted))
    && isListOf(value.channels, 64, (channel) => isId(channel.id) && isText(channel.name)
      && ['off', 'starting', 'on', 'paused', 'error'].includes(channel.state as string)
      && (channel.message === null || isText(channel.message, 2000))
      && (channel.startedAtMs === null || isNumber(channel.startedAtMs, 0, Number.MAX_SAFE_INTEGER)) && isFlag(channel.canStart)
      && (channel.canSave === undefined || isFlag(channel.canSave)));
  if (!valid) return null;
  const state = value as unknown as RemoteStudioState;
  return { ...state, channels: state.channels.filter(({ id }) => isChannelId(id)) };
}
