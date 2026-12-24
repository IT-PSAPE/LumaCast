// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Cue } from '@lumacast/automation';
import type { ItemRef, MediaAsset, Overlay, PlaylistRow, Slide, SlideElement, Stage } from '@lumacast/composition';
import { expectOverlays, useOverlayStandbyStore } from '../../../apps/cast/renderer/contexts/overlay-standby-store';
import {
  MediaResidencyBoundary, orderStandbyOverlays, planStandbyImages, resolvePlannedWarmImages,
} from '../../../apps/cast/renderer/features/playback/media-residency-boundary';
import { renderingAsset, renderingElement, renderingSlide } from './fixtures/rendering-scenes';

type Status = 'loading' | 'loaded' | 'broken' | 'evicted';
interface ImageWarm {
  src: string;
  status: Status;
  listeners: Set<() => void>;
  release: ReturnType<typeof vi.fn>;
  setOptions: ReturnType<typeof vi.fn>;
  notify(status: Status): void;
}

const fixture = vi.hoisted(() => ({
  navigation: {} as {
    currentItemRef: ItemRef | null; currentOutputItemRef: ItemRef | null;
    currentPlaylistEntryId: string | null; currentOutputPlaylistEntryId: string | null;
    currentPlaylistRows: PlaylistRow[];
  },
  slides: {} as { currentSlideIndex: number; liveSlideIndex: number; liveSlide: Slide | null; liveElements: SlideElement[] },
  layers: {} as { contentLayerVisible: boolean; mediaLayerAsset: MediaAsset | null; videoLayerAsset: MediaAsset | null; activeOverlays: Array<{ overlay: Overlay }> },
  stageId: null as string | null,
  stages: new Map<string, Stage>(),
  assets: [] as MediaAsset[],
  overlays: [] as Overlay[],
  cues: [] as Cue[],
  standby: [] as readonly string[],
  elements: new Map<string, SlideElement[]>(),
  items: new Map<string, Slide[]>(),
  slidesForItemRef: (ref: ItemRef | null | undefined): Slide[] => ref ? fixture.items.get(ref.id) ?? [] : [],
  imageWarms: [] as ImageWarm[],
  videoClaims: [] as Array<{ key: string; src: string; release: ReturnType<typeof vi.fn> }>,
  videoSources: [] as Array<{ src: string; release: ReturnType<typeof vi.fn> }>,
}));

vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({ useNavigation: () => fixture.navigation }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => fixture.slides }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationRenderLayer: () => fixture.layers, useStagePlayback: () => ({ currentStageId: fixture.stageId }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    slidesForItemRef: fixture.slidesForItemRef,
    slideElementsBySlideId: fixture.elements, stagesById: fixture.stages, mediaAssets: fixture.assets,
    overlays: fixture.overlays, cues: fixture.cues,
    mediaAssetsById: new Map(fixture.assets.map((asset) => [asset.id, asset])), triggerBindings: [], automationsById: new Map(), cuesById: new Map(),
  }),
}));
vi.mock('@lumacast/canvas', async () => ({
  ...await import('../../../packages/canvas/src/video-claim-keys'),
  IMAGE_CACHE_MAX_BYTES: 96 * 1024 * 1024,
  useImageStandby: (sources: readonly string[]) => { fixture.standby = sources; },
  warmImage: (src: string) => {
    const listeners = new Set<() => void>();
    const warm: ImageWarm = {
      src, status: 'loading', listeners, release: vi.fn(), setOptions: vi.fn(),
      notify(status) { this.status = status; listeners.forEach((listener) => listener()); },
    };
    fixture.imageWarms.push(warm);
    return {
      getStatus: () => warm.status, release: warm.release, setOptions: warm.setOptions,
      subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    };
  },
  warmVideoClaim: (key: string, src: string) => {
    const handle = { key, src, mediaKey: src, release: vi.fn() };
    fixture.videoClaims.push(handle);
    return handle;
  },
  warmVideoSource: (src: string) => {
    const handle = { src, mediaKey: src, release: vi.fn() };
    fixture.videoSources.push(handle);
    return handle;
  },
}));

