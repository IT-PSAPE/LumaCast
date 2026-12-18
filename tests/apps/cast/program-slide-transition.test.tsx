// @vitest-environment jsdom
import { createContext, useContext, type ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ItemRef, Slide, SlideElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { useSlideSelection, type SlideSelectionState } from '../../../apps/cast/renderer/contexts/slide/use-slide-selection';
import { useCanvasScenes } from '../../../apps/cast/renderer/contexts/canvas/use-canvas-scenes';
import { SceneContextsProvider, useRenderScenes } from '../../../apps/cast/renderer/contexts/canvas/scene-contexts';
import { useLayerPlayback } from '../../../apps/cast/renderer/contexts/playback/use-layer-playback';
import { getSlideVisualState } from '../../../apps/cast/renderer/utils/slides';

const fixture = vi.hoisted(() => ({
  slides: [] as Slide[],
  elements: new Map<string, SlideElement[]>(),
  liveElements: new Map<string, SlideElement[]>(),
  output: null as ItemRef | null,
  armVersion: 0,
  snapshot: {} as object,
  proxy: new Map<string, string>(),
}));
const item: ItemRef = { type: 'presentation', id: 'presentation' };
const SelectionContext = createContext<SlideSelectionState | null>(null);
const LayerContext = createContext<ReturnType<typeof useLayerPlayback> | null>(null);
const clearOutputItem = vi.fn(() => { fixture.output = null; });
const emptyMedia = new Map();
const emptyOverlays = new Map();
const videoLayerPlayback = { autoplay: true, loop: true, muted: true, playbackRate: 1 };
const setStatusText = () => {};
const record = () => {};

vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentItemRef: item, currentPlaylistEntryId: 'entry', currentPlaylistItemRef: item,
    currentOutputPlaylistEntryId: fixture.output ? 'entry' : null, currentOutputItemRef: fixture.output,
    isDetachedDeckBrowser: false, clearOutputItem, selectPlaylistEntry: vi.fn(), selectPlaylistItem: vi.fn(),
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.snapshot }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ snapshot: fixture.snapshot }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: ItemRef) => `${ref.type}:${ref.id}`,
  useProjectContent: (options?: { includeThemeDrafts?: boolean }) => {
    const slides = fixture.slides;
    return {
      slidesForItemRef: (ref: ItemRef | null) => ref?.id === item.id ? slides : [],
      liveSlidesById: new Map(slides.map((slide) => [slide.id, slide])),
      liveSlideElementsBySlideId: options?.includeThemeDrafts === false ? fixture.elements : fixture.liveElements,
      overlaysById: new Map(),
      resolveElementsForSlide: (_id: string, elements: SlideElement[]) => elements,
    };
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => {
    const selection = useContext(SelectionContext);
    if (!selection) throw new Error('Missing selection');
    return selection;
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ getSlideElements: () => [] }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationRenderLayer: () => {
    const layers = useContext(LayerContext);
    if (!layers) throw new Error('Missing layers');
    return { ...layers, videoLayerPlayback };
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: 'item-editor' } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({
  useTimers: () => ({ readings: {} }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({
  useMediaProxyMap: () => fixture.proxy,
}));

const slide: Slide = {
  id: 'a', backgroundSource: 'local', presentationId: 'presentation', lyricId: null,
  presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null,
  stageId: null, kind: 'presentation', width: 1920, height: 1080, notes: 'A notes', order: 0,
  createdAt: '', updatedAt: '',
};
const slideB: Slide = { ...slide, id: 'b', notes: 'B notes', order: 1 };
const slideC: Slide = { ...slide, id: 'c', notes: 'C notes', order: 2 };
function text(slideId: string, value: string): SlideElement {
  return {
    id: `${slideId}-text`, slideId, type: 'text', x: 0, y: 0, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    payload: { text: value, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
    createdAt: '', updatedAt: '',
  };
}
const input = {
  activeEditorSource: { frame: slide } as ActiveEditorSource,
  baseElements: [], effectiveElements: [], draftElements: {}, isDeckEdit: false, currentDeckSlideId: null,
};
function Scenes({ children }: { children: ReactNode }) {
  const scenes = useCanvasScenes(input);
  return <SceneContextsProvider value={scenes}>{children}</SceneContextsProvider>;
}
function Wrapper({ children }: { children: ReactNode }) {
  const selection = useSlideSelection();
  const layers = useLayerPlayback({
    setStatusText, record, clearOutputItem, currentOutputItemRef: fixture.output,
    outputArmVersion: fixture.armVersion, mediaAssetsById: emptyMedia, overlaysById: emptyOverlays,
  });
  return (
    <SelectionContext.Provider value={selection}>
      <LayerContext.Provider value={layers}><Scenes>{children}</Scenes></LayerContext.Provider>
    </SelectionContext.Provider>
  );
}

afterEach(() => { cleanup(); clearOutputItem.mockClear(); });

it('discards the deleted Program slide and badges the new take through Save in Edit', () => {
  fixture.slides = [slide, slideB];
  fixture.elements = new Map([['a', [text('a', 'A saved')]], ['b', [text('b', 'B saved')]]]);
  fixture.liveElements = new Map([['a', [text('a', 'A draft')]], ['b', [text('b', 'B draft')]]]);
  fixture.output = item;
  fixture.snapshot = {};
  const { result, rerender } = renderHook(() => {
    const selection = useContext(SelectionContext)!;
    const scenes = useRenderScenes();
    const badges = selection.slides.map((candidate, index) => getSlideVisualState(
      index, candidate.id === selection.browsedLiveSlideId ? index : -1, selection.currentSlideIndex,
      selection.slideElementsById.get(candidate.id) ?? [],
    ));
    return { selection, scenes, badges };
  }, { wrapper: Wrapper });
  act(() => result.current.selection.updateLiveSelection('presentation:presentation', 'a'));
  expect(result.current.scenes.programScene.slide.id).toBe('a');
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('A saved');
  expect(result.current.badges).toEqual(['live', 'queued']);
  const oldCommit = result.current.scenes.commitProgramScene;

  fixture.slides = [slideB];
  fixture.snapshot = {};
  rerender();
  expect(clearOutputItem).toHaveBeenCalledTimes(1);
  expect(result.current.scenes.programScene.slide.id).not.toBe('a');
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBeNull();
  expect(result.current.selection.browsedLiveSlideId).toBeNull();
  expect(result.current.badges).not.toContain('live');

  fixture.output = item;
  act(() => result.current.selection.updateLiveSelection('presentation:presentation', 'b'));
  expect(result.current.scenes.programScene.slide.id).toBe('b');
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('B saved');
  expect(result.current.selection.browsedLiveSlideId).toBe('b');
  expect(result.current.badges).toEqual(['live']);

  fixture.elements = new Map([['b', [text('b', 'B published')]]]);
  fixture.liveElements = new Map([['b', [text('b', 'B unsaved draft')]]]);
  fixture.snapshot = {};
  rerender();
  act(() => oldCommit());
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('B saved');
  act(() => result.current.scenes.commitProgramScene());
  expect(result.current.scenes.programScene.slide.id).toBe('b');
  expect(result.current.scenes.programScene.nodes[0].element).toEqual(text('b', 'B published'));
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('B published');
  expect(result.current.selection.browsedLiveSlideId).toBe('b');
  expect(result.current.badges).toEqual(['live']);
});

it('shows a new take after Clear All in Edit and honors an explicit content clear', () => {
  fixture.slides = [slide, slideB, slideC];
  fixture.elements = new Map([
    ['a', [text('a', 'A saved')]], ['b', [text('b', 'B saved')]], ['c', [text('c', 'C saved')]],
  ]);
  fixture.liveElements = new Map([
    ['a', [text('a', 'A draft')]], ['b', [text('b', 'B draft')]], ['c', [text('c', 'C draft')]],
  ]);
  fixture.output = item;
  fixture.armVersion = 1;
  const { result, rerender } = renderHook(() => ({
    selection: useContext(SelectionContext)!,
    layers: useContext(LayerContext)!,
    scenes: useRenderScenes(),
  }), { wrapper: Wrapper });
  act(() => result.current.selection.updateLiveSelection('presentation:presentation', 'a'));
  expect(result.current.scenes.programScene.nodes[0].element).toEqual(text('a', 'A saved'));

  act(() => result.current.layers.layers.clearAllLayers());
  expect(result.current.layers.contentLayerVisible).toBe(false);
  expect(result.current.selection.browsedLiveSlideId).toBeNull();
  expect(result.current.scenes.programScene.nodes).toEqual([]);

  fixture.output = item;
  fixture.armVersion += 1;
  act(() => result.current.selection.updateLiveSelection('presentation:presentation', 'c'));
  expect(result.current.layers.contentLayerVisible).toBe(true);
  expect(result.current.selection.browsedLiveSlideId).toBe('c');
  expect(result.current.scenes.programScene.slide.id).toBe('c');
  expect(result.current.scenes.programScene.nodes[0].element).toEqual(text('c', 'C saved'));
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('C saved');

  fixture.elements = new Map(fixture.elements).set('c', [text('c', 'C published')]);
  fixture.snapshot = {};
  rerender();
  act(() => result.current.scenes.commitProgramScene());
  expect(result.current.scenes.programScene.nodes[0].element).toEqual(text('c', 'C published'));
  expect(result.current.scenes.programSlideBinding.currentSlideText).toBe('C published');

  act(() => result.current.layers.layers.clearLayer('content'));
  expect(result.current.layers.contentLayerVisible).toBe(false);
  expect(result.current.selection.browsedLiveSlideId).toBeNull();
  expect(result.current.scenes.programScene.nodes).toEqual([]);
});
