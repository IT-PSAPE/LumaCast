import { useEffect, useMemo, useState } from 'react';
import { fitTextElementToBody } from '@lumacast/canvas';
import {
  OUTPUT_FRAME_HEIGHT,
  OUTPUT_FRAME_WIDTH,
  applyThemeToElements,
  createLyricTextElement,
  synthesizePlain,
} from '@lumacast/composition';
import type { LyricTheme, Slide, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { buildThumbnailScene } from '../../rendering/build-render-scene';
import type { LyricSlideBlock } from '../../utils/lyric-lines';
import { normalizeLineBreaks } from '../../utils/lyric-lines';

// What the editor draws for a slide, and whether its text fits, follows what
// `saveLyric` writes (packages/persistence-sqlite items.ts):
//  - a new slide on a theme, and every kept slide when the theme changes, takes
//    the theme's size, background and elements, with the text in its first text
//    element;
//  - a kept slide on an unchanged theme, or when "No theme" keeps the look of a
//    themed song, shows the elements it has now;
//  - a slide without a text element gets `createLyricTextElement`.

const PREVIEW_SLIDE_ID = 'lyric-editor-preview';
const MEASURE_CACHE_LIMIT = 500;

export interface PreviewKitInput {
  /** The song's stored slides as drawn today. */
  storedSlidesById: ReadonlyMap<Id, Slide>;
  storedElementsBySlideId: Pick<ReadonlyMap<Id, SlideElement[]>, 'get'>;
  /** The theme the song has today. */
  presentThemeId: Id | null;
  /** The theme chosen in the editor, null for none. */
  theme: LyricTheme | null;
  now: string;
}

export interface PreviewKit extends PreviewKitInput {
  /** The first text element the chosen theme gives a slide. */
  themedText: SlideElement | null;
  /** The element a slide with none gets on save. */
  fallbackText: SlideElement;
}

export interface BlockSlide {
  slide: Slide;
  elements: SlideElement[];
  textElement: SlideElement | null;
}

/** The text as it is saved: line breaks normalised, ends trimmed. */
export function normalizeLyricText(text: string): string {
  return normalizeLineBreaks(text).replace(/^[ \t\n]+|[ \t\n]+$/g, '');
}

/** The slide's lyric text is its first top-level text element, as in `slideTextDetails`. */
export function findLyricText(elements: readonly SlideElement[]): SlideElement | null {
  return elements.find((element) => element.type === 'text' && 'text' in element.payload) ?? null;
}

export function createPreviewKit(input: PreviewKitInput): PreviewKit {
  const themedElements = input.theme ? applyThemeToElements(input.theme, [], PREVIEW_SLIDE_ID) : [];
  return {
    ...input,
    themedText: findLyricText(themedElements),
    fallbackText: createLyricTextElement(PREVIEW_SLIDE_ID, '', input.now),
  };
}

function appliesTheme(blockId: string, kit: PreviewKit): boolean {
  return kit.theme !== null && (!kit.storedSlidesById.has(blockId) || kit.theme.id !== kit.presentThemeId);
}

function needsFallbackText(blockId: string, text: string, kit: PreviewKit): boolean {
  return text.length > 0 || (!kit.theme && !kit.storedSlidesById.has(blockId));
}

/** The text element that holds a slide's lyric text, or null when the slide gets none. */
export function textElementFor(blockId: string, text: string, kit: PreviewKit): SlideElement | null {
  const found = appliesTheme(blockId, kit)
    ? kit.themedText
    : findLyricText(kit.storedElementsBySlideId.get(blockId) ?? []);
  if (found) return found;
  return needsFallbackText(blockId, text, kit) ? kit.fallbackText : null;
}

function withLyricText(element: SlideElement, text: string): SlideElement {
  const payload = element.payload as TextElementPayload;
  const holdsRichText = payload.format === 'rich' || payload.richBody !== undefined;
  if (!holdsRichText) return { ...element, payload: { ...payload, text } };
  const { richBody: _richBody, ...rest } = payload;
  void _richBody;
  return { ...element, payload: { ...rest, text, format: 'plain' } };
}

function themedSlide(blockId: string, theme: LyricTheme, stored: Slide | undefined, now: string): Slide {
  return {
    ...(stored ?? {
      id: blockId,
      presentationId: null,
      lyricId: null,
      presentationThemeId: null,
      lyricThemeId: null,
      overlayThemeId: null,
      overlayId: null,
      stageId: null,
      kind: 'lyric',
      notes: '',
      order: 0,
      createdAt: now,
      updatedAt: now,
    }),
    width: theme.width,
    height: theme.height,
    background: theme.background ?? null,
    backgroundSource: 'theme',
  };
}

function plainSlide(blockId: string, now: string): Slide {
  return {
    id: blockId,
    background: null,
    backgroundSource: 'local',
    presentationId: null,
    lyricId: null,
    presentationThemeId: null,
    lyricThemeId: null,
    overlayThemeId: null,
    overlayId: null,
    stageId: null,
    kind: 'lyric',
    width: OUTPUT_FRAME_WIDTH,
    height: OUTPUT_FRAME_HEIGHT,
    notes: '',
    order: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** The slide to draw for a block: one function for the preview. */
export function buildBlockSlide(block: LyricSlideBlock, kit: PreviewKit): BlockSlide {
  const text = normalizeLyricText(block.content);
  const stored = kit.storedSlidesById.get(block.id);
  const storedElements = kit.storedElementsBySlideId.get(block.id) ?? [];
  let slide: Slide;
  let elements: SlideElement[];
  if (kit.theme && appliesTheme(block.id, kit)) {
    slide = themedSlide(block.id, kit.theme, stored, kit.now);
    elements = applyThemeToElements(kit.theme, storedElements, block.id);
  } else if (stored) {
    slide = stored;
    elements = storedElements;
  } else {
    slide = plainSlide(block.id, kit.now);
    elements = [];
  }

  const found = findLyricText(elements);
  if (found) {
    const textElement = withLyricText(found, text);
    return { slide, elements: elements.map((element) => (element === found ? textElement : element)), textElement };
  }
  if (!needsFallbackText(block.id, text, kit)) return { slide, elements, textElement: null };
  const textElement = createLyricTextElement(block.id, text, kit.now);
  return { slide, elements: [...elements, textElement], textElement };
}

// Measuring lays the text out on a canvas, so a result is kept by element and
// text: typing in one slide measures that slide only. A font that arrives later
// changes the answer, so the font epoch is part of the key.
const measureCache = new WeakMap<SlideElement, Map<string, boolean>>();

export function isTextTooLong(element: SlideElement, text: string, fontEpoch = 0): boolean {
  let byText = measureCache.get(element);
  if (!byText) {
    byText = new Map();
    measureCache.set(element, byText);
  }
  const key = `${fontEpoch}\u0000${text}`;
  const cached = byText.get(key);
  if (cached !== undefined) return cached;

  let tooLong = false;
  try {
    const payload = withLyricText(element, text).payload as TextElementPayload;
    tooLong = fitTextElementToBody(element, payload, synthesizePlain(payload)) !== null;
  } catch {
    // Measuring needs a canvas; without one the text counts as fitting.
  }
  if (byText.size >= MEASURE_CACHE_LIMIT) byText.clear();
  byText.set(key, tooLong);
  return tooLong;
}

function fontSpec(element: SlideElement | null): string | null {
  if (!element) return null;
  const payload = element.payload as TextElementPayload;
  const family = String(payload.fontFamily ?? '').split(',')[0]?.trim().replace(/^["']|["']$/g, '');
  if (!family) return null;
  return `${payload.weight ?? '400'} ${payload.fontSize}px "${family}"`;
}

/** Resolves true once the fonts are loaded, false when the platform cannot load them. */
async function loadFonts(specs: readonly string[]): Promise<boolean> {
  const fonts = typeof document === 'undefined'
    ? undefined
    : (document as Document & { fonts?: { load: (font: string) => Promise<unknown> } }).fonts;
  if (!fonts) return false;
  await Promise.all(specs.map((spec) => fonts.load(spec).catch(() => undefined)));
  return true;
}

export interface LyricSlideLayoutsInput {
  blocks: readonly LyricSlideBlock[];
  activeId: string | null;
  kit: PreviewKit;
  proxyMediaBySource: ReadonlyMap<string, string>;
}

export interface TextBoxPercent { left: number; top: number; width: number; height: number }

export interface LyricSlideLayouts {
  tooLongIds: ReadonlySet<string>;
  /** The active slide, drawn. Null when there are no slides. */
  preview: {
    scene: ReturnType<typeof buildThumbnailScene>;
    /** Where the text box sits on the slide, only when the slide's text is too long. */
    textBox: TextBoxPercent | null;
  } | null;
}

export function useLyricSlideLayouts({ blocks, activeId, kit, proxyMediaBySource }: LyricSlideLayoutsInput): LyricSlideLayouts {
  const [fontEpoch, setFontEpoch] = useState(0);

  const fontKey = useMemo(() => {
    const specs = new Set<string>();
    const add = (element: SlideElement | null) => {
      const spec = fontSpec(element);
      if (spec) specs.add(spec);
    };
    add(kit.fallbackText);
    add(kit.themedText);
    for (const block of blocks) add(findLyricText(kit.storedElementsBySlideId.get(block.id) ?? []));
    return [...specs].sort().join('\n');
  }, [blocks, kit]);

  useEffect(() => {
    if (!fontKey) return;
    let cancelled = false;
    void loadFonts(fontKey.split('\n')).then((loaded) => {
      if (loaded && !cancelled) setFontEpoch((epoch) => epoch + 1);
    });
    return () => { cancelled = true; };
  }, [fontKey]);

  const tooLongKey = useMemo(() => {
    const ids: string[] = [];
    for (const block of blocks) {
      const text = normalizeLyricText(block.content);
      const element = textElementFor(block.id, text, kit);
      if (element && isTextTooLong(element, text, fontEpoch)) ids.push(block.id);
    }
    return ids.join('\n');
  }, [blocks, kit, fontEpoch]);
  const tooLongIds = useMemo<ReadonlySet<string>>(() => new Set(tooLongKey ? tooLongKey.split('\n') : []), [tooLongKey]);

  const activeBlock = blocks.find((block) => block.id === activeId) ?? blocks[0] ?? null;
  const activeTooLong = activeBlock ? tooLongIds.has(activeBlock.id) : false;
  const preview = useMemo(() => {
    if (!activeBlock) return null;
    const { slide, elements, textElement } = buildBlockSlide(activeBlock, kit);
    const scene = buildThumbnailScene(slide, elements, { proxyMediaBySource });
    const textBox = activeTooLong && textElement
      ? {
        left: (textElement.x / slide.width) * 100,
        top: (textElement.y / slide.height) * 100,
        width: (textElement.width / slide.width) * 100,
        height: (textElement.height / slide.height) * 100,
      }
      : null;
    return { scene, textBox };
  }, [activeBlock, activeTooLong, kit, proxyMediaBySource]);

  return { tooLongIds, preview };
}