const item: ItemRef = { type: 'presentation', id: 'item' };
const other: ItemRef = { type: 'lyric', id: 'other' };
const image = (id: string) => renderingElement(id, 'image', { src: id });
const video = (id: string) => renderingElement(id, 'video', { src: id, autoplay: true, loop: true });
const slide = (id: string) => renderingSlide(id);
const overlayOf = (id: string, ...elements: SlideElement[]): Overlay => ({
  id, slideId: `${id}-slide`, name: id, enabled: true, order: 0, elements, animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '',
});
const showsOverlay = (overlayId: string): Cue => ({ id: `cue-${overlayId}`, kind: 'overlay.activate', payload: { overlayId } } as unknown as Cue);
const row = (id: string, reference: { type: 'presentation' | 'lyric'; itemId: string }): PlaylistRow => ({
  id, reference, kind: 'item', playlistId: 'playlist', presentationId: null, lyricId: null, order: 0, createdAt: '', updatedAt: '',
});
function resetFixture() {
  fixture.navigation = { currentItemRef: item, currentOutputItemRef: item, currentPlaylistEntryId: 'row', currentOutputPlaylistEntryId: 'row', currentPlaylistRows: [] };
  fixture.slides = { currentSlideIndex: 0, liveSlideIndex: 0, liveSlide: slide('live'), liveElements: [] };
  fixture.layers = { contentLayerVisible: true, mediaLayerAsset: null, videoLayerAsset: null, activeOverlays: [] };
  fixture.stageId = null;
  fixture.stages = new Map();
  fixture.assets = [];
  fixture.overlays = [];
  fixture.cues = [];
  fixture.standby = [];
  useOverlayStandbyStore.setState({ expectedIds: [], images: [] });
  fixture.elements = new Map();
  fixture.items = new Map();
  fixture.imageWarms = [];
  fixture.videoClaims = [];
  fixture.videoSources = [];
}

afterEach(() => { cleanup(); vi.useRealTimers(); resetFixture(); });
resetFixture();

