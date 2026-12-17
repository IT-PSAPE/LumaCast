import { describe, expect, it } from 'vitest';
import { LAYER_MEDIA_NODE_ID, LAYER_VIDEO_NODE_ID, type RenderScene } from '@lumacast/composition';
import {
  DEFAULT_OUTPUT_CHANNELS, destinationsFor, ndiSenderFor, parseOutputChannels, resolveDisplay, withoutLayers, type OutputChannel,
} from '../../../../../../apps/cast/renderer/contexts/output-channels/output-channels';

const [audience] = DEFAULT_OUTPUT_CHANNELS as [OutputChannel, OutputChannel];
const added = (id: string, over: Partial<OutputChannel> = {}): OutputChannel => ({
  id, name: id, input: 'show-program', hiddenLayers: [], destination: { kind: 'display', displayId: null, displayName: null }, autoStart: false, ...over,
});

describe('parseOutputChannels', () => {
  it('starts from Audience and Stage when nothing usable is saved', () => {
    for (const raw of [null, 'not json', '{}', '[1, null]']) expect(parseOutputChannels(raw)).toEqual(DEFAULT_OUTPUT_CHANNELS);
  });

  it('keeps saved channels, and drops only the ones it cannot read', () => {
    const saved = [{ ...audience, input: 'stream-program' }, added('a'), { ...added('b'), input: 'webcam' }, { ...added('c'), input: 'stream-preview', destination: { kind: 'stream' } }];
    expect(parseOutputChannels(JSON.stringify(saved))).toEqual([{ ...audience, input: 'stream-program' }, added('a')]);
  });

  it('always has Audience first, and leaves Stage out once it was removed', () => {
    expect(parseOutputChannels(JSON.stringify([added('a')]))).toEqual([audience, added('a')]);
    expect(parseOutputChannels(JSON.stringify([added('a'), audience]))).toEqual([audience, added('a')]);
  });

  it('never gives one sender to two channels', () => {
    const ndi = { kind: 'ndi', sender: 'aux-1' } as const;
    const saved = [...DEFAULT_OUTPUT_CHANNELS, added('a', { destination: ndi }), added('b', { destination: ndi }), added('c', { destination: ndi })];
    expect(parseOutputChannels(JSON.stringify(saved)).slice(2).map(({ destination }) => destination)).toEqual([
      ndi, { kind: 'ndi', sender: 'aux-2' }, { kind: 'display', displayId: null, displayName: null },
    ]);
  });
});

describe('routes', () => {
  it('offers only the destinations an input can reach', () => {
    expect(destinationsFor('show-stage')).toEqual(['ndi', 'display', 'stream']);
    expect(destinationsFor('stream-program')).toEqual(['ndi', 'display']);
    expect(destinationsFor('stream-preview')).toEqual(['display']);
  });

  it('gives the built-in channels their own sender and added ones the next free', () => {
    const channels = [...DEFAULT_OUTPUT_CHANNELS, added('a', { destination: { kind: 'ndi', sender: 'aux-1' } }), added('b')];
    expect(ndiSenderFor('stage', channels)).toBe('stage');
    expect(ndiSenderFor('a', channels)).toBe('aux-1');
    expect(ndiSenderFor('b', channels)).toBe('aux-2');
  });

  it('finds a display again by name when its id changed, but not when two share the name', () => {
    const display = (id: string, name: string) => ({ id, name, width: 1920, height: 1080, hostsWorkbench: false });
    const wanted = { kind: 'display', displayId: '7', displayName: 'Projector' } as const;
    expect(resolveDisplay(wanted, [display('1', 'Built-in'), display('7', 'Other')])?.id).toBe('7');
    expect(resolveDisplay(wanted, [display('1', 'Built-in'), display('9', 'Projector')])?.id).toBe('9');
    expect(resolveDisplay(wanted, [display('8', 'Projector'), display('9', 'Projector')])).toBeNull();
    expect(resolveDisplay({ ...wanted, displayId: null }, [display('9', 'Projector')])).toBeNull();
  });
});

describe('withoutLayers', () => {
  const scene = {
    slide: { id: 'slide', background: { color: '#fff' } },
    nodes: [{ id: LAYER_VIDEO_NODE_ID }, { id: LAYER_MEDIA_NODE_ID }, { id: 'title' }, { id: 'overlay::1::logo' }],
  } as unknown as RenderScene;
  const ids = (value: RenderScene) => value.nodes.map(({ id }) => id);

  it('leaves the scene alone when nothing is hidden', () => {
    expect(withoutLayers(scene, [])).toBe(scene);
  });

  it('hides each layer, and the slide together with its background', () => {
    expect(ids(withoutLayers(scene, ['video', 'overlays']))).toEqual([LAYER_MEDIA_NODE_ID, 'title']);
    const withoutSlide = withoutLayers(scene, ['slide']);
    expect(ids(withoutSlide)).toEqual([LAYER_VIDEO_NODE_ID, LAYER_MEDIA_NODE_ID, 'overlay::1::logo']);
    expect(withoutSlide.slide.background).toBeNull();
  });
});
