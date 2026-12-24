// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Overlay, Slide, SlideElement, TextBinding, TimerReading } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { useCanvasScenes } from '../../../apps/cast/renderer/contexts/canvas/use-canvas-scenes';
import { SceneContextsProvider, useProgramScene, useRenderScenes } from '../../../apps/cast/renderer/contexts/canvas/scene-contexts';
import { useProgramBindingValue, useStageBindingValue } from '../../../apps/cast/renderer/features/playback/use-stage-scene';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { BindingProvider } from '../../../packages/canvas/src/binding-context';
import { useResolvedText } from '../../../packages/canvas/src/use-resolved-text';

const fixture = vi.hoisted(() => ({
  mode: 'item-editor',
  renderedSnapshot: {} as object,
  storeSnapshot: {} as object,
  slide: null as Slide | null,
  elements: [] as SlideElement[],
  liveElements: [] as SlideElement[],
  nextSlide: null as Slide | null,
  nextElements: [] as SlideElement[],
  liveNextElements: [] as SlideElement[],
  overlays: [] as Array<{ overlay: Overlay; stackOrder: number; startedAt: number }>,
  proxy: new Map<string, string>(),
  readings: {} as Record<string, TimerReading>,
}));

vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: fixture.renderedSnapshot }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ snapshot: fixture.storeSnapshot }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: (options?: { includeThemeDrafts?: boolean }) => ({
    liveSlidesById: new Map([fixture.slide, fixture.nextSlide].flatMap((slide) => slide ? [[slide.id, slide] as const] : [])),
    liveSlideElementsBySlideId: new Map([
      ...(fixture.slide ? [[fixture.slide.id, options?.includeThemeDrafts === false ? fixture.elements : fixture.liveElements] as const] : []),
      ...(fixture.nextSlide ? [[fixture.nextSlide.id, options?.includeThemeDrafts === false ? fixture.nextElements : fixture.liveNextElements] as const] : []),
    ]),
    slidesForItemRef: () => [fixture.slide, fixture.nextSlide].filter((slide): slide is Slide => slide !== null),
    overlaysById: new Map(fixture.overlays.map((layer) => [layer.overlay.id, layer.overlay])),
    resolveElementsForSlide: (_id: string, elements: SlideElement[]) => elements,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    currentSlide: fixture.slide, liveSlide: fixture.slide, liveElements: fixture.liveElements,
    nextLiveSlide: fixture.nextSlide, nextLiveElements: fixture.liveNextElements,
    slideElementsById: new Map(),
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ getSlideElements: () => [] }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePresentationRenderLayer: () => ({
    mediaLayerAsset: null, videoLayerAsset: null, videoLayerPlayback: {},
    activeOverlays: fixture.overlays, contentLayerVisible: true,
  }),
  useStagePlayback: () => ({ currentStageId: null, message: null }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({
  useTimers: () => ({ readings: fixture.readings }),
}));
vi.mock('../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({
  useMediaProxyMap: () => fixture.proxy,
}));

const slide: Slide = {
  id: 'slide', backgroundSource: 'local', presentationId: 'presentation', lyricId: null,
  presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null,
  stageId: null, kind: 'presentation', width: 1920, height: 1080, notes: '', order: 0,
  createdAt: '', updatedAt: '',
};

