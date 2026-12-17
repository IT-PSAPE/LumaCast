import { LAYER_MEDIA_NODE_ID, LAYER_VIDEO_NODE_ID, type RenderNode, type RenderScene } from '@lumacast/composition';
import { isNdiOutputName, type NdiOutputName } from '@lumacast/protocol';
import type { OutputDisplay } from '../../runtime/cast-gateway';

/** The feeds a channel can carry: Show's three and Stream's two. */
export const OUTPUT_INPUTS = ['show-program', 'show-preview', 'show-stage', 'stream-program', 'stream-preview'] as const;
export type OutputInput = (typeof OUTPUT_INPUTS)[number];

/** The parts of Show's Program a channel can leave out. */
export const OUTPUT_LAYERS = ['video', 'media', 'slide', 'overlays'] as const;
export type OutputLayer = (typeof OUTPUT_LAYERS)[number];

export type OutputDestination =
  /** The sender's name and alpha live with the NDI configuration in main, under this sender. */
  | { kind: 'ndi'; sender: NdiOutputName }
  /** The name is kept so an unplugged display can still be named, and found again under a new id. */
  | { kind: 'display'; displayId: string | null; displayName: string | null }
  /** Offered in Stream as a source. */
  | { kind: 'stream' };
export type OutputDestinationKind = OutputDestination['kind'];

export interface OutputChannel {
  id: string;
  name: string;
  input: OutputInput;
  hiddenLayers: readonly OutputLayer[];
  destination: OutputDestination;
  /** Turns the channel on when LumaCast opens. */
  autoStart: boolean;
}

// A new installation has these two. Audience is always there, and first: it is the one with a toolbar button.
export const AUDIENCE_CHANNEL_ID = 'audience';
export const STAGE_CHANNEL_ID = 'stage';
const BUILT_IN_SENDERS: Readonly<Record<string, NdiOutputName>> = { [AUDIENCE_CHANNEL_ID]: 'audience', [STAGE_CHANNEL_ID]: 'stage' };
const ADDED_CHANNEL_SENDERS: readonly NdiOutputName[] = ['aux-1', 'aux-2'];

export const DEFAULT_OUTPUT_CHANNELS: readonly OutputChannel[] = [
  { id: AUDIENCE_CHANNEL_ID, name: 'Audience', input: 'show-program', hiddenLayers: [], destination: { kind: 'ndi', sender: 'audience' }, autoStart: false },
  { id: STAGE_CHANNEL_ID, name: 'Stage', input: 'show-stage', hiddenLayers: [], destination: { kind: 'ndi', sender: 'stage' }, autoStart: false },
];

export const MAX_OUTPUT_CHANNELS = 12;
const MAX_CHANNEL_NAME_LENGTH = 60;

/** There is always at least one output, so this one cannot be removed. */
export function isRequiredChannel(id: string): boolean {
  return id === AUDIENCE_CHANNEL_ID;
}

export function isStreamInput(input: OutputInput): boolean {
  return input === 'stream-program' || input === 'stream-preview';
}

/** Show's frames reach NDI through main; every other route is drawn in this window. */
export function usesNativeNdi(channel: OutputChannel): channel is OutputChannel & { destination: { kind: 'ndi'; sender: NdiOutputName } } {
  return channel.destination.kind === 'ndi' && !isStreamInput(channel.input);
}

/** Stream cannot be fed to itself, and its NDI sender carries Program only. */
export function destinationsFor(input: OutputInput): readonly OutputDestinationKind[] {
  if (input === 'stream-preview') return ['display'];
  return input === 'stream-program' ? ['ndi', 'display'] : ['ndi', 'display', 'stream'];
}

/** The NDI sender a channel would use, or null when every sender for added channels is taken. */
export function ndiSenderFor(channelId: string, channels: readonly OutputChannel[]): NdiOutputName | null {
  const own = BUILT_IN_SENDERS[channelId];
  if (own) return own;
  const taken = new Set(channels.flatMap((channel) => (channel.id !== channelId && channel.destination.kind === 'ndi' ? [channel.destination.sender] : [])));
  return ADDED_CHANNEL_SENDERS.find((sender) => !taken.has(sender)) ?? null;
}

