// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Automation, Cue, TriggerBinding } from '@lumacast/automation';
import type { MediaAsset } from '@lumacast/composition';
import { expectMedia, stopExpectingMedia, useExpectedMediaStore } from '../../../apps/cast/renderer/contexts/expected-media-store';
import { findAutomatedMedia, useMediaStandby } from '../../../apps/cast/renderer/features/playback/use-media-standby';
import { usePointerIntent } from '../../../apps/cast/renderer/hooks/use-pointer-intent';
import { renderingAsset, renderingSlide } from './fixtures/rendering-scenes';

const fixture = vi.hoisted(() => ({
  videos: [] as Array<{ src: string; release: ReturnType<typeof vi.fn> }>,
  slides: {} as Record<string, unknown>,
  layers: {} as Record<string, unknown>,
  content: {} as Record<string, unknown>,
}));
vi.mock('@lumacast/canvas', () => ({
  warmVideoSource: (src: string) => { const handle = { src, release: vi.fn() }; fixture.videos.push(handle); return handle; },
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ currentItemRef: { id: 'item' }, currentOutputItemRef: { id: 'item' } }) }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => fixture.slides }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ usePresentationRenderLayer: () => fixture.layers }));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => fixture.content }));

const assets = [renderingAsset('picture', 'image'), renderingAsset('clip', 'video'), renderingAsset('loop', 'video')];
const [picture, clip, loop] = assets as [MediaAsset, MediaAsset, MediaAsset];
const cue = (id: string, kind: Cue['kind'], assetId = '') => ({ id, kind, payload: { assetId } }) as unknown as Cue;
const cues = [cue('arm-clip', 'video.arm', clip.id), cue('set-picture', 'mediaLayer.set', picture.id), cue('clear', 'video.clear')];
const automation = { id: 'show-picture', steps: [
  { id: 'a', kind: 'cue', cueId: 'clear' },
  { id: 'b', kind: 'parallel', branches: [{ id: 'c', steps: [{ id: 'd', kind: 'cue', cueId: 'set-picture' }] }] },
] } as unknown as Automation;
const binding = (sourceId: string, target: string, patch: Partial<TriggerBinding> = {}) => ({
  id: `${sourceId}-${target}`, triggerType: 'slide.take', sourceId, targetType: 'cue', targetId: target, config: {}, enabled: true, ...patch,
}) as TriggerBinding;
const project = (...triggerBindings: TriggerBinding[]) => ({
  triggerBindings, automationsById: new Map([[automation.id, automation]]), cuesById: new Map(cues.map((each) => [each.id, each])),
  mediaAssetsById: new Map(assets.map((asset) => [asset.id, asset])),
});

beforeEach(() => {
  fixture.videos = [];
  fixture.slides = { currentSlide: renderingSlide('live'), liveSlide: renderingSlide('live'), nextLiveSlide: renderingSlide('next') };
  fixture.layers = { mediaLayerAsset: null, videoLayerAsset: null };
  fixture.content = project();
  useExpectedMediaStore.setState({ pointedAtId: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('finds what taking the nearest slide puts on Program, also inside an automation', () => {
  const bindings = [
    binding('next', 'arm-clip'), binding('selected', 'show-picture', { targetType: 'automation', triggerType: 'slide.activate' }),
    binding('off', 'arm-clip', { enabled: false }), binding('leaving', 'arm-clip', { triggerType: 'slide.exit' }), binding('clears', 'clear'),
  ];
  const find = (...sourceIds: Array<string | null>) => findAutomatedMedia({ sourceIds, ...project(...bindings) });
  expect(find('selected', 'next')).toBe(picture.id);
  expect(find(null, 'next')).toBe(clip.id);
  expect(find('off', 'leaving', 'clears')).toBeNull();
});

it('loads the media the pointer rests on, and otherwise what the next slide puts on', () => {
  fixture.content = project(binding('next', 'arm-clip'));
  const view = renderHook(() => useMediaStandby());
  expect(fixture.videos.map((video) => video.src)).toEqual([clip.src]);

  expect(view.result.current).toBeNull();

  act(() => expectMedia(picture.id));
  expect(fixture.videos[0]!.release).toHaveBeenCalledOnce();
  expect(view.result.current).toBe(picture.src);

  act(() => stopExpectingMedia(loop.id));
  expect(view.result.current).toBe(picture.src);
  act(() => stopExpectingMedia(picture.id));
  expect(view.result.current).toBeNull();
  expect(fixture.videos.map((video) => video.src)).toEqual([clip.src, clip.src]);
  view.unmount();
  expect(fixture.videos[1]!.release).toHaveBeenCalledOnce();
});

it('keeps hold of a video that goes live, and never rewinds one that is live already', () => {
  const view = renderHook(() => useMediaStandby());
  act(() => expectMedia(clip.id));
  fixture.layers = { mediaLayerAsset: null, videoLayerAsset: clip };
  view.rerender();
  expect(fixture.videos).toHaveLength(1);
  expect(fixture.videos[0]!.release).not.toHaveBeenCalled();

  act(() => stopExpectingMedia(clip.id));
  act(() => expectMedia(clip.id));
  expect(fixture.videos).toHaveLength(1);
});

it('tells a pointer that rests on something from one passing over it', () => {
  vi.useFakeTimers();
  const [start, end] = [vi.fn(), vi.fn()];
  function Tile() { return <div data-testid="tile" {...usePointerIntent(start, end)} />; }
  const view = render(<Tile />);
  const tile = screen.getByTestId('tile');
  fireEvent.pointerEnter(tile);
  fireEvent.pointerLeave(tile);
  vi.advanceTimersByTime(200);
  expect([start.mock.calls.length, end.mock.calls.length]).toEqual([0, 0]);

  fireEvent.pointerEnter(tile);
  vi.advanceTimersByTime(200);
  expect(start).toHaveBeenCalledOnce();
  fireEvent.pointerLeave(tile);
  expect(end).toHaveBeenCalledOnce();

  fireEvent.pointerEnter(tile);
  vi.advanceTimersByTime(200);
  view.unmount();
  expect(end).toHaveBeenCalledTimes(2);
});
