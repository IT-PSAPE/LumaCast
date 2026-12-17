import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { LyricTheme, Slide, SlideElement, TextElementPayload } from '@lumacast/composition';
import {
  buildBlockSlide,
  createPreviewKit,
  isTextTooLong,
  normalizeLyricText,
  textElementFor,
  useLyricSlideLayouts,
  type PreviewKitInput,
} from '../../../../../../apps/cast/renderer/features/items/lyric-slide-preview';

const mocks = vi.hoisted(() => ({
  fit: vi.fn(),
}));

vi.mock('@lumacast/canvas', () => ({ fitTextElementToBody: mocks.fit }));

const NOW = '2026-01-01T00:00:00.000Z';

function payload(text: string, extra: Partial<TextElementPayload> = {}): TextElementPayload {
  return {
    text, fontFamily: 'Georgia', fontSize: 60, color: '#fff', alignment: 'center', verticalAlign: 'middle', lineHeight: 1.2,
    caseTransform: 'none', weight: '700', visible: true, locked: false, fillEnabled: false, fillColor: '#00000000',
    strokeEnabled: false, shadowEnabled: false, ...extra,
  } as TextElementPayload;
}

function element(id: string, slideId: string, text: string, box = { x: 10, y: 20, width: 300, height: 120 }, extra: Partial<TextElementPayload> = {}): SlideElement {
  return {
    id, slideId, type: 'text', ...box, rotation: 0, opacity: 1, zIndex: 1, layer: 'content', createdAt: NOW, updatedAt: NOW,
    payload: payload(text, extra),
  } as SlideElement;
}

function slide(id: string, extra: Partial<Slide> = {}): Slide {
  return {
    id, backgroundSource: 'local', presentationId: null, lyricId: 'lyric-1', presentationThemeId: null, lyricThemeId: null,
    overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric', width: 1920, height: 1080, notes: '', order: 0,
    createdAt: NOW, updatedAt: NOW, ...extra,
  };
}

const THEME_BACKGROUND = { type: 'color', color: '#112233' } as unknown as Slide['background'];

function theme(id: string): LyricTheme {
  return {
    id, slideId: `${id}:slide`, name: id, width: 1280, height: 720, order: 0, createdAt: NOW, updatedAt: NOW,
    background: THEME_BACKGROUND,
    elements: [element(`${id}:el`, `${id}:slide`, 'Theme text', { x: 100, y: 500, width: 1000, height: 160 })],
  } as LyricTheme;
}

const storedElement = element('s1:text', 's1', 'Stored');

function kitInput(overrides: Partial<PreviewKitInput> = {}): PreviewKitInput {
  return {
    storedSlidesById: new Map([['s1', slide('s1')]]),
    storedElementsBySlideId: new Map([['s1', [storedElement]]]),
    presentThemeId: null,
    theme: null,
    now: NOW,
    ...overrides,
  };
}

function textOf(parts: { textElement: SlideElement | null }): string | undefined {
  return (parts.textElement?.payload as TextElementPayload | undefined)?.text;
}

beforeEach(() => { mocks.fit.mockReset(); mocks.fit.mockReturnValue(null); });
afterEach(() => { vi.restoreAllMocks(); });

describe('buildBlockSlide', () => {
  it('draws a stored slide with its current elements and the block text', () => {
    const kit = createPreviewKit(kitInput());
    const parts = buildBlockSlide({ id: 's1', content: 'Edited\nlines  ' }, kit);
    expect(parts.slide.id).toBe('s1');
    expect(textOf(parts)).toBe('Edited\nlines');
    expect(parts.textElement?.id).toBe('s1:text');
    expect((storedElement.payload as TextElementPayload).text).toBe('Stored');
  });

  it('gives a new slide on a theme the theme size, background and text element', () => {
    const kit = createPreviewKit(kitInput({ theme: theme('t1') }));
    const parts = buildBlockSlide({ id: 'new', content: 'Hello' }, kit);
    expect(parts.slide).toMatchObject({ width: 1280, height: 720, backgroundSource: 'theme', background: THEME_BACKGROUND });
    expect(parts.textElement).toMatchObject({ x: 100, y: 500, width: 1000, height: 160 });
    expect(textOf(parts)).toBe('Hello');
  });

  it('applies a changed theme to a stored slide and keeps an unchanged one as it is', () => {
    const changed = createPreviewKit(kitInput({ theme: theme('t2'), presentThemeId: 't1' }));
    expect(buildBlockSlide({ id: 's1', content: 'x' }, changed).slide).toMatchObject({ width: 1280, backgroundSource: 'theme' });

    const same = createPreviewKit(kitInput({ theme: theme('t1'), presentThemeId: 't1' }));
    const parts = buildBlockSlide({ id: 's1', content: 'x' }, same);
    expect(parts.slide.width).toBe(1920);
    expect(parts.textElement?.id).toBe('s1:text');
  });

  it('keeps the present look when a themed song is saved with no theme', () => {
    const kit = createPreviewKit(kitInput({ theme: null, presentThemeId: 't1' }));
    expect(buildBlockSlide({ id: 's1', content: 'x' }, kit).textElement?.id).toBe('s1:text');
  });

  it('gives a new unthemed slide the default lyric text box, even when empty', () => {
    const kit = createPreviewKit(kitInput());
    const parts = buildBlockSlide({ id: 'new', content: '' }, kit);
    expect(parts.textElement).toMatchObject({ x: 76.5, y: 820, width: 1767, height: 210 });
    expect(parts.slide).toMatchObject({ width: 1920, height: 1080 });
  });

  it('adds a text element to a stored slide that has none only when it has text', () => {
    const kit = createPreviewKit(kitInput({ storedElementsBySlideId: new Map([['s1', []]]) }));
    expect(buildBlockSlide({ id: 's1', content: '' }, kit).textElement).toBeNull();
    const parts = buildBlockSlide({ id: 's1', content: 'Text' }, kit);
    expect(textOf(parts)).toBe('Text');
    expect(parts.elements).toHaveLength(1);
  });

  it('replaces rich content with the plain block text', () => {
    const rich = element('s1:text', 's1', 'old', undefined, { format: 'rich', richBody: { blocks: [] } } as unknown as Partial<TextElementPayload>);
    const kit = createPreviewKit(kitInput({ storedElementsBySlideId: new Map([['s1', [rich]]]) }));
    const text = buildBlockSlide({ id: 's1', content: 'plain' }, kit).textElement?.payload as TextElementPayload;
    expect(text.text).toBe('plain');
    expect(text.format).toBe('plain');
    expect(text.richBody).toBeUndefined();
  });
});

