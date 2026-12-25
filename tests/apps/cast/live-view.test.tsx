// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveViewHost } from '../../../apps/cast/renderer/features/playback/live-view';
import { isVideoLive, readLiveView } from '../../../apps/cast/renderer/rendering/live-view';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { renderingSlide } from './fixtures/rendering-scenes';

const live = vi.hoisted(() => ({ slide: 'one', reads: 0 }));
vi.mock('../../../apps/cast/renderer/features/playback/use-program-output', () => ({
  useProgramOutput: () => { live.reads += 1; return { scene: buildRenderScene(renderingSlide(live.slide), []) }; },
}));
vi.mock('../../../apps/cast/renderer/features/playback/use-stage-scene', () => ({
  useProgramBindingValue: () => ({}), useStageBindingValue: () => ({}), useStageScene: () => buildRenderScene(renderingSlide('stage'), []),
}));
const on = vi.hoisted(() => ({ playing: 0, held: 0, inSlide: false, stream: 'off', outputs: new Set<string>() }));
vi.mock('@lumacast/canvas', () => ({ getVideoPoolStats: () => ({ layerHeldCount: on.held, layerPlayingCount: on.playing, detachedPlayingCount: 0 }) }));
vi.mock('../../../apps/cast/renderer/rendering/scene-video-playback', () => ({ hasProgramSceneVideo: () => on.inSlide }));
vi.mock('../../../apps/cast/renderer/contexts/stream-control', () => ({ useStreamControl: { getState: () => ({ live: { channels: { record: on.stream } } }) } }));
vi.mock('../../../apps/cast/renderer/contexts/output-channels', () => ({
  isStreamInput: (input: string) => input.startsWith('stream-'),
  useOutputChannelsStore: { getState: () => ({ channels: [{ id: 'wall', input: 'stream-program' }, { id: 'main', input: 'show-program' }], activeIds: on.outputs }) },
  useOutputChannels: () => [
    { channel: { id: 'main', name: 'Projector', input: 'show-program', destination: { kind: 'display', displayName: 'Epson' }, hiddenLayers: [] }, status: { kind: 'unavailable', reason: 'missing', message: 'The display is gone' } },
    { channel: { id: 'ndi', name: 'Stream', input: 'stream-program', destination: { kind: 'ndi' }, hiddenLayers: ['media'] }, status: { kind: 'off' } },
  ],
}));
afterEach(cleanup);

it('reads what is on air only when asked, every question for itself', async () => {
  const view = render(<LiveViewHost />);
  expect(live.reads).toBe(0);
  let both: ReturnType<typeof readLiveView>[] = [];
  act(() => { both = [readLiveView(), readLiveView()]; });
  const [first, second] = await Promise.all(both);
  expect(first?.program.scene.slide.id).toBe('one');
  expect(second?.stage.scene.slide.id).toBe('stage');
  expect(first?.outputs).toEqual([
    { id: 'main', name: 'Projector', shows: 'Program', goesTo: { kind: 'display', name: 'Epson' }, on: true, status: 'unavailable', error: 'The display is gone' },
    { id: 'ndi', name: 'Stream', shows: 'Stream Program', leavesOut: ['media'], goesTo: { kind: 'ndi' }, on: false, status: 'off' },
  ]);
  const { reads } = live;
  view.rerender(<LiveViewHost />);
  expect(live.reads).toBe(reads);
  live.slide = 'two';
  let later: ReturnType<typeof readLiveView> | undefined;
  act(() => { later = readLiveView(); });
  expect(await later).toMatchObject({ program: { scene: { slide: { id: 'two' } } } });
  view.unmount();
  expect(await readLiveView()).toBeNull();
});

it('knows when a video or Stream is live', () => {
  expect(isVideoLive()).toBe(false);
  render(<LiveViewHost />);
  expect(isVideoLive()).toBe(false);
  on.outputs = new Set(['main']);
  expect(isVideoLive()).toBe(false);
  on.outputs = new Set(['wall']);
  expect(isVideoLive()).toBe(true);
  on.outputs = new Set();
  on.stream = 'on';
  expect(isVideoLive()).toBe(true);
  on.stream = 'off';
  on.playing = 1;
  expect(isVideoLive()).toBe(true);
  on.playing = 0;
  expect(isVideoLive()).toBe(false);
  // Paused or still loading.
  on.held = 1;
  expect(isVideoLive()).toBe(true);
  on.held = 0;
  on.inSlide = true;
  expect(isVideoLive()).toBe(true);
});
