// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import type { Slide, SlideElement } from '@lumacast/composition';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useCanvasScenes } from '../../../apps/cast/renderer/contexts/canvas/use-canvas-scenes';

const fixture = vi.hoisted(() => ({
  current: null as Slide | null, frames: new Map<string, Slide>(), live: new Map<string, SlideElement[]>(),
  staged: new Map<string, SlideElement[]>(), proxy: new Map<string, string>(),
  snapshot: {}, resolve: vi.fn((_: string, elements: SlideElement[]) => elements),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: fixture.snapshot }) }));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({ useAppStore: { getState: () => ({ snapshot: fixture.snapshot }) } }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    currentSlide: fixture.current, liveSlide: fixture.current, nextLiveSlide: null,
    liveElements: fixture.current ? fixture.live.get(fixture.current.id) : [],
    slideElementsById: fixture.live,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    liveSlidesById: fixture.frames, liveSlideElementsBySlideId: fixture.live,
    resolveElementsForSlide: fixture.resolve, overlaysById: new Map(),
    slidesForItemRef: () => [...fixture.frames.values()],
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ getSlideElements: (id: string) => fixture.staged.get(id) ?? [] }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationRenderLayer: () => ({
    mediaLayerAsset: null, videoLayerAsset: null, videoLayerPlayback: {},
    activeOverlays: [], contentLayerVisible: true,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: { workbenchMode: 'item-editor' } }) }));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => ({ readings: {} }) }));
vi.mock('../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => fixture.proxy }));

function slide(id: string): Slide {
  return { id, presentationId: 'p', lyricId: null, presentationThemeId: null, lyricThemeId: null, overlayThemeId: null,
    overlayId: null, stageId: null, kind: 'presentation', width: 1920, height: 1080, notes: '',
    order: 0, backgroundSource: 'local', createdAt: '', updatedAt: '' };
}
function useScenes() {
  const base = fixture.current ? fixture.staged.get(fixture.current.id) ?? [] : [];
  const effective = base.map((e) => ({ ...e, x: 40 }));
  return useCanvasScenes({
    activeEditorSource: { frame: fixture.current } as ActiveEditorSource,
    baseElements: base, effectiveElements: effective, draftElements: Object.fromEntries(base.map((e) => [e.id, { x: 55 }])),
    isDeckEdit: true, currentDeckSlideId: fixture.current?.id ?? null,
  });
}
beforeEach(() => {
  fixture.current = slide('first');
  fixture.frames = new Map([['first', fixture.current], ['next', slide('next')]]);
  fixture.live = new Map([['first', [{ ...createTextElement('first'), x: 10 }]], ['next', [createTextElement('next')]]]);
  fixture.staged = new Map([['first', [{ ...fixture.live.get('first')![0], x: 20 }]], ['next', [{ ...fixture.live.get('next')![0], x: 30 }]]]);
  fixture.proxy = new Map();
  fixture.resolve.mockClear();
});
afterEach(cleanup);

describe('canvas thumbnails and draft scenes', () => {
  it('renders draft edits in the editor while list and show thumbnails remain persisted', () => {
    const { result } = renderHook(useScenes);
    expect(result.current.editScene.nodes[0].element.x).toBe(55);
    expect(result.current.getThumbnailScene('first', 'deck-editor')?.nodes[0].element.x).toBe(40);
    expect(result.current.getThumbnailScene('next', 'deck-editor')?.nodes[0].element.x).toBe(30);
    expect(result.current.getThumbnailScene('first', 'list')?.nodes[0].element.x).toBe(10);
    expect(result.current.getThumbnailScene('missing', 'show')).toBeNull();
  });

  it('reuses persisted thumbnails until frame, elements or media proxy changes', () => {
    const { result, rerender } = renderHook(useScenes);
    const first = result.current.getThumbnailScene('first', 'show');
    expect(result.current.getThumbnailScene('first', 'list')).toBe(first);
    fixture.proxy = new Map([['source', 'proxy']]);
    rerender();
    const withProxy = result.current.getThumbnailScene('first', 'show');
    expect(withProxy).not.toBe(first);
    fixture.live.set('first', [{ ...fixture.live.get('first')![0], x: 99 }]);
    rerender();
    const withElement = result.current.getThumbnailScene('first', 'show');
    expect(withElement?.nodes[0].element.x).toBe(99);
    expect(withElement).not.toBe(withProxy);
    fixture.frames = new Map([['next', fixture.frames.get('next')!]]);
    rerender();
    expect(result.current.getThumbnailScene('first', 'show')).toBeNull();
  });
});
