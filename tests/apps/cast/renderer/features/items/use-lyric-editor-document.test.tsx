import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { Slide, SlideElement } from '@lumacast/composition';
import {
  blankSlideCount,
  blankSlideModeOf,
  blocksChanged,
  buildLyricSaveInput,
  hasLyricText,
  LYRIC_LINES_STORAGE_KEY,
  readStoredLinesPerSlide,
  storeLinesPerSlide,
  useLyricEditorOpening,
  type LyricEditorOpening,
  type LyricSaveFields,
} from '../../../../../../apps/cast/renderer/features/items/use-lyric-editor-document';

const mocks = vi.hoisted(() => ({
  navigation: { value: null as unknown },
  project: { value: null as unknown },
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => mocks.navigation.value,
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => mocks.project.value,
}));

const NOW = '2026-01-01T00:00:00.000Z';

function slide(id: string, order: number, runtimeBlank?: 'start' | 'end'): Slide {
  return {
    id, backgroundSource: 'local', presentationId: null, lyricId: 'lyric-1', presentationThemeId: null,
    lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric',
    width: 1920, height: 1080, notes: '', order, createdAt: NOW, updatedAt: NOW,
    ...(runtimeBlank ? { runtimeBlank } : {}),
  };
}

function textElement(slideId: string, text: string): SlideElement {
  return {
    id: `${slideId}:text`, slideId, type: 'text', x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1,
    zIndex: 1, layer: 'content', createdAt: NOW, updatedAt: NOW,
    payload: { text, fontFamily: 'Arial', fontSize: 40, color: '#fff', alignment: 'center', verticalAlign: 'middle', lineHeight: 1.2, caseTransform: 'none', weight: '700', visible: true, locked: false, fillEnabled: false, fillColor: '#00000000', strokeEnabled: false, shadowEnabled: false },
  } as SlideElement;
}

function openingFor(overrides: Partial<LyricEditorOpening> = {}): LyricEditorOpening {
  return {
    lyricId: null, title: '', themeId: '', blankSlideMode: 'none', blocks: [], linesPerSlide: 2,
    storedSlideIds: new Set(), textElementIdsBySlideId: new Map(), ...overrides,
  };
}

const FIELDS: LyricSaveFields = { name: '', themeId: '', blankSlideMode: 'none', playlistId: '', position: '' };