describe('media residency planning', () => {
  it('excludes displayed media, ranks next, selected, cross-item and stage images, and filters non-images', () => {
    const live = renderingSlide('live', { background: { type: 'image', src: 'displayed', mediaAssetId: null, fit: 'cover' } });
    const selected = slide('selected');
    const stage: Stage = { id: 'stage', slideId: 'stage-slide', name: 'Stage', width: 800, height: 450,
      elements: [image('stage-image'), video('stage-video')], order: 0, createdAt: '', updatedAt: '' };
    const overlay: Overlay = { id: 'overlay', slideId: 'os', name: 'Overlay', enabled: true, order: 0,
      elements: [image('overlay-image')], animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '' };
    fixture.elements = new Map([
      ['next', [image('next-image'), image('displayed'), video('next-video'), image('wrong-type')]],
      ['second', [image('second-image')]], ['selected', [image('selected-image')]],
      ['cross', [image('cross-image')]],
    ]);
    fixture.assets = [renderingAsset('wrong-type', 'video')];
    const result = resolvePlannedWarmImages({
      currentItemRef: item, currentOutputItemRef: item, currentPlaylistEntryId: 'row', currentOutputPlaylistEntryId: 'row',
      currentSlideIndex: 3, liveSlideIndex: 0, liveSlide: live, liveElements: [],
      contentLayerVisible: true, mediaLayerAsset: renderingAsset('media-image'), videoLayerAsset: renderingAsset('video', 'video'),
      activeOverlays: [{ overlay }], currentStage: stage,
      currentPlaylistRows: [row('row', { type: 'presentation', itemId: 'item' }), row('other-row', { type: 'lyric', itemId: 'other' })],
      slidesForItemRef: (ref) => ref?.id === 'other' ? [slide('cross')] : [live, slide('next'), slide('second'), selected],
      slideElementsBySlideId: fixture.elements, mediaAssets: fixture.assets,
    });
    expect(result).toEqual([
      { mediaKey: 'cross-image', tier: 'T1' }, { mediaKey: 'next-image', tier: 'T1' },
      { mediaKey: 'selected-image', tier: 'T1' }, { mediaKey: 'stage-image', tier: 'T1' },
      { mediaKey: 'second-image', tier: 'T2' },
    ]);
  });

  it('bounds concurrent image and video warms and releases obsolete claims on navigation and unmount', () => {
    fixture.items = new Map([['item', [slide('live'), slide('next'), slide('second')]]]);
    fixture.elements = new Map([
      ['next', [image('a'), image('b'), image('c'), image('d'), video('v1'), video('v2')]],
      ['second', [image('e'), video('v3')]],
    ]);
    fixture.layers.videoLayerAsset = renderingAsset('playing', 'video');
    const view = render(<MediaResidencyBoundary><span>Ready</span></MediaResidencyBoundary>);
    expect(view.getByText('Ready')).toBeTruthy();
    expect(fixture.imageWarms.map((warm) => warm.src)).toEqual(['a', 'b', 'c']);
    expect(fixture.videoClaims.map(({ key, src }) => [key, src])).toEqual([
      ['show:node:v1', 'v1'], ['monitor:node:v1', 'v1'],
    ]);
    expect(fixture.videoSources.map((warm) => warm.src)).toEqual(['playing']);
    act(() => fixture.imageWarms[0]!.notify('loaded'));
    expect(fixture.imageWarms.map((warm) => warm.src)).toEqual(['a', 'b', 'c', 'd']);
    act(() => fixture.imageWarms[1]!.notify('broken'));
    expect(fixture.imageWarms.at(-1)?.src).toBe('e');
    fixture.slides = { ...fixture.slides, liveSlideIndex: 1 };
    view.rerender(<MediaResidencyBoundary><span>Ready</span></MediaResidencyBoundary>);
    expect(fixture.videoClaims.slice(0, 2).every((handle) => handle.release.mock.calls.length === 1)).toBe(true);
    expect(fixture.videoClaims.slice(-2).map(({ key, src }) => [key, src])).toEqual([
      ['show:node:v3', 'v3'], ['monitor:node:v3', 'v3'],
    ]);
    view.unmount();
    expect(fixture.imageWarms.every((warm) => warm.release.mock.calls.length === 1)).toBe(true);
    expect(fixture.videoSources.every((warm) => warm.release.mock.calls.length === 1)).toBe(true);
    expect(fixture.videoClaims.every((warm) => warm.release.mock.calls.length === 1)).toBe(true);
  });

  it('backs off evicted images, stops after repeated eviction, and retries after the plan changes', () => {
    vi.useFakeTimers();
    fixture.items = new Map([['item', [slide('live'), slide('next')]]]);
    fixture.elements = new Map([['next', [image('a')]]]);
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    for (const delay of [250, 500, 1000]) {
      const warm = fixture.imageWarms.at(-1)!;
      act(() => warm.notify('evicted'));
      expect(warm.release).toHaveBeenCalledOnce();
      const count = fixture.imageWarms.length;
      act(() => vi.advanceTimersByTime(delay - 1));
      expect(fixture.imageWarms).toHaveLength(count);
      act(() => vi.advanceTimersByTime(1));
      expect(fixture.imageWarms).toHaveLength(count + 1);
    }
    act(() => fixture.imageWarms.at(-1)!.notify('evicted'));
    act(() => vi.advanceTimersByTime(10_000));
    expect(fixture.imageWarms).toHaveLength(4);
    fixture.elements = new Map([['next', [image('a'), image('b')]]]);
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.imageWarms.slice(-2).map((warm) => warm.src)).toEqual(['a', 'b']);
    act(() => fixture.imageWarms.at(-1)!.notify('evicted'));
    view.unmount();
    act(() => vi.advanceTimersByTime(10_000));
    expect(fixture.imageWarms).toHaveLength(6);
  });

  it('warms a browsed item independently of Program and updates tiers without retaining hidden content', () => {
    fixture.navigation.currentItemRef = other;
    fixture.items = new Map([['item', [slide('live'), slide('next'), slide('second')]], ['other', [slide('browsed')]]]);
    fixture.elements = new Map([['next', [image('next')]], ['second', [image('second')]], ['browsed', [image('selected')]]]);
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.imageWarms.map((warm) => warm.src)).toEqual(['next', 'selected', 'second']);
    fixture.slides = { ...fixture.slides, liveSlideIndex: 1 };
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.imageWarms.find((warm) => warm.src === 'second')?.setOptions).toHaveBeenCalledWith({ tier: 'T1', graceMs: 3000 });
    expect(fixture.imageWarms.find((warm) => warm.src === 'next')?.release).toHaveBeenCalledOnce();
    fixture.navigation.currentItemRef = null;
    fixture.items = new Map();
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.imageWarms.find((warm) => warm.src === 'selected')?.release).toHaveBeenCalledOnce();
  });

  it('prioritizes nested selected videos and stage backgrounds, replacing changed claims', () => {
    fixture.navigation.currentItemRef = other;
    fixture.items = new Map([['item', [slide('live')]], ['other', [slide('browsed')]]]);
    fixture.elements = new Map([['browsed', [
      renderingElement('group', 'group', { children: [video('selected-video'), image('selected-image')] }),
    ]]]);
    fixture.stageId = 'stage';
    fixture.stages.set('stage', {
      id: 'stage', slideId: 'stage-slide', name: 'Stage', width: 800, height: 450,
      background: { type: 'video', src: 'stage-background', mediaAssetId: null, fit: 'cover' },
      elements: [video('stage-video')], order: 0, createdAt: '', updatedAt: '',
    });
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.videoClaims.map(({ key, src }) => [key, src])).toEqual([
      ['show:node:selected-video', 'selected-video'], ['stage:background:stage', 'stage-background'],
    ]);
    fixture.navigation.currentItemRef = item;
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.videoClaims.slice(-2).map(({ key, src }) => [key, src])).toEqual([
      ['stage:background:stage', 'stage-background'], ['stage:node:stage-video', 'stage-video'],
    ]);
    fixture.stages = new Map([['stage', { ...fixture.stages.get('stage')!, background: null }]]);
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.videoClaims.slice(-2).map(({ key, src }) => [key, src])).toEqual([
      ['stage:background:stage', 'stage-background'], ['stage:node:stage-video', 'stage-video'],
    ]);
    expect(fixture.videoClaims.filter((warm) => warm.release.mock.calls.length === 0).map(({ key }) => key)).toEqual(['stage:node:stage-video']);
    view.unmount();
    expect(fixture.videoClaims.every((warm) => warm.release.mock.calls.length === 1)).toBe(true);
  });

  it('loads nothing for a background that is already playing, or for a slide Preview already shows', () => {
    const motion = (id: string, src: string) => ({ ...slide(id), background: { type: 'video' as const, src, mediaAssetId: null, fit: 'cover' as const } });
    const claims = () => fixture.videoClaims.filter((warm) => warm.release.mock.calls.length === 0).map(({ key, src }) => [key, src]);
    fixture.items = new Map([['item', [motion('live', 'loop'), motion('next', 'loop'), motion('third', 'other'), slide('last')]]]);
    fixture.elements = new Map([['next', [video('clip')]]]);
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(claims()).toEqual([['show:node:clip', 'clip'], ['monitor:node:clip', 'clip']]);
    fixture.slides = { ...fixture.slides, currentSlideIndex: 1 };
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(claims()).toEqual([['show:node:clip', 'clip'], ['show:background:third', 'other']]);
    fixture.slides = { ...fixture.slides, liveSlideIndex: 1 };
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(claims()).toEqual([['show:background:third', 'other'], ['monitor:background:third', 'other']]);
    expect(fixture.videoSources).toEqual([]);
  });

  it('filters selected cross-item video and mismatched assets while cancelling obsolete retry timers', () => {
    vi.useFakeTimers();
    fixture.navigation.currentItemRef = other;
    fixture.items = new Map([['item', [slide('live'), slide('next')]], ['other', [slide('browsed')]]]);
    fixture.elements = new Map([
      ['next', [image('next')]],
      ['browsed', [image('wrong-type'), video('selected-video')]],
    ]);
    fixture.assets = [renderingAsset('wrong-type', 'audio')];
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.imageWarms.map((warm) => warm.src)).toEqual(['next']);
    act(() => fixture.imageWarms[0]!.notify('evicted'));
    fixture.elements = new Map([['next', [image('replacement')]]]);
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    act(() => vi.advanceTimersByTime(1000));
    expect(fixture.imageWarms.map((warm) => warm.src)).toEqual(['next', 'replacement']);
  });
});

