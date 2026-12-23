// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveLinkedSlideElements, type LyricTheme, type Slide, type SlideElement } from '@lumacast/composition';
import type { AppSnapshot } from '@lumacast/protocol';
import { createTextElement, newSlideShapeElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { itemRefKey, ThemeDraftProjectionContext, useProjectContent, type ThemeDraftProjection } from '../../../apps/cast/renderer/contexts/use-project-content';

let snapshot: AppSnapshot | null = null;
let projection: ThemeDraftProjection | null = null;
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot }) }));
vi.mock('@lumacast/composition', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lumacast/composition')>();
  return { ...actual, resolveLinkedSlideElements: vi.fn(actual.resolveLinkedSlideElements) };
});
const START_BLANK = 'runtime:lyric:shared:blank:start';
function Wrapper({ children }: PropsWithChildren) {
  return <ThemeDraftProjectionContext.Provider value={projection}>{children}</ThemeDraftProjectionContext.Provider>;
}
const text = createTextElement('theme', { text: 'Theme text' });
const shape = newSlideShapeElement('theme');
const group: SlideElement = { ...shape, id: 'group', type: 'group', payload: { children: [text, shape] } };
const theme: LyricTheme = {
  id: 'theme', slideId: 'theme', name: 'Theme', width: 1280, height: 720, order: 0,
  background: { type: 'color', color: '#123456' }, elements: [text, shape, group], createdAt: '', updatedAt: '',
};
function slide(id: string, lyricId: string | null, presentationId: string | null, order: number): Slide {
  return {
    id, lyricId, presentationId, order, kind: lyricId ? 'lyric' : 'presentation',
    presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
    width: 1280, height: 720, notes: '', backgroundSource: 'theme', createdAt: '', updatedAt: '',
  };
}
function project(): AppSnapshot {
  return {
    presentations: [{ id: 'shared', title: 'Presentation', themeId: null, order: 0, createdAt: '', updatedAt: '' }],
    lyrics: [{ id: 'shared', title: 'Song', themeId: 'theme', blankSlideMode: 'both', order: 0, createdAt: '', updatedAt: '' }],
    slides: [slide('later', 'shared', null, 2), slide('first', 'shared', null, 1), slide('deck', null, 'shared', 0), slide('orphan', null, null, 0)],
    slideElements: [], slideTags: [], mediaAssets: [], overlays: [], presentationThemes: [], lyricThemes: [theme],
    overlayThemes: [], stages: [], playlists: [], playlistEntries: [], cues: [], automations: [], triggerBindings: [], timers: [],
  };
}
afterEach(() => { cleanup(); snapshot = null; projection = null; });