function text(id: string, value: string): SlideElement {
  return {
    id, slideId: slide.id, type: 'text', x: 0, y: 0, width: 100, height: 50, rotation: 0,
    opacity: 1, zIndex: 0, layer: 'content',
    payload: { text: value, fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left' },
    createdAt: '', updatedAt: '',
  };
}

const input = {
  activeEditorSource: { frame: slide } as ActiveEditorSource,
  baseElements: [], effectiveElements: [], draftElements: {}, isDeckEdit: false, currentDeckSlideId: null,
};

function ProgramBindings({ children }: { children: ReactNode }) {
  const binding = useProgramBindingValue(useProgramScene());
  return <BindingProvider value={binding}>{children}</BindingProvider>;
}

function SceneWrapper({ children }: { children: ReactNode }) {
  const scenes = useCanvasScenes(input);
  return <SceneContextsProvider value={scenes}><ProgramBindings>{children}</ProgramBindings></SceneContextsProvider>;
}

function group(value: string): SlideElement {
  return { ...text('group', ''), type: 'group', payload: { children: [text('child', value)] } };
}

function boundText(id: string, kind: TextBinding['kind']): SlideElement {
  return {
    ...text(id, ''),
    payload: {
      text: '', fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left',
      binding: { kind, timerId: 'timer' },
    },
  };
}

beforeEach(() => {
  fixture.mode = 'item-editor';
  fixture.renderedSnapshot = {};
  fixture.storeSnapshot = fixture.renderedSnapshot;
  fixture.slide = slide;
  fixture.elements = [text('caption', 'Original')];
  fixture.liveElements = fixture.elements;
  fixture.nextSlide = null;
  fixture.nextElements = [];
  fixture.liveNextElements = [];
  fixture.overlays = [];
  fixture.readings = {};
});

afterEach(cleanup);

describe('timers', () => {
  it('changes what a scene is bound to only for a timer it shows', () => {
    fixture.mode = 'show';
    const reading = (value: string): TimerReading => ({ seconds: 10, text: value, phase: 'running', color: null });
    fixture.readings = { timer: reading('00:10'), unseen: reading('05:00') };
    const overlay: Overlay = {
      id: 'clock', slideId: 'overlay-slide', name: 'Clock', enabled: true, order: 0, elements: [boundText('overlay-timer', 'timer')],
      animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '',
    };
    fixture.overlays = [{ overlay, stackOrder: 0, startedAt: 1 }];
    const grouped: SlideElement = { ...group(''), payload: { children: [boundText('nested', 'timer')] } };
    const stage = buildRenderScene(slide, [grouped]);
    const { result, rerender } = renderHook(() => {
      const { programScene, liveScene } = useCanvasScenes(input);
      const overlayReadings = [programScene, liveScene].map(({ nodes }) => nodes.find(({ bindingOverride }) => bindingOverride)?.bindingOverride?.timerReadings);
      return { overlayReadings, stage: useStageBindingValue(stage) };
    }, { wrapper: ({ children }) => <SceneContextsProvider value={{ programSlideBinding: {} } as never}>{children}</SceneContextsProvider> });
    const first = result.current;
    expect(first.stage.timerReadings).toEqual({ timer: fixture.readings.timer });
    expect(first.overlayReadings[0]).toEqual({ timer: fixture.readings.timer });

    fixture.readings = { ...fixture.readings, unseen: reading('04:59') };
    rerender();
    expect(result.current.overlayReadings[0]).toBe(first.overlayReadings[0]);
    expect(result.current.overlayReadings[1]).toBe(first.overlayReadings[0]);
    expect(result.current.stage.timerReadings).toBe(first.stage.timerReadings);

    fixture.readings = { ...fixture.readings, timer: reading('00:09') };
    rerender();
    expect(result.current.overlayReadings.map((readings) => readings?.timer?.text)).toEqual(['00:09', '00:09']);
    expect(result.current.stage.timerReadings.timer?.text).toBe('00:09');
  });
});

describe('Program scene saves', () => {
  it('keeps overlay slide bindings committed while timers and Stage remain live', () => {
    fixture.slide = { ...slide, notes: 'Original notes' };
    fixture.nextSlide = { ...slide, id: 'next', notes: 'Next notes' };
    fixture.elements = [group('Current saved')];
    fixture.liveElements = [group('Current draft')];
    fixture.nextElements = [group('Next saved')];
    fixture.liveNextElements = [group('Next draft')];
    fixture.readings = { timer: { seconds: 10, text: '00:10', phase: 'running', color: null } };
    const overlay: Overlay = {
      id: 'bindings', slideId: 'overlay-slide', name: 'Bindings', enabled: true, order: 0,
      elements: [
        boundText('current', 'current-slide-text'), boundText('next', 'next-slide-text'),
        boundText('notes', 'slide-notes'), boundText('timer', 'timer'),
      ],
      animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '',
    };
    fixture.overlays = [{ overlay, stackOrder: 0, startedAt: 1 }];

    const { result, rerender } = renderHook(() => {
      const scenes = useRenderScenes();
      const override = (id: string) => scenes.programScene.nodes.find((node) => node.element.id === id)?.bindingOverride;
      return {
        scenes, program: useProgramBindingValue(scenes.programScene), stage: useStageBindingValue(scenes.programScene),
        current: useResolvedText({ text: '', binding: { kind: 'current-slide-text' } }, override('current')).text,
        next: useResolvedText({ text: '', binding: { kind: 'next-slide-text' } }, override('next')).text,
        notes: useResolvedText({ text: '', binding: { kind: 'slide-notes' } }, override('notes')).text,
        timer: useResolvedText({ text: '', binding: { kind: 'timer', timerId: 'timer' } }, override('timer')).text,
      };
    }, { wrapper: SceneWrapper });

    expect([result.current.current, result.current.next, result.current.notes, result.current.timer])
      .toEqual(['Current saved', 'Next saved', 'Original notes', '00:10']);
    expect(result.current.stage.currentSlideText).toBe('Current draft');
    expect(result.current.stage.nextSlideText).toBe('Next draft');

    fixture.slide = { ...slide, notes: 'Saved notes' };
    fixture.elements = [group('Current published')];
    fixture.nextElements = [group('Next published')];
    fixture.readings = { timer: { seconds: 9, text: '00:09', phase: 'running', color: null } };
    fixture.renderedSnapshot = {};
    fixture.storeSnapshot = fixture.renderedSnapshot;
    rerender();
    expect([result.current.current, result.current.next, result.current.notes, result.current.timer])
      .toEqual(['Current saved', 'Next saved', 'Original notes', '00:09']);
    act(() => result.current.scenes.commitProgramScene());
    expect([result.current.current, result.current.next, result.current.notes, result.current.timer])
      .toEqual(['Current published', 'Next published', 'Saved notes', '00:09']);
    expect(result.current.program.timerReadings).toEqual(fixture.readings);
    expect(result.current.stage.currentSlideText).toBe('Current draft');
    fixture.mode = 'show';
    rerender();
    expect([result.current.current, result.current.next, result.current.notes, result.current.timer])
      .toEqual(['Current published', 'Next published', 'Saved notes', '00:09']);
  });

  it('clears the next-slide binding when the saved slide is removed', () => {
    fixture.nextSlide = { ...slide, id: 'next' };
    fixture.nextElements = [text('next-text', 'Next')];
    fixture.liveNextElements = fixture.nextElements;
    const { result, rerender } = renderHook(() => useCanvasScenes(input));
    expect(result.current.programSlideBinding.nextSlideText).toBe('Next');
    fixture.nextSlide = null;
    fixture.renderedSnapshot = {};
    fixture.storeSnapshot = fixture.renderedSnapshot;
    rerender();
    expect(result.current.programSlideBinding.nextSlideText).toBe('Next');
    act(() => result.current.commitProgramScene());
    expect(result.current.programSlideBinding.nextSlideText).toBeNull();
  });

  it.each(['patch first', 'commit first'] as const)('publishes a saved slide when %s renders', (order) => {
    const { result, rerender } = renderHook(() => useCanvasScenes(input));
    const nextSnapshot = {};
    const saved = [text('caption', 'Saved')];
    fixture.storeSnapshot = nextSnapshot;

    function renderPatch() {
      fixture.renderedSnapshot = nextSnapshot;
      fixture.elements = saved;
      // The live view can include an unrelated unsaved theme draft.
      fixture.liveElements = [text('caption', 'Unsaved draft')];
      rerender();
    }

    if (order === 'patch first') renderPatch();
    act(() => result.current.commitProgramScene());
    if (order === 'commit first') {
      expect(result.current.programScene.nodes[0].element).toEqual(text('caption', 'Original'));
      renderPatch();
    }
    expect(result.current.programScene.nodes[0].element).toEqual(saved[0]);
    expect(result.current.liveScene.nodes[0].element).toEqual(text('caption', 'Unsaved draft'));
  });

  it('keeps unrelated playback and draft changes off Program on a save', () => {
    const { result, rerender } = renderHook(() => useCanvasScenes(input));
    const overlay: Overlay = {
      id: 'overlay', slideId: 'overlay-slide', name: 'Overlay', enabled: true, order: 0,
      elements: [text('overlay-text', 'Overlay')], animation: { kind: 'none', durationMs: 0 },
      createdAt: '', updatedAt: '',
    };
    fixture.overlays = [{ overlay, stackOrder: 0, startedAt: 1 }];
    fixture.elements = [text('caption', 'Saved')];
    fixture.liveElements = [text('caption', 'Unsaved draft')];
    fixture.renderedSnapshot = {};
    fixture.storeSnapshot = fixture.renderedSnapshot;
    rerender();
    act(() => result.current.commitProgramScene());
    expect(result.current.liveScene.nodes).toHaveLength(2);
    expect(result.current.programScene.nodes).toHaveLength(1);
    expect(result.current.programScene.nodes[0].element).toEqual(text('caption', 'Saved'));
    rerender();
    expect(result.current.programScene.nodes).toHaveLength(1);
  });

  it('updates only active overlays on an overlay save', () => {
    fixture.mode = 'overlay-editor';
    const overlay: Overlay = {
      id: 'overlay', slideId: 'overlay-slide', name: 'Overlay', enabled: true, order: 0,
      elements: [text('overlay-text', 'Original overlay')], animation: { kind: 'none', durationMs: 0 },
      createdAt: '', updatedAt: '',
    };
    fixture.overlays = [{ overlay, stackOrder: 0, startedAt: 1 }];
    const { result, rerender } = renderHook(() => useCanvasScenes(input));
    fixture.overlays = [{ overlay: { ...overlay, elements: [text('overlay-text', 'Saved overlay')] }, stackOrder: 0, startedAt: 1 }];
    fixture.elements = [text('caption', 'Unrelated slide')];
    fixture.renderedSnapshot = {};
    fixture.storeSnapshot = fixture.renderedSnapshot;
    rerender();
    act(() => result.current.commitProgramScene());
    expect(result.current.programScene.nodes.find((node) => node.element.id === 'caption')?.element)
      .toEqual(text('caption', 'Original'));
    expect(result.current.programScene.nodes.find((node) => node.element.id === 'overlay-text')?.element.payload)
      .toEqual(text('overlay-text', 'Saved overlay').payload);
  });

  it('leaves Program unchanged on a stage save and follows live output in Show', () => {
    fixture.mode = 'stage-editor';
    const { result, rerender } = renderHook(() => useCanvasScenes(input));
    fixture.elements = [text('caption', 'Changed')];
    fixture.liveElements = fixture.elements;
    fixture.renderedSnapshot = {};
    fixture.storeSnapshot = fixture.renderedSnapshot;
    rerender();
    act(() => result.current.commitProgramScene());
    expect(result.current.programScene.nodes[0].element).toEqual(text('caption', 'Original'));
    fixture.mode = 'show';
    rerender();
    expect(result.current.programScene.nodes[0].element).toEqual(text('caption', 'Changed'));
  });
});