describe('overlay standby', () => {
  const sized = (id: string, width: number, height: number): MediaAsset => ({ ...renderingAsset(id), width, height });

  it('expects overlays shown or pointed at first, then those automations show, then the panel order', () => {
    const overlays = ['a', 'b', 'c', 'd'].map((id) => overlayOf(id));
    const order = orderStandbyOverlays({ overlays, cues: [showsOverlay('c'), showsOverlay('gone')], expectedIds: ['d', 'deleted'] });
    expect(order.map(({ id }) => id)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('keeps pictures ready in what slides leave of the cache, whole overlays only', () => {
    const mediaAssets = [
      ...['a', 'b', 'c', 'next'].map((id) => sized(id, 3840, 2160)), sized('poster', 8000, 4500), sized('logo', 100, 100),
    ];
    const plan = (overlays: Overlay[], slides: string[] = []) => planStandbyImages({
      overlays, mediaAssets, plannedWarmImages: slides.map((mediaKey) => ({ mediaKey, tier: 'T1' })),
    });
    const overlays = [
      overlayOf('a', image('a')), overlayOf('poster', image('poster'), image('logo')), overlayOf('b', image('b')),
      overlayOf('c', image('c')), overlayOf('logo', image('logo'), video('clip')),
    ];
    // Two 4K pictures take 63 of the 64 MB. Even a logo counts as one.
    expect(plan(overlays)).toEqual(['a', 'b']);
    expect(plan(overlays.slice(4))).toEqual(['logo']);
    // Two for slides leave room for one more. The one an overlay shares with them costs nothing.
    expect(plan(overlays, ['b', 'next'])).toEqual(['a', 'b', 'logo']);
    // The picture expected on the media layer goes before all overlays.
    expect(planStandbyImages({ expectedImage: 'c', overlays, mediaAssets, plannedWarmImages: [] })).toEqual(['c', 'a']);
    expect(plan([overlayOf('unknown', ...Array.from({ length: 9 }, (_, index) => image(`${index}`)))])).toEqual([]);
  });

  it('follows what is shown and pointed at, shares the pictures with output windows and warms videos slides leave room for', () => {
    fixture.overlays = [overlayOf('a', image('a')), overlayOf('b', image('b'), video('b-clip')), overlayOf('c', video('c-clip'), video('d-clip'))];
    const view = render(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    const claims = () => fixture.videoClaims.filter((warm) => warm.release.mock.calls.length === 0).map(({ key }) => key);
    expect(fixture.standby).toEqual(['a', 'b']);
    expect(claims()).toEqual(['show:node:b-clip', 'show:node:c-clip']);
    act(() => expectOverlays(['b']));
    expect(fixture.standby).toEqual(['b', 'a']);
    expect(useOverlayStandbyStore.getState().images).toEqual(['b', 'a']);

    fixture.layers = { ...fixture.layers, activeOverlays: [{ overlay: fixture.overlays[1]! }] };
    fixture.items = new Map([['item', [slide('live'), slide('next')]]]);
    fixture.elements = new Map([['next', [video('next-clip')]]]);
    view.rerender(<MediaResidencyBoundary>Ready</MediaResidencyBoundary>);
    expect(fixture.standby).toEqual(['b', 'a']);
    expect(claims()).toEqual(['show:node:next-clip', 'monitor:node:next-clip']);
  });
});
