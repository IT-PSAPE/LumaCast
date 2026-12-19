// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLyricTextElement, type LyricTheme, type Slide, type SlideElement } from '@lumacast/composition';
import {
  buildBlockSlide, createPreviewKit, findLyricText, isTextTooLong, normalizeLyricText,
  textElementFor, useLyricSlideLayouts,
} from '@renderer/features/items/lyric-slide-preview';
import {
  blankSlideCount, blankSlideModeOf, blocksChanged, buildLyricSaveInput, destructiveLyricChanges, hasLyricText,
  readStoredLinesPerSlide, storeLinesPerSlide, LYRIC_LINES_STORAGE_KEY, type LyricEditorOpening,
} from '@renderer/features/items/use-lyric-editor-document';
import { DEFAULT_LINES_PER_SLIDE, MAX_LINES_PER_SLIDE, MIN_LINES_PER_SLIDE } from '@renderer/utils/lyric-lines';

const measure = vi.hoisted(() => vi.fn());
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => ({}) }));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({}) }));
vi.mock('@lumacast/canvas', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/canvas')>(),
  fitTextElementToBody: measure,
}));

const slide: Slide = {
  id: 'stored', presentationId: null, lyricId: 'song', presentationThemeId: null, lyricThemeId: null,
  overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric', width: 1920, height: 1080,
  background: { type: 'color', color: '#222222' }, backgroundSource: 'local', notes: 'Notes', order: 0,
  createdAt: '', updatedAt: '',
};
const text = createLyricTextElement(slide.id, 'Original', '');
const rich: SlideElement = { ...text, payload: { ...text.payload, format: 'rich' } };
const theme: LyricTheme = {
  id: 'theme', slideId: 'theme-slide', name: 'Theme', width: 1200, height: 900,
  background: { type: 'color', color: '#123456' },
  elements: [{ ...text, id: 'theme-text', slideId: 'theme-slide' }], order: 0, createdAt: '', updatedAt: '',
};
function kit(selected: LyricTheme | null = null, presentThemeId: string | null = null) {
  return createPreviewKit({
    storedSlidesById: new Map([[slide.id, slide]]), storedElementsBySlideId: new Map([[slide.id, [rich]]]),
    theme: selected, presentThemeId, now: 'now',
  });
}
beforeEach(() => {
  measure.mockReset().mockImplementation((_element, payload) => payload.text.length > 10 ? { fontSize: 1 } : null);
  window.localStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('lyric preview', () => {
  it('retains stored layout, normalizes text and removes rich formatting only in the preview', () => {
    const preview = buildBlockSlide({ id: 'stored', content: '  Changed\r\nline  ' }, kit());
    expect(preview.slide).toBe(slide);
    expect(preview.textElement?.id).toBe(rich.id);
    expect(preview.textElement?.payload).toMatchObject({ text: 'Changed\nline', format: 'plain' });
    expect(rich.payload).toMatchObject({ text: 'Original', format: 'rich' });
    expect(findLyricText([rich])).toBe(rich);
    expect(normalizeLyricText('\n A\rB \n')).toBe('A\nB');
  });

  it('applies a new theme and preserves existing slides when the theme stays the same', () => {
    const themed = kit(theme);
    const result = buildBlockSlide({ id: 'stored', content: 'Words' }, themed);
    expect(result.slide).toMatchObject({ width: 1200, height: 900, background: theme.background, backgroundSource: 'theme' });
    expect(result.textElement?.payload).toMatchObject({ text: 'Words' });
    expect(textElementFor('stored', 'Words', themed)?.id).toBe(themed.themedText?.id);
    const unchanged = buildBlockSlide({ id: 'stored', content: 'Words' }, kit(theme, theme.id));
    expect(unchanged.slide).toBe(slide);
    const fresh = buildBlockSlide({ id: 'new', content: 'New' }, kit(theme, theme.id));
    expect(fresh.slide).toMatchObject({ id: 'new', width: 1200 });
    expect(fresh.textElement?.payload).toMatchObject({ text: 'New' });
  });

  it('creates text when necessary and keeps empty textless themed slides empty', () => {
    const emptyTheme = { ...theme, elements: [] };
    const themed = kit(emptyTheme);
    expect(textElementFor('new', '', themed)).toBeNull();
    expect(buildBlockSlide({ id: 'new', content: '' }, themed).textElement).toBeNull();
    expect(buildBlockSlide({ id: 'new', content: 'Words' }, themed).textElement?.payload).toMatchObject({ text: 'Words' });
    expect(textElementFor('new', 'Words', themed)).toBe(themed.fallbackText);
    const plain = buildBlockSlide({ id: 'new', content: '' }, kit());
    expect(plain.slide).toMatchObject({ id: 'new', kind: 'lyric', backgroundSource: 'local' });
    expect(plain.textElement?.payload).toMatchObject({ text: '' });
    const noText = createPreviewKit({ ...kit(), storedElementsBySlideId: new Map(), now: 'now' });
    expect(buildBlockSlide({ id: 'stored', content: '' }, noText).textElement).toBeNull();
    expect(buildBlockSlide({ id: 'stored', content: 'Words' }, noText).elements).toHaveLength(1);
  });

  it('caches measurements by text and font epoch and tolerates unavailable canvas', () => {
    expect(isTextTooLong(text, 'Short')).toBe(false);
    expect(isTextTooLong(text, 'Short')).toBe(false);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(isTextTooLong(text, 'Long enough to overflow')).toBe(true);
    expect(isTextTooLong(text, 'Short', 1)).toBe(false);
    expect(measure).toHaveBeenCalledTimes(3);
    const other = createLyricTextElement('other', '', '');
    measure.mockImplementationOnce(() => { throw new Error('No canvas'); });
    expect(isTextTooLong(other, 'Text')).toBe(false);
  });

  it('bounds measurements retained while a slide is repeatedly edited', () => {
    const element = createLyricTextElement('cache', '', '');
    for (let edit = 0; edit < 501; edit += 1) isTextTooLong(element, `Draft ${edit}`);
    expect(measure).toHaveBeenCalledTimes(501);
    isTextTooLong(element, 'Draft 0');
    expect(measure).toHaveBeenCalledTimes(502);
  });

  it('updates the active preview and overflow after fonts load', async () => {
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    let finish!: () => void;
    const load = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const previewKit = kit();
    const blocks = [{ id: 'stored', content: 'Long enough to overflow' }, { id: 'new', content: 'Short' }];
    try {
      const { result, rerender, unmount } = renderHook(
        ({ active }: { active: string | null }) => useLyricSlideLayouts({ blocks, activeId: active, kit: previewKit, proxyMediaBySource: new Map() }),
        { initialProps: { active: 'stored' as string | null } },
      );
      expect(result.current.tooLongIds.has('stored')).toBe(true);
      expect(result.current.preview?.textBox).toMatchObject({ left: expect.any(Number), width: expect.any(Number) });
      expect(load).toHaveBeenCalled();
      await act(async () => { finish(); });
      rerender({ active: 'new' });
      expect(result.current.preview?.textBox).toBeNull();
      rerender({ active: null });
      expect(result.current.preview?.textBox).not.toBeNull();
      unmount();
    } finally {
      if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('recovers from unavailable fonts and ignores a load after unmount', async () => {
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    const load = vi.fn().mockRejectedValueOnce(new Error('Font unavailable'));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      const previewKit = kit();
      const blocks = [{ id: 'stored', content: 'font failure' }];
      const { unmount } = renderHook(() => useLyricSlideLayouts({
        blocks, activeId: 'stored', kit: previewKit, proxyMediaBySource: new Map(),
      }));
      await waitFor(() => expect(measure).toHaveBeenCalledTimes(2));
      unmount();

      let finish!: () => void;
      load.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
      const pendingKit = kit();
      const pending = renderHook(() => useLyricSlideLayouts({
        blocks: [{ id: 'stored', content: 'pending font' }], activeId: 'stored', kit: pendingKit, proxyMediaBySource: new Map(),
      }));
      pending.unmount();
      const measurements = measure.mock.calls.length;
      await act(async () => { finish(); });
      expect(measure).toHaveBeenCalledTimes(measurements);
    } finally {
      if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });
});

describe('lyric document changes', () => {
  const opening: LyricEditorOpening = {
    lyricId: 'song', title: 'Original title', themeId: 'theme', blankSlideMode: 'start',
    blocks: [{ id: 'stored', content: 'Original' }, { id: 'second', content: 'Second' }],
    linesPerSlide: 2, storedSlideIds: new Set(['stored', 'second']), revision: 'rev',
    richTextSlideIds: new Set(['stored']), textElementIdsBySlideId: new Map([['stored', 'element']]),
  };
  const fields = { name: '  Updated  ', themeId: 'theme', blankSlideMode: 'both' as const, playlistId: 'list', position: '0' };

  it('preserves unchanged slide IDs, marks text replacements, and sends the opening revision', () => {
    const blocks = [{ id: 'stored', content: '  New\r\ntext  ' }, { id: 'fresh', content: ' New slide ' }, opening.blocks[1]];
    expect(buildLyricSaveInput(opening, fields, blocks)).toEqual({
      lyricId: 'song', expectedRevision: 'rev', title: 'Updated', themeId: 'theme', blankSlideMode: 'both',
      slides: [{ id: 'stored', text: 'New\ntext', textElementId: 'element' }, { text: 'New slide' }, { id: 'second' }],
    });
    expect(buildLyricSaveInput(opening, { ...fields, themeId: '' }, blocks).slides[0]).toEqual({ id: 'stored', text: 'New\ntext' });
    expect(destructiveLyricChanges(opening, [blocks[0]])).toEqual({ removed: 1, richTextReplaced: 1 });
    expect(blocksChanged(opening.blocks, [...opening.blocks].reverse())).toBe(true);
    expect(blocksChanged(opening.blocks, opening.blocks)).toBe(false);
  });

  it('creates with optional playlist position and uses a fallback title for empty names', () => {
    const fresh = { ...opening, lyricId: null, title: '', revision: null, storedSlideIds: new Set<string>() };
    expect(buildLyricSaveInput(fresh, { ...fields, name: ' ', themeId: '' }, [{ id: 'fresh', content: 'Words' }])).toEqual({
      title: 'New Lyric', themeId: null, blankSlideMode: 'both', slides: [{ text: 'Words' }], playlistId: 'list', position: 0,
    });
    expect(buildLyricSaveInput(fresh, { ...fields, playlistId: '' }, []).playlistId).toBeUndefined();
    expect(hasLyricText([{ id: 'x', content: ' \n ' }])).toBe(false);
    expect(hasLyricText([{ id: 'x', content: 'word' }])).toBe(true);
  });

  it('handles blank-slide combinations and unavailable local storage', () => {
    expect([blankSlideModeOf(false, false), blankSlideModeOf(true, false), blankSlideModeOf(false, true), blankSlideModeOf(true, true)])
      .toEqual(['none', 'start', 'end', 'both']);
    expect(['none', 'start', 'end', 'both'].map((mode) => blankSlideCount(mode as 'none' | 'start' | 'end' | 'both'))).toEqual([0, 1, 1, 2]);
    expect(readStoredLinesPerSlide()).toBe(DEFAULT_LINES_PER_SLIDE);
    storeLinesPerSlide(MAX_LINES_PER_SLIDE);
    expect(readStoredLinesPerSlide()).toBe(MAX_LINES_PER_SLIDE);
    storeLinesPerSlide(MIN_LINES_PER_SLIDE - 1);
    expect(window.localStorage.getItem(LYRIC_LINES_STORAGE_KEY)).toBe(String(MAX_LINES_PER_SLIDE));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Unavailable'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Unavailable'); });
    expect(readStoredLinesPerSlide()).toBe(DEFAULT_LINES_PER_SLIDE);
    expect(() => storeLinesPerSlide(MIN_LINES_PER_SLIDE)).not.toThrow();
  });
});
