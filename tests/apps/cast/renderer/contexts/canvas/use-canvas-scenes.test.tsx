import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { WorkbenchMode } from '../../../../../../apps/cast/renderer/types/ui';

// What LumaCast has on air is frozen while the operator edits (the edit screens repaint their own copy of it). Stream
// is not editing: the program keeps following the live slide there, exactly as in Show.

const fakes = vi.hoisted(() => ({
  mode: 'show' as string,
  slides: {
    currentSlide: null as unknown,
    liveSlide: { id: 'live-1' } as { id: string } | null,
    liveElements: [] as unknown[],
    slideElementsById: new Map<string, unknown[]>(),
  },
  proxyMap: new Map<string, string>(),
  projectContent: {
    liveSlideElementsBySlideId: new Map<string, unknown[]>(),
    liveSlidesById: new Map<string, unknown>(),
    resolveElementsForSlide: (_id: string, elements: unknown[]) => elements,
  },
  layer: { mediaLayerAsset: null, videoLayerAsset: null, videoLayerPlayback: null, activeOverlays: [] as unknown[], contentLayerVisible: true },
  readings: {},
  deckEditor: { getSlideElements: () => [] as unknown[] },
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fakes.mode } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => fakes.slides }));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => fakes.projectContent }));
vi.mock('../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({ useDeckEditor: () => fakes.deckEditor }));
vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ usePresentationRenderLayer: () => fakes.layer }));
vi.mock('../../../../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => ({ readings: fakes.readings }) }));
vi.mock('../../../../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({ useMediaProxyMap: () => fakes.proxyMap }));
vi.mock('../../../../../../apps/cast/renderer/rendering/build-render-scene', () => ({
  buildLayeredRenderScene: (input: { slide: { id: string } | null }) => ({ layered: true, slideId: input.slide?.id ?? null }),
  buildRenderScene: () => ({ edit: true }),
  buildThumbnailScene: () => ({ thumbnail: true }),
}));

import { useCanvasScenes } from '../../../../../../apps/cast/renderer/contexts/canvas/use-canvas-scenes';

afterEach(() => {
  cleanup();
  fakes.mode = 'show';
  fakes.slides.liveSlide = { id: 'live-1' };
});

function renderScenes() {
  return renderHook(() => useCanvasScenes({
    activeEditorSource: { frame: null } as never,
    baseElements: [],
    effectiveElements: [],
    draftElements: {},
    isDeckEdit: false,
    currentDeckSlideId: null,
  }));
}

function goLive(view: ReturnType<typeof renderScenes>, slideId: string) {
  fakes.slides.liveSlide = { id: slideId };
  view.rerender();
}

function setMode(view: ReturnType<typeof renderScenes>, mode: WorkbenchMode) {
  fakes.mode = mode;
  view.rerender();
}

describe('useCanvasScenes — the program while the mode changes', () => {
  it('follows the live slide in Show', () => {
    const view = renderScenes();
    goLive(view, 'live-2');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-2' });
  });

  it('keeps following the live slide in Stream: Stream is not editing', () => {
    const view = renderScenes();
    setMode(view, 'stream');
    goLive(view, 'live-2');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-2' });
    goLive(view, 'live-3');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-3' });
  });

  it('unfreezes straight away when coming back from an editor to Stream', () => {
    const view = renderScenes();
    setMode(view, 'item-editor');
    goLive(view, 'live-2');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-1' });
    setMode(view, 'stream');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-2' });
  });

  it('still freezes the program while an editor is open (the control for the cases above)', () => {
    const view = renderScenes();
    setMode(view, 'item-editor');
    goLive(view, 'live-2');
    expect(view.result.current.programScene).toMatchObject({ slideId: 'live-1' });
  });
});
