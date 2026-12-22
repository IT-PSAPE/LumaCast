// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Overlay, Slide, Stage } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useActiveEditorSource } from '../../../apps/cast/renderer/contexts/canvas/use-active-editor-source';

const fixture = vi.hoisted(() => ({
  mode: 'show', itemType: 'presentation',
  slide: null as Slide | null, overlay: null as Overlay | null, stage: null as Stage | null,
  theme: null as EditorThemeSource | null, themeType: 'presentation',
  live: new Map(), getSlideElements: vi.fn(), replaceSlide: vi.fn(), updateOverlay: vi.fn(),
  replaceStage: vi.fn(), replaceTheme: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItemRef: { type: fixture.itemType } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ currentSlide: fixture.slide }) }));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useOverlayEditor: () => ({ currentOverlay: fixture.overlay, updateOverlayDraft: fixture.updateOverlay }),
  useDeckEditor: () => ({ getSlideElements: fixture.getSlideElements, replaceSlideElements: fixture.replaceSlide }),
  useThemeEditor: () => ({ themeType: fixture.themeType, currentTheme: fixture.theme, replaceThemeElements: fixture.replaceTheme }),
  useStageEditor: () => ({ currentStage: fixture.stage, replaceStageElements: fixture.replaceStage }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ liveSlideElementsBySlideId: fixture.live }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: fixture.mode } }),
}));
const element = createTextElement('slide');
const slide: Slide = {
  id: 'slide', presentationId: 'p', lyricId: null, presentationThemeId: null, lyricThemeId: null,
  overlayThemeId: null, overlayId: null, stageId: null, kind: 'presentation',
  width: 1920, height: 1080, notes: '', order: 0, backgroundSource: 'local', createdAt: '', updatedAt: '',
};
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(fixture, { mode: 'show', itemType: 'presentation', slide: null, overlay: null, stage: null,
    theme: null, themeType: 'presentation', live: new Map() });
  fixture.getSlideElements.mockReturnValue([element]);
});
afterEach(cleanup);

describe('active editor source', () => {
  it('routes slide edits and makes generated lyric blanks read-only', () => {
    fixture.mode = 'item-editor';
    fixture.slide = slide;
    const { result, rerender } = renderHook(useActiveEditorSource);
    expect(result.current).toMatchObject({ entityId: 'slide', hasSource: true, createCapabilities: { text: true } });
    result.current.replaceElements([element]);
    expect(fixture.replaceSlide).toHaveBeenCalledWith('slide', [element], [element]);
    fixture.itemType = 'lyric';
    fixture.slide = { ...slide, id: 'blank', runtimeBlank: 'start' };
    fixture.live = new Map([['blank', [element]]]);
    rerender();
    expect(result.current.elements).toEqual([element]);
    expect(result.current.createCapabilities).toEqual({ text: false, shape: false, image: false, video: false });
    result.current.replaceElements([]);
    expect(fixture.replaceSlide).toHaveBeenCalledTimes(1);
    fixture.slide = null;
    rerender();
    expect(result.current.hasSource).toBe(false);
    result.current.replaceElements([]);
    expect(fixture.replaceSlide).toHaveBeenCalledTimes(1);
  });

  it('routes overlay, theme and stage edits with the proper frame and capabilities', () => {
    fixture.mode = 'overlay-editor';
    fixture.overlay = { id: 'overlay', elements: [element], background: { type: 'color', color: '#000000' } } as Overlay;
    const { result, rerender } = renderHook(useActiveEditorSource);
    expect(result.current.frame).toMatchObject({ width: 1920, height: 1080, background: { type: 'color' } });
    expect(result.current.elements[0]).toMatchObject({ slideId: '__overlay__', layer: 'content' });
    result.current.replaceElements([element]);
    expect(fixture.updateOverlay).toHaveBeenCalledWith({ id: 'overlay', elements: [element] }, [expect.objectContaining({ id: element.id })]);
    fixture.overlay = null;
    rerender();
    result.current.replaceElements([]);
    expect(fixture.updateOverlay).toHaveBeenCalledTimes(1);

    fixture.mode = 'theme-editor';
    fixture.themeType = 'lyric';
    fixture.theme = { id: 'theme', width: 1280, height: 720, elements: [element] } as EditorThemeSource;
    rerender();
    expect(result.current).toMatchObject({ entityId: 'theme', frame: { width: 1280, height: 720 }, createCapabilities: { text: false } });
    result.current.replaceElements([]);
    expect(fixture.replaceTheme).toHaveBeenCalledWith([], [element]);
    fixture.mode = 'stage-editor';
    fixture.stage = { id: 'stage', width: 640, height: 480, elements: [element] } as Stage;
    rerender();
    expect(result.current).toMatchObject({ entityId: 'stage', frame: { width: 640, height: 480 }, createCapabilities: { text: true } });
    result.current.replaceElements([element]);
    expect(fixture.replaceStage).toHaveBeenCalledWith([element], [element]);
    fixture.mode = 'show';
    rerender();
    expect(result.current).toMatchObject({ hasSource: false, editable: false, frame: null });
    result.current.replaceElements([]);
  });
});
