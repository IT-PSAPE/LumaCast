import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, Slide, SlideElement } from '@lumacast/composition';
import { CanvasProvider, useElementActions, useElementData, useElements, useSelectedElementIds } from '../../../../../../apps/cast/renderer/contexts/canvas/canvas-context';

// Real CanvasProvider: a draft change re-renders data consumers only; the
// stable actions and selected-id consumers stay put.

const mocks = vi.hoisted(() => {
  const slideA = {
    id: 'slide-a',
    background: null,
  };
  const slideB = {
    id: 'slide-b',
    background: null,
  };
  const elementA: SlideElement = {
    id: 'element-a',
    slideId: 'slide-a',
    type: 'shape',
    x: 0,
    y: 0,
    width: 120,
    height: 80,
    rotation: 0,
    opacity: 1,
    zIndex: 0,
    layer: 'content',
    payload: {
      fillEnabled: true,
      fillColor: '#FFFFFF',
      strokeEnabled: false,
      locked: false,
      visible: true,
      flipX: false,
      flipY: false,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as never;
  const elementB: SlideElement = {
    ...elementA,
    id: 'element-b',
    slideId: 'slide-b',
    x: 10,
  } as SlideElement;

  function createEditorSource(slideId: 'slide-a' | 'slide-b') {
    const slide = slideId === 'slide-a' ? slideA : slideB;
    const elements = slideId === 'slide-a' ? [elementA] : [elementB];
    return {
      mode: 'item-editor' as const,
      editable: true,
      hasSource: true,
      entityId: slideId,
      historyKey: slideId,
      frame: slide,
      elements,
      replaceElements: vi.fn(),
      meta: {
        slideId,
      },
    };
  }

  return {
    activeEditorSource: createEditorSource('slide-a'),
    slideA,
    slideB,
    replaceSlideElements: vi.fn(),
    setStatusText: vi.fn(),
    mutatePatch: vi.fn(),
    selectionState: {
      primarySelectedElementId: null,
      selectedElementIds: [] as string[],
      selectedElement: null,
      selectElement: vi.fn(),
      selectElements: vi.fn(),
      toggleElementSelection: vi.fn(),
      clearSelection: vi.fn(),
    },
    inspectorState: {
      elementDraft: null,
      elementPayloadDraft: null,
      lockAspectRatio: false,
      setElementDraft: vi.fn(),
      setElementPayloadDraft: vi.fn(),
      setLockAspectRatio: vi.fn(),
    },
    inspectorInput: null as unknown,
    historyState: {
      commitElementUpdates: vi.fn().mockResolvedValue(undefined),
      nudgeSelection: vi.fn(),
      copySelection: vi.fn(),
      pasteSelection: vi.fn().mockResolvedValue(undefined),
      duplicateSelection: vi.fn().mockResolvedValue(undefined),
      undo: vi.fn(),
      redo: vi.fn(),
      pushHistorySnapshot: vi.fn(),
    },
    elementCommands: {
      createText: vi.fn(),
      createShape: vi.fn(),
      createFromMedia: vi.fn(),
      createOverlay: vi.fn(),
      toggleOverlay: vi.fn(),
      importMedia: vi.fn(),
      deleteMedia: vi.fn(),
      changeMediaSrc: vi.fn(),
    },
    mediaAssets: [] as MediaAsset[],
    liveSlidesById: new Map<string, Slide>([
      ['slide-a', slideA as Slide],
      ['slide-b', slideB as Slide],
    ]),
    liveElementsBySlideId: new Map<string, SlideElement[]>(),
    currentItemRef: null as { id: string; type: 'presentation' | 'lyric' } | null,
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({
    mutatePatch: mocks.mutatePatch,
    setStatusText: mocks.setStatusText,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentItemRef: mocks.currentItemRef,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({
    getSlideElements: vi.fn(() => []),
    replaceSlideElements: mocks.replaceSlideElements,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationRenderLayer: () => ({
    mediaLayerAsset: null,
    videoLayerAsset: null,
    videoLayerPlayback: {
      autoplay: true,
      loop: true,
      muted: false,
      playbackRate: 1,
    },
    activeOverlays: [],
    contentLayerVisible: true,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    currentSlide: mocks.slideB,
    liveSlide: mocks.slideB,
    liveElements: [],
    slideElementsById: new Map([
      ['slide-a', [mocks.activeEditorSource.elements[0]]],
      ['slide-b', [{ ...mocks.activeEditorSource.elements[0], id: 'slide-b-view', slideId: 'slide-b' }]],
    ]),
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({
    slides: [mocks.slideA, mocks.slideB],
    slideElementsBySlideId: new Map(),
    liveSlidesById: mocks.liveSlidesById,
    liveSlideElementsBySlideId: mocks.liveElementsBySlideId,
    mediaAssets: mocks.mediaAssets,
    resolveElementsForSlide: (_slideId: string, elements: SlideElement[]) => elements,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({
    state: {
      workbenchMode: 'edit',
    },
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/timers/timers-context', () => ({
  useTimers: () => ({ readings: {} }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/canvas/use-active-editor-source', () => ({
  useActiveEditorSource: () => mocks.activeEditorSource,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/element/use-element-commands', () => ({
  useElementCommands: () => mocks.elementCommands,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/element/use-element-history', () => ({
  useElementHistory: () => mocks.historyState,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/element/use-element-inspector-sync', () => ({
  useElementInspectorSync: (input: unknown) => {
    mocks.inspectorInput = input;
    return mocks.inspectorState;
  },
}));

vi.mock('@lumacast/canvas', () => ({
  useElementSelection: () => mocks.selectionState,
}));

vi.mock('../../../../../../apps/cast/renderer/rendering/build-render-scene', () => ({
  buildRenderScene: (frame: { id: string } | null, elements: SlideElement[]) => ({
    sceneId: frame?.id ?? 'empty',
    slide: frame ?? { id: 'empty', background: null },
    width: 1920,
    height: 1080,
    nodes: elements,
  }),
  buildLayeredRenderScene: ({ slide, overlays }: { slide: { id: string } | null; overlays: unknown[] }) => ({
    sceneId: slide?.id ?? 'empty',
    slide: slide ?? { id: 'empty', background: null },
    width: 1920,
    height: 1080,
    nodes: overlays,
  }),
  buildThumbnailScene: (
    slide: { id: string; background?: unknown } | null,
    elements: SlideElement[],
    options: { proxyMediaBySource?: ReadonlyMap<string, string> } = {},
  ) => (
    slide ? {
      sceneId: slide.id,
      slide,
      width: 640,
      height: 360,
      nodes: elements.map((element) => {
        const src = element.type === 'image' || element.type === 'video'
          ? (element.payload as { src?: string }).src ?? null
          : null;
        return {
          id: element.id,
          element,
          proxyMediaKey: src ? options.proxyMediaBySource?.get(src) ?? null : null,
        };
      }),
    } : null
  ),
}));


const renders = { actions: 0, ids: 0, data: 0, merged: 0 };
let latestActions: ReturnType<typeof useElementActions> | null = null;
let latestMerged: ReturnType<typeof useElements> | null = null;

function ActionsConsumer() { latestActions = useElementActions(); renders.actions += 1; return null; }
function IdsConsumer() { useSelectedElementIds(); renders.ids += 1; return null; }
function DataConsumer() { useElementData(); renders.data += 1; return null; }
function MergedConsumer() { latestMerged = useElements(); renders.merged += 1; return null; }

afterEach(cleanup);

describe('CanvasProvider render isolation', () => {
  it('re-renders only data consumers when a draft element changes', () => {
    for (const key of Object.keys(renders) as (keyof typeof renders)[]) renders[key] = 0;
    render(
      <CanvasProvider>
        <ActionsConsumer />
        <IdsConsumer />
        <DataConsumer />
        <MergedConsumer />
      </CanvasProvider>,
    );
    const before = { ...renders };
    const actionsBefore = latestActions!;
    const deleteBefore = actionsBefore.deleteSelected;

    act(() => { latestActions!.setDraftElements({ 'element-a': { x: 90 } }); });

    expect(renders.data).toBeGreaterThan(before.data);
    expect(renders.merged).toBeGreaterThan(before.merged);
    expect(renders.actions).toBe(before.actions);
    expect(renders.ids).toBe(before.ids);
    expect(latestActions).toBe(actionsBefore);
    expect(latestActions!.deleteSelected).toBe(deleteBefore);
    expect(latestMerged!.draftElements['element-a']).toEqual({ x: 90 });
    expect(latestMerged!.effectiveElements.find((element) => element.id === 'element-a')?.x).toBe(90);
  });

  it('exposes the full merged shape through useElements', () => {
    render(<CanvasProvider><MergedConsumer /><ActionsConsumer /></CanvasProvider>);
    expect(latestMerged).toMatchObject({ selectedElementIds: [], isCanvasInteracting: false, lockAspectRatio: false });
    for (const key of Object.keys(latestActions!) as (keyof typeof latestActions)[]) {
      expect(latestMerged![key]).toBe(latestActions![key]);
    }
    expect(typeof latestMerged!.groupSelection).toBe('function');
    expect(typeof latestMerged!.cutSelection).toBe('function');
  });
});
