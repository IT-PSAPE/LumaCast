import { describe, expect, it } from 'vitest';
import { LAYER_MEDIA_NODE_ID, LAYER_VIDEO_NODE_ID, type RenderScene } from '@lumacast/composition';
import { SHOW_FEEDS, parseSavedShowFeeds } from '../../../apps/cast/renderer/contexts/output-channels/show-feeds';
import {
  AUDIENCE_CHANNEL_ID, DEFAULT_OUTPUT_CHANNELS, MAX_OUTPUT_CHANNELS, cleanChannelName, destinationsFor,
  isRequiredChannel, isStreamInput, ndiSenderFor, nextChannelName, parseOutputChannels, resolveDisplay,
  usesNativeNdi, withoutLayers, type OutputChannel,
} from '../../../apps/cast/renderer/contexts/output-channels/output-channels';

const audience = DEFAULT_OUTPUT_CHANNELS[0]!;
const display = { id: 'screen-1', name: 'Projector', width: 1920, height: 1080, hostsWorkbench: false };
function channel(id: string, patch: Partial<OutputChannel> = {}): OutputChannel {
  return { id, name: id, input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: display.id, displayName: display.name }, autoStart: false, ...patch };
}

describe('saved output routing', () => {
  it('recovers defaults from damaged data and retains only valid channels', () => {
    for (const raw of [null, '{', '{}', '[null, 1, {}]']) expect(parseOutputChannels(raw)).toEqual(DEFAULT_OUTPUT_CHANNELS);
    const valid = channel('projector', { name: '  Projector  ', hiddenLayers: ['slide', 'video', 'slide'], autoStart: true });
    const stored = [null, { ...valid, input: 'stream-preview', destination: { kind: 'stream' } },
      { ...valid, id: '' }, { ...valid, id: 'bad', destination: { kind: 'ndi', sender: 'invalid' } },
      valid, { ...valid, name: 'duplicate' }, { ...valid, id: 'blank', name: '  ' }];
    expect(parseOutputChannels(JSON.stringify(stored))).toEqual([
      audience, { ...valid, name: 'Projector', hiddenLayers: ['video', 'slide'] },
    ]);
    expect(cleanChannelName(' '.repeat(2) + 'x'.repeat(70))).toBe('x'.repeat(60));
    expect(cleanChannelName(42)).toBe('');
  });

  it('reserves room for Audience when old data has reached the limit', () => {
    const channels = Array.from({ length: MAX_OUTPUT_CHANNELS }, (_, index) => channel('screen-' + index));
    const parsed = parseOutputChannels(JSON.stringify(channels));
    expect(parsed).toHaveLength(MAX_OUTPUT_CHANNELS);
    expect(parsed[0]?.id).toBe(AUDIENCE_CHANNEL_ID);
    expect(parsed.at(-1)?.id).toBe('screen-' + (MAX_OUTPUT_CHANNELS - 2));
  });

  it('allocates unique NDI senders and leaves an excess route disconnected', () => {
    const withNdi = (id: string, sender: 'audience' | 'aux-1' | 'aux-2') => channel(id, { destination: { kind: 'ndi', sender } });
    const parsed = parseOutputChannels(JSON.stringify([
      withNdi('one', 'audience'), withNdi('two', 'aux-1'), withNdi('three', 'aux-1'), withNdi('four', 'aux-2'), audience,
    ]));
    expect(parsed.map(({ destination }) => destination)).toEqual([
      audience?.destination, { kind: 'ndi', sender: 'aux-1' }, { kind: 'ndi', sender: 'aux-2' },
      { kind: 'display', displayId: null, displayName: null }, { kind: 'display', displayId: null, displayName: null },
    ]);
    expect(ndiSenderFor('one', parsed)).toBe('aux-1');
    expect(ndiSenderFor('new', parsed)).toBeNull();
    expect(ndiSenderFor('stage', parsed)).toBe('stage');
  });

  it('routes by ID and keeps Stream feedback and unsupported NDI routes out', () => {
    expect(destinationsFor('show-preview')).toEqual(['ndi', 'display']);
    expect(destinationsFor('stream-program')).toEqual(['ndi', 'display']);
    expect(destinationsFor('stream-preview')).toEqual(['display']);
    expect(isStreamInput('show-stage')).toBe(false);
    expect(isStreamInput('stream-preview')).toBe(true);
    expect(usesNativeNdi(audience!)).toBe(true);
    expect(usesNativeNdi({ ...audience!, input: 'stream-program' })).toBe(false);
    expect(isRequiredChannel('audience')).toBe(true);
    expect(isRequiredChannel('stage')).toBe(false);
    expect(resolveDisplay({ kind: 'display', displayId: display.id, displayName: 'Old name' }, [display])).toBe(display);
    expect(resolveDisplay({ kind: 'display', displayId: null, displayName: display.name }, [display])).toBeNull();
    expect(resolveDisplay({ kind: 'ndi', sender: 'audience' }, [display])).toBeNull();
    expect(nextChannelName([channel('one', { name: 'Output 2' })])).toBe('Output 3');
  });

  it('turns outputs that went into Stream into feeds that keep their id and layers', () => {
    const lyrics = { ...channel('lyrics', { name: 'Lyrics', hiddenLayers: ['video'] }), destination: { kind: 'stream' } };
    const audienceFeed = { ...audience, destination: { kind: 'stream' }, autoStart: true };
    const channels = JSON.stringify([audienceFeed, lyrics, channel('projector')]);
    expect(parseOutputChannels(channels)).toEqual([audience, channel('projector')]);
    const feeds = parseSavedShowFeeds(null, channels);
    expect(feeds).toEqual([
      { id: 'audience', name: 'Audience', input: 'show-program', hiddenLayers: [] },
      { id: 'lyrics', name: 'Lyrics', input: 'show-program', hiddenLayers: ['video'] },
    ]);
    // The outputs are saved without them afterwards.
    expect(parseSavedShowFeeds(JSON.stringify(feeds), JSON.stringify([audience]))).toEqual(feeds);
    expect(parseSavedShowFeeds('{', JSON.stringify([null, { ...lyrics, input: 'stream-program' }, { ...lyrics, id: '' }]))).toEqual([]);
    expect(SHOW_FEEDS.map(({ input }) => input)).toEqual(['show-program', 'show-preview', 'show-stage']);
  });

  it('removes only selected layers and clears the slide background with the slide', () => {
    const scene = {
      slide: { id: 's', background: { type: 'solid', color: '#fff' } }, width: 1920, height: 1080,
      nodes: [LAYER_VIDEO_NODE_ID, LAYER_MEDIA_NODE_ID, 'text', 'overlay::0::text'].map((id) => ({ id })),
    } as unknown as RenderScene;
    expect(withoutLayers(scene, [])).toBe(scene);
    const result = withoutLayers(scene, ['video', 'slide']);
    expect(result.nodes.map(({ id }) => id)).toEqual([LAYER_MEDIA_NODE_ID, 'overlay::0::text']);
    expect(result.slide.background).toBeNull();
    expect(scene.nodes).toHaveLength(4);
    expect(withoutLayers(scene, ['overlays', 'media']).nodes.map(({ id }) => id)).toEqual([LAYER_VIDEO_NODE_ID, 'text']);
    expect(withoutLayers(scene, ['overlays']).slide).toBe(scene.slide);
  });
});