describe('project content projection', () => {
  it('projects ordered lyric blanks with locked non-text content and independent typed owners', () => {
    snapshot = project();
    const { result } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    const content = result.current;
    expect(itemRefKey({ type: 'lyric', id: 'shared' })).toBe('lyric:shared');
    expect(content.slidesForItemRef({ type: 'lyric', id: 'shared' }).map((s) => s.id))
      .toEqual(['runtime:lyric:shared:blank:start', 'first', 'later', 'runtime:lyric:shared:blank:end']);
    expect(content.slidesForItemRef({ type: 'presentation', id: 'shared' }).map((s) => s.id)).toEqual(['deck']);
    expect(content.resolveItemRef({ type: 'lyric', id: 'shared' })?.title).toBe('Song');
    expect(content.resolveItemRef(null)).toBeNull();
    expect(content.resolveItemRef({ type: 'presentation', id: 'missing' })).toBeNull();
    expect(content.slidesForItemRef(null)).toEqual([]);
    expect(content.slidesForItemRef({ type: 'lyric', id: 'missing' })).toEqual([]);
    const blank = content.liveSlidesById.get('runtime:lyric:shared:blank:start')!;
    expect(blank).toMatchObject({ width: 1280, height: 720, runtimeBlank: 'start', background: theme.background });
    const elements = content.liveSlideElementsBySlideId.get(blank.id)!;
    expect(elements.map((e) => e.type)).toEqual(['shape', 'group']);
    expect(elements.every((e) => e.payload.locked)).toBe(true);
    expect(elements[1].payload).toMatchObject({ children: [expect.objectContaining({ type: 'shape', payload: expect.objectContaining({ locked: true }) })] });
    expect(content.liveSlideElementsBySlideId.get('first')?.map((e) => e.type)).toEqual(['text', 'shape', 'group']);
    expect(content.liveSlidesById.get('orphan')?.id).toBe('orphan');
  });

  it('stabilizes unchanged resolved content and invalidates only changed theme projections', () => {
    snapshot = project();
    const { result, rerender } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    const first = result.current.liveSlideElementsBySlideId.get('first')!;
    const local = [createTextElement('deck')];
    expect(result.current.resolveElementsForSlide('deck', local)).toBe(local);
    expect(result.current.resolveElementsForSlide('missing', local)).toBe(local);
    const resolved = result.current.resolveElementsForSlide('first', []);
    const input: SlideElement[] = [];
    const stable = result.current.resolveElementsForSlide('first', input);
    expect(result.current.resolveElementsForSlide('first', input)).toBe(stable);
    expect(resolved[0].payload).toMatchObject({ text: 'Theme text' });
    snapshot = { ...snapshot, timers: [] };
    rerender();
    expect(result.current.liveSlideElementsBySlideId.get('first')).toBe(first);
    projection = { presentation: null, overlay: null, lyric: new Map([['theme', {
      id: 'theme', elements: [{ ...text, x: 123 }, shape, group], background: { type: 'color', color: '#abcdef' }, updatedAt: 'later',
    }]]) };
    rerender();
    expect(result.current.liveSlideElementsBySlideId.get('first')?.[0].x).toBe(123);
    expect(result.current.liveSlidesById.get('first')?.background).toEqual({ type: 'color', color: '#abcdef' });
    expect(result.current.resolveElementsForSlide('first', input)[0].x).toBe(123);
  });

  it('resolves only the slides asked for, and keeps every reference an edit leaves alone', () => {
    const resolve = vi.mocked(resolveLinkedSlideElements);
    const base = project();
    const local = { ...createTextElement('later'), id: 'local' };
    snapshot = { ...base, slideElements: [local, { ...createTextElement('deck'), id: 'deck-text' }] };
    resolve.mockClear();
    const { result, rerender } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    expect(resolve).not.toHaveBeenCalled();
    const before = result.current;
    const ids = ['first', 'later', 'deck', START_BLANK];
    const elements = ids.map((id) => before.liveSlideElementsBySlideId.get(id));
    expect(resolve).toHaveBeenCalledTimes(3);
    const blank = before.liveSlidesById.get(START_BLANK);

    // An edit elsewhere in the project: one slide row is replaced, its elements are not.
    snapshot = { ...snapshot, slides: snapshot.slides.map((row) => (row.id === 'first' ? { ...row, notes: 'New', updatedAt: '1' } : row)) };
    rerender();
    const after = result.current;
    expect(after).not.toBe(before);
    expect(after.liveSlidesById.get('first')).toMatchObject({ notes: 'New', background: theme.background });
    expect(after.liveSlidesById.get('later')).toBe(before.liveSlidesById.get('later'));
    expect(after.liveSlidesById.get(START_BLANK)).toBe(blank);
    expect(after.slidesForItemRef({ type: 'presentation', id: 'shared' })).toBe(before.slidesForItemRef({ type: 'presentation', id: 'shared' }));
    expect(after.slidesForItemRef({ type: 'lyric', id: 'shared' }).map((row) => row.notes)).toEqual(['', 'New', '', '']);
    ids.forEach((id, index) => {
      expect(after.slideElementsBySlideId.get(id)).toBe(before.slideElementsBySlideId.get(id));
      expect(after.liveSlideElementsBySlideId.get(id)).toBe(elements[index]);
    });
    expect(resolve).toHaveBeenCalledTimes(3);

    // An element edit reaches its own slide only.
    snapshot = { ...snapshot, slideElements: snapshot.slideElements.map((row) => (row.id === 'local' ? { ...row, x: 77, updatedAt: '1' } : row)) };
    rerender();
    expect(result.current.liveSlideElementsBySlideId.get('later')?.find((row) => row.id === 'local')?.x).toBe(77);
    expect(result.current.liveSlideElementsBySlideId.get('first')).toBe(elements[0]);
    expect(resolve).toHaveBeenCalledTimes(4);
    expect(result.current.liveSlideElementsBySlideId.get('missing')).toBeUndefined();
  });

  it('follows a saved theme, and keeps content that a full re-read brings back unchanged', () => {
    snapshot = project();
    const { result, rerender } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    expect(result.current.liveSlideElementsBySlideId.get('first')?.[0].x).toBe(text.x);
    const slides = result.current.liveSlidesById;

    snapshot = structuredClone(snapshot);
    snapshot.slides[0].updatedAt = '1';
    snapshot.lyricThemes[0].updatedAt = '1';
    snapshot.lyricThemes[0].elements[0].x += 5;
    rerender();
    expect(result.current.liveSlideElementsBySlideId.get('first')?.[0].x).toBe(text.x + 5);
    expect(result.current.liveSlideElementsBySlideId.get(START_BLANK)?.map((row) => row.type)).toEqual(['shape', 'group']);
    expect(result.current.liveSlidesById.get('first')).toBe(slides.get('first'));

    snapshot = structuredClone(snapshot);
    snapshot.lyricThemes[0] = { ...theme, updatedAt: '2' };
    snapshot.lyrics[0] = { ...snapshot.lyrics[0], blankSlideMode: 'end', updatedAt: '2' };
    rerender();
    expect(result.current.liveSlideElementsBySlideId.get('first')?.[0].x).toBe(text.x);
    expect(result.current.liveSlidesById.has(START_BLANK)).toBe(false);
    expect(result.current.liveSlideElementsBySlideId.get(START_BLANK)).toBeUndefined();
  });

  it('shares one computed project until a presentation or lyric theme is staged', () => {
    snapshot = project();
    const both = () => ({ live: useProjectContent(), persisted: useProjectContent({ includeThemeDrafts: false }) });
    projection = { presentation: null, lyric: null, overlay: new Map() };
    const { result, rerender } = renderHook(both, { wrapper: Wrapper });
    expect(result.current.live).toBe(result.current.persisted);
    const first = result.current.persisted.liveSlideElementsBySlideId.get('first');
    projection = { presentation: null, overlay: null, lyric: new Map([['theme', { ...theme, elements: [{ ...text, x: 123 }, shape, group] }]]) };
    rerender();
    expect(result.current.live.liveSlideElementsBySlideId.get('first')?.[0].x).toBe(123);
    expect(result.current.persisted.liveSlideElementsBySlideId.get('first')).toBe(first);
    const staged = result.current.live.liveSlideElementsBySlideId.get('first');
    // The next keystroke rebuilds the projection without touching this theme's elements.
    projection = { ...projection, lyric: new Map([['theme', { ...projection.lyric!.get('theme')! }]]) };
    rerender();
    expect(result.current.live.liveSlideElementsBySlideId.get('first')).toBe(staged);
    projection = null;
    rerender();
    expect(result.current.live.liveSlideElementsBySlideId.get('first')).toBe(first);
  });

  it.each(['none', 'start', 'end'] as const)('handles %s blanks when the theme is missing', (mode) => {
    const base = project();
    snapshot = { ...base, lyrics: [{ ...base.lyrics[0], themeId: 'missing', blankSlideMode: mode }] };
    const { result } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    const slides = result.current.slidesForItemRef({ type: 'lyric', id: 'shared' });
    expect(slides).toHaveLength(mode === 'none' ? 2 : 3);
    if (mode !== 'none') {
      const blank = slides.find((s) => s.runtimeBlank)!;
      expect(blank).toMatchObject({ runtimeBlank: mode, width: 1920, height: 1080, backgroundSource: 'local' });
      expect(result.current.liveSlideElementsBySlideId.get(blank.id)).toEqual([]);
    }
  });

  it('handles an unloaded project', () => {
    const { result } = renderHook(() => useProjectContent(), { wrapper: Wrapper });
    expect(result.current.slides).toEqual([]);
    expect(result.current.resolveItemRef({ type: 'lyric', id: 'missing' })).toBeNull();
  });
});