beforeEach(() => { window.localStorage.clear(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('buildLyricSaveInput', () => {
  it('builds a new song with theme, blank slides, playlist and position', () => {
    const input = buildLyricSaveInput(
      openingFor(),
      { name: ' Evening Song ', themeId: 'theme-1', blankSlideMode: 'both', playlistId: 'pl-1', position: '2' },
      [{ id: 'b1', content: 'First\r\nline  ' }, { id: 'b2', content: '\n\nSecond' }],
    );
    expect(input).toEqual({
      title: 'Evening Song',
      themeId: 'theme-1',
      blankSlideMode: 'both',
      slides: [{ text: 'First\nline' }, { text: 'Second' }],
      playlistId: 'pl-1',
      position: 2,
    });
  });

  it('names a new song "New Lyric" when the name is empty and sends no theme or playlist', () => {
    expect(buildLyricSaveInput(openingFor(), FIELDS, [{ id: 'b1', content: 'Hi' }])).toEqual({
      title: 'New Lyric', themeId: null, blankSlideMode: 'none', slides: [{ text: 'Hi' }],
    });
  });

  it('leaves the position out until one is chosen', () => {
    const input = buildLyricSaveInput(openingFor(), { ...FIELDS, playlistId: 'pl-1' }, [{ id: 'b1', content: 'Hi' }]);
    expect(input.playlistId).toBe('pl-1');
    expect(input).not.toHaveProperty('position');
  });

  it('sends every slide of an edit in order, with ids for stored slides only and no playlist', () => {
    const opening = openingFor({ lyricId: 'lyric-1', title: 'Present title', storedSlideIds: new Set(['s1', 's2']) });
    const input = buildLyricSaveInput(
      opening,
      { name: '', themeId: '', blankSlideMode: 'end', playlistId: 'pl-1', position: '1' },
      [{ id: 's2', content: 'Two' }, { id: 'fresh', content: 'New' }, { id: 's1', content: '' }],
    );
    expect(input).toEqual({
      lyricId: 'lyric-1',
      title: 'Present title',
      themeId: null,
      blankSlideMode: 'end',
      slides: [{ id: 's2', text: 'Two' }, { text: 'New' }, { id: 's1', text: '' }],
    });
  });

  it('omits text for unchanged slides, including after reorder and when whitespace is significant', () => {
    const opening = openingFor({
      lyricId: 'lyric-1', title: 'Song', storedSlideIds: new Set(['s1', 's2']),
      blocks: [{ id: 's1', content: '  Rich text  \r\n' }, { id: 's2', content: 'Old' }],
    });
    expect(buildLyricSaveInput(opening, { ...FIELDS, name: 'Renamed' }, [
      { id: 's2', content: 'New' }, { id: 's1', content: '  Rich text  \r\n' },
    ]).slides).toEqual([{ id: 's2', text: 'New' }, { id: 's1' }]);
  });

  it('identifies the resolved text being edited unless the theme changes', () => {
    const opening = openingFor({
      lyricId: 'lyric-1', themeId: 'theme-1', storedSlideIds: new Set(['s1']),
      blocks: [{ id: 's1', content: 'Inherited' }],
      textElementIdsBySlideId: new Map([['s1', 's1::theme::first']]),
    });
    const blocks = [{ id: 's1', content: 'Edited' }];
    expect(buildLyricSaveInput(opening, { ...FIELDS, themeId: 'theme-1' }, blocks).slides)
      .toEqual([{ id: 's1', text: 'Edited', textElementId: 's1::theme::first' }]);
    expect(buildLyricSaveInput(opening, { ...FIELDS, themeId: 'theme-2' }, blocks).slides)
      .toEqual([{ id: 's1', text: 'Edited' }]);
  });
});

describe('document helpers', () => {
  it('maps the two blank slide boxes to a mode and counts them', () => {
    expect(blankSlideModeOf(false, false)).toBe('none');
    expect(blankSlideModeOf(true, false)).toBe('start');
    expect(blankSlideModeOf(false, true)).toBe('end');
    expect(blankSlideModeOf(true, true)).toBe('both');
    expect([blankSlideCount('none'), blankSlideCount('start'), blankSlideCount('end'), blankSlideCount('both')]).toEqual([0, 1, 1, 2]);
  });

  it('detects text and changed blocks', () => {
    expect(hasLyricText([{ id: 'a', content: ' \n' }])).toBe(false);
    expect(hasLyricText([{ id: 'a', content: ' x ' }])).toBe(true);
    expect(blocksChanged([{ id: 'a', content: 'x' }], [{ id: 'a', content: 'x' }])).toBe(false);
    expect(blocksChanged([{ id: 'a', content: 'x' }], [{ id: 'a', content: 'y' }])).toBe(true);
    expect(blocksChanged([{ id: 'a', content: 'x' }], [{ id: 'a', content: 'x' }, { id: 'b', content: '' }])).toBe(true);
  });

  it('remembers the lines per slide in localStorage and ignores bad values', () => {
    expect(readStoredLinesPerSlide()).toBe(2);
    storeLinesPerSlide(4);
    expect(window.localStorage.getItem(LYRIC_LINES_STORAGE_KEY)).toBe('4');
    expect(readStoredLinesPerSlide()).toBe(4);
    storeLinesPerSlide(9);
    expect(readStoredLinesPerSlide()).toBe(4);
    window.localStorage.setItem(LYRIC_LINES_STORAGE_KEY, 'abc');
    expect(readStoredLinesPerSlide()).toBe(2);
  });
});

describe('useLyricEditorOpening', () => {
  function setup() {
    const lyric = { id: 'lyric-1', title: 'Evening', themeId: 'theme-1', blankSlideMode: 'start' as const };
    const slides = [slide('s1', 0), slide('s2', 1), slide('blank', -1, 'start')];
    mocks.navigation.value = { currentItem: lyric, currentItemRef: { type: 'lyric', id: 'lyric-1' } };
    const elements = new Map([
      ['s1', [textElement('s1', 'One\nTwo\nThree')]],
      ['s2', [textElement('s2', 'Four\nFive\nSix')]],
    ]);
    mocks.project.value = {
      slidesForItemRef: () => slides,
      liveSlideElementsBySlideId: elements,
      slideElementsBySlideId: elements,
    };
  }

  it('starts a new song empty, with the last used lines per slide', () => {
    setup();
    storeLinesPerSlide(3);
    const { result } = renderHook(() => useLyricEditorOpening('new'));
    expect(result.current).toMatchObject({ lyricId: null, title: '', themeId: '', blankSlideMode: 'none', blocks: [], linesPerSlide: 3 });
  });

  it('starts an edit from the stored slides, leaving out runtime blanks', () => {
    setup();
    const { result } = renderHook(() => useLyricEditorOpening('edit'));
    expect(result.current.lyricId).toBe('lyric-1');
    expect(result.current.title).toBe('Evening');
    expect(result.current.themeId).toBe('theme-1');
    expect(result.current.blankSlideMode).toBe('start');
    expect(result.current.blocks).toEqual([{ id: 's1', content: 'One\nTwo\nThree' }, { id: 's2', content: 'Four\nFive\nSix' }]);
    expect(result.current.linesPerSlide).toBe(3);
    expect([...result.current.storedSlideIds]).toEqual(['s1', 's2']);
  });

  it('opens the resolved first text, including elements inherited without a stored row', () => {
    setup();
    const project = mocks.project.value as { liveSlideElementsBySlideId: Map<string, SlideElement[]> };
    project.liveSlideElementsBySlideId = new Map([
      ['s1', [textElement('s1', 'Inherited lyric'), textElement('s1', 'Stored credit')]],
      ['s2', [textElement('s2', 'Second')]],
    ]);
    const { result } = renderHook(() => useLyricEditorOpening('edit'));
    expect(result.current.blocks[0]).toEqual({ id: 's1', content: 'Inherited lyric' });
    expect(result.current.textElementIdsBySlideId.get('s1')).toBe('s1:text');
  });

  it('keeps its opening state when the song changes underneath', () => {
    setup();
    const { result, rerender } = renderHook(() => useLyricEditorOpening('edit'));
    const first = result.current;
    mocks.navigation.value = { currentItem: { id: 'lyric-2', title: 'Other' }, currentItemRef: { type: 'lyric', id: 'lyric-2' } };
    rerender();
    expect(result.current).toBe(first);
  });
});