/** Finds a channel's display by id, or by name when the system has given the same display a new id. */
export function resolveDisplay(destination: OutputDestination, displays: readonly OutputDisplay[]): OutputDisplay | null {
  if (destination.kind !== 'display' || destination.displayId === null) return null;
  const exact = displays.find((display) => display.id === destination.displayId);
  if (exact) return exact;
  const named = displays.filter((display) => display.name === destination.displayName);
  return named.length === 1 ? named[0]! : null;
}

export function nextChannelName(channels: readonly OutputChannel[]): string {
  const names = new Set(channels.map((channel) => channel.name));
  let number = channels.length + 1;
  while (names.has(`Output ${number}`)) number += 1;
  return `Output ${number}`;
}

function layerOf(node: RenderNode): OutputLayer {
  if (node.id === LAYER_VIDEO_NODE_ID) return 'video';
  if (node.id === LAYER_MEDIA_NODE_ID) return 'media';
  // `buildOverlayRenderNodeId`: overlay, stack order and element joined by `::`.
  return node.id.includes('::') ? 'overlays' : 'slide';
}

/** The scene without the layers a channel hides. Hiding the slide also takes its background. */
export function withoutLayers(scene: RenderScene, hidden: readonly OutputLayer[]): RenderScene {
  if (hidden.length === 0) return scene;
  return {
    ...scene,
    slide: hidden.includes('slide') ? { ...scene.slide, background: null } : scene.slide,
    nodes: scene.nodes.filter((node) => !hidden.includes(layerOf(node))),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readDestination(value: unknown): OutputDestination | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'ndi') return isNdiOutputName(value.sender) ? { kind: 'ndi', sender: value.sender } : null;
  if (value.kind === 'stream') return { kind: 'stream' };
  if (value.kind !== 'display') return null;
  return {
    kind: 'display',
    displayId: typeof value.displayId === 'string' ? value.displayId : null,
    displayName: typeof value.displayName === 'string' ? value.displayName : null,
  };
}

function readChannel(value: unknown): OutputChannel | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null;
  const name = cleanChannelName(value.name);
  const input = OUTPUT_INPUTS.find((candidate) => candidate === value.input);
  const destination = readDestination(value.destination);
  if (!name || !input || !destination || !destinationsFor(input).includes(destination.kind)) return null;
  const hidden = Array.isArray(value.hiddenLayers) ? value.hiddenLayers : [];
  return { id: value.id, name, input, hiddenLayers: OUTPUT_LAYERS.filter((layer) => hidden.includes(layer)), destination, autoStart: value.autoStart === true };
}

export function cleanChannelName(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_CHANNEL_NAME_LENGTH) : '';
}

/**
 * Reads saved channels, or the defaults when there are none. One that cannot be read is dropped, not the whole list,
 * and Audience is always there. A sender claimed twice stays with the first channel.
 */
export function parseOutputChannels(raw: string | null): OutputChannel[] {
  let parsed: unknown = null;
  try { parsed = raw === null ? null : JSON.parse(raw); } catch { /* Damaged file: start from the defaults. */ }
  const stored = Array.isArray(parsed) ? parsed : [];
  const channels: OutputChannel[] = [];
  for (const entry of stored) {
    const channel = readChannel(entry);
    if (!channel || channels.length >= MAX_OUTPUT_CHANNELS || channels.some(({ id }) => id === channel.id)) continue;
    if (channel.destination.kind === 'ndi' && channel.destination.sender !== ndiSenderFor(channel.id, channels)) {
      const sender = ndiSenderFor(channel.id, channels);
      channels.push({ ...channel, destination: sender ? { kind: 'ndi', sender } : { kind: 'display', displayId: null, displayName: null } });
      continue;
    }
    channels.push(channel);
  }
  if (channels.length === 0) return [...DEFAULT_OUTPUT_CHANNELS];
  const isAudience = ({ id }: OutputChannel) => id === AUDIENCE_CHANNEL_ID;
  const audience = channels.find(isAudience) ?? DEFAULT_OUTPUT_CHANNELS.find(isAudience)!;
  return [audience, ...channels.filter((channel) => channel !== audience)];
}
