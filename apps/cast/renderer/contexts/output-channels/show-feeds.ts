import { OUTPUT_LAYERS, cleanChannelName, type OutputChannel, type OutputDestination } from './output-channels';

/** A Show picture that Stream offers as a source. It is drawn only while a Stream source shows it. */
export interface ShowFeed extends Pick<OutputChannel, 'id' | 'name' | 'hiddenLayers'> {
  input: 'show-program' | 'show-preview' | 'show-stage';
}

export const STREAM_DESTINATION = { kind: 'stream' } as const;

/** Something this window draws from Show, and where it goes. */
export interface ShowPicture extends Pick<OutputChannel, 'id' | 'input' | 'hiddenLayers'> {
  destination: OutputDestination | typeof STREAM_DESTINATION;
}

/** What Stream offers for new sources. */
export const SHOW_FEEDS: readonly ShowFeed[] = [
  { id: 'show-program', name: 'Show – Program', input: 'show-program', hiddenLayers: [] },
  { id: 'show-preview', name: 'Show – Preview', input: 'show-preview', hiddenLayers: [] },
  { id: 'show-stage', name: 'Show – Stage', input: 'show-stage', hiddenLayers: [] },
];

function readFeed(value: unknown): ShowFeed | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, name, input, hiddenLayers } = value as Record<string, unknown>;
  const offered = SHOW_FEEDS.find((feed) => feed.input === input);
  const cleanName = cleanChannelName(name);
  if (typeof id !== 'string' || !id || !cleanName || !offered) return null;
  const hidden = Array.isArray(hiddenLayers) ? hiddenLayers : [];
  return { id, name: cleanName, input: offered.input, hiddenLayers: OUTPUT_LAYERS.filter((layer) => hidden.includes(layer)) };
}

function readList(raw: string | null): unknown[] {
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function goesToStream(value: unknown): boolean {
  const destination = (value as { destination?: { kind?: unknown } } | null)?.destination;
  return destination?.kind === STREAM_DESTINATION.kind;
}

/**
 * Up to 0.6.0 an output could go into Stream, and Stream's sources name that output. Those outputs are feeds now: they
 * keep their id and layers so the sources still work, and are not offered for new ones.
 */
export function parseSavedShowFeeds(savedFeeds: string | null, savedChannels: string | null): ShowFeed[] {
  const feeds: ShowFeed[] = [];
  for (const entry of [...readList(savedFeeds), ...readList(savedChannels).filter(goesToStream)]) {
    const feed = readFeed(entry);
    if (feed && !feeds.some(({ id }) => id === feed.id)) feeds.push(feed);
  }
  return feeds;
}