describe('isTextTooLong', () => {
  it('measures with the theme text box and the block text', () => {
    const kit = createPreviewKit(kitInput({ theme: theme('t1') }));
    mocks.fit.mockReturnValue({ y: 0, height: 999 });
    const target = textElementFor('new', 'A long line', kit)!;
    expect(isTextTooLong(target, 'A long line')).toBe(true);
    const [measuredElement, measuredPayload] = mocks.fit.mock.calls[0];
    expect(measuredElement).toMatchObject({ y: 500, width: 1000, height: 160 });
    expect(measuredPayload).toMatchObject({ text: 'A long line', fontFamily: 'Georgia' });
  });

  it('counts a text that fits, or a measurement that fails, as fitting', () => {
    const target = element('e', 's', 'x');
    expect(isTextTooLong(target, 'fits')).toBe(false);
    mocks.fit.mockImplementation(() => { throw new Error('no canvas'); });
    expect(isTextTooLong(target, 'throws')).toBe(false);
  });

  it('measures an element and text once, and again when the fonts load', () => {
    const target = element('e', 's', 'x');
    isTextTooLong(target, 'same');
    isTextTooLong(target, 'same');
    expect(mocks.fit).toHaveBeenCalledTimes(1);
    isTextTooLong(target, 'other');
    expect(mocks.fit).toHaveBeenCalledTimes(2);
    isTextTooLong(target, 'same', 1);
    expect(mocks.fit).toHaveBeenCalledTimes(3);
  });
});

describe('useLyricSlideLayouts', () => {
  const blocks = [{ id: 's1', content: 'Short' }, { id: 'new', content: 'Very long' }];

  it('lists the slides that are too long and draws the active one with its text box', () => {
    const kit = createPreviewKit(kitInput({ theme: theme('t1'), presentThemeId: 't1' }));
    mocks.fit.mockImplementation((_element: SlideElement, body: TextElementPayload) => (body.text === 'Very long' ? { y: 0, height: 1 } : null));
    const { result, rerender } = renderHook(
      ({ activeId }) => useLyricSlideLayouts({ blocks, activeId, kit, proxyMediaBySource: new Map() }),
      { initialProps: { activeId: 'new' } },
    );
    expect([...result.current.tooLongIds]).toEqual(['new']);
    expect(result.current.preview?.textBox).toMatchObject({ left: (100 / 1280) * 100, top: (500 / 720) * 100 });

    rerender({ activeId: 's1' });
    expect(result.current.preview?.textBox).toBeNull();
  });

  it('keeps the same set while nothing changes and measures only the slide that was typed in', () => {
    const kit = createPreviewKit(kitInput());
    const { result, rerender } = renderHook(
      ({ list }) => useLyricSlideLayouts({ blocks: list, activeId: 's1', kit, proxyMediaBySource: new Map() }),
      { initialProps: { list: blocks } },
    );
    const set = result.current.tooLongIds;
    const calls = mocks.fit.mock.calls.length;
    rerender({ list: blocks.map((block) => ({ ...block })) });
    expect(result.current.tooLongIds).toBe(set);
    expect(mocks.fit).toHaveBeenCalledTimes(calls);

    rerender({ list: [blocks[0], { id: 'new', content: 'Very long indeed' }] });
    expect(mocks.fit).toHaveBeenCalledTimes(calls + 1);
  });
});

describe('normalizeLyricText', () => {
  it('normalises line breaks and trims the ends only', () => {
    expect(normalizeLyricText('\r\n a \r b c \n')).toBe('a \n b\nc');
  });
});
