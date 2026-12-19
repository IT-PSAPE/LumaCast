import { createContext, useContext, useMemo, useRef } from 'react';
import { getSlideItemRef, resolveLinkedSlideBackground, resolveLinkedSlideElements } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type {
  ItemRef,
  Lyric,
  LyricTheme,
  MediaAsset,
  Overlay,
  OverlayTheme,
  Playlist,
  Presentation,
  PresentationTheme,
  Slide,
  SlideBackground,
  SlideElement,
  SlideTag,
  Stage,
  ThemeOwnerType,
  Timer,
} from '@lumacast/composition';
import type { Cue, Automation, TriggerBinding } from '@lumacast/automation';
import type { AppSnapshot } from '@lumacast/protocol';
import { sortElements, sortSlides } from '../utils/slides';
import { useCast } from './app-context';

// #219 item-model refactor decision D9: no merged `deckItems` array and no
// merged `themesById` — presentations and lyrics stay independent arrays/maps,
// as do their theme families. `resolveItemRef`/`slidesForItemRef` are the only
// helpers this hub offers for resolving one of the two item types.

/** Canonical key for an `ItemRef`-keyed map — see `slidesByItem` below. */
export function itemRefKey(ref: ItemRef): string {
  return `${ref.type}:${ref.id}`;
}

// ── Theme draft projection port ──────────────────────────────────────────
//
// The theme editor stages drafts locally and only persists on leave/push, but
// live linked slides must reflect drafts immediately. The staged drafts live
// in `AssetEditorProvider` (below), while this hub is consumed above and
// below it — so the drafts travel through this port instead of a direct
// import (which would be a circular provider dependency): the asset editor
// publishes staged families here, and the live-resolved maps below overlay
// them onto the persisted themes. `null` (above the provider, or no staged
// buffer) means "persisted themes only".
export interface ThemeDraftOverride {
  id: Id;
  elements: SlideElement[];
  background?: SlideBackground | null;
  updatedAt: string;
}

export type ThemeDraftProjection = Record<ThemeOwnerType, ReadonlyMap<Id, ThemeDraftOverride> | null>;

export const ThemeDraftProjectionContext = createContext<ThemeDraftProjection | null>(null);

interface ProjectContent {
  presentations: Presentation[];
  lyrics: Lyric[];
  slides: Slide[];
  slideTags: SlideTag[];
  slideElements: SlideElement[];
  mediaAssets: MediaAsset[];
  overlays: Overlay[];
  /** Global named timers, in their persisted `order`. */
  timers: Timer[];
  presentationThemes: PresentationTheme[];
  lyricThemes: LyricTheme[];
  overlayThemes: OverlayTheme[];
  stages: Stage[];
  cues: Cue[];
  automations: Automation[];
  triggerBindings: TriggerBinding[];
  /** Playlists in their persisted order — the show view's playlist panel order. */
  playlists: Playlist[];
  presentationsById: ReadonlyMap<Id, Presentation>;
  lyricsById: ReadonlyMap<Id, Lyric>;
  slidesByItem: ReadonlyMap<string, Slide[]>;
  slideElementsBySlideId: ReadonlyMap<Id, SlideElement[]>;
  slideTagsById: ReadonlyMap<Id, SlideTag>;
  timersById: ReadonlyMap<Id, Timer>;
  /**
   * Live inherited-theme resolution of `slideElementsBySlideId`: linked
   * presentation and lyric slides resolve current theme styling — backed
   * by persisted themes overlaid with staged theme-editor drafts — while
   * explicit local overrides and authored content survive. Unlinked slides
   * share the raw array reference. Editing/diff paths must keep using the
   * raw `slideElementsBySlideId`.
   */
  liveSlideElementsBySlideId: ReadonlyMap<Id, SlideElement[]>;
  /** Live background resolution for linked slides (`backgroundSource === 'theme'` follows the theme). */
  liveSlidesById: ReadonlyMap<Id, Slide>;
  mediaAssetsById: ReadonlyMap<Id, MediaAsset>;
  overlaysById: ReadonlyMap<Id, Overlay>;
  presentationThemesById: ReadonlyMap<Id, PresentationTheme>;
  lyricThemesById: ReadonlyMap<Id, LyricTheme>;
  overlayThemesById: ReadonlyMap<Id, OverlayTheme>;
  stagesById: ReadonlyMap<Id, Stage>;
  cuesById: ReadonlyMap<Id, Cue>;
  automationsById: ReadonlyMap<Id, Automation>;
  /** Resolves a typed reference to its owning entity. */
  resolveItemRef: (ref: ItemRef | null | undefined) => Presentation | Lyric | null;
  /** Slides owned by one item, looked up by typed reference. */
  slidesForItemRef: (ref: ItemRef | null | undefined) => Slide[];
  /**
   * Resolves arbitrary (e.g. staged) elements for one slide against its
   * effective theme. Returns the input reference for unlinked slides and
   * reuses the previous output when neither the input nor the theme changed,
   * so editing surfaces can resolve per render without cache churn.
   */
  resolveElementsForSlide: (slideId: Id, elements: SlideElement[]) => SlideElement[];
}

/**
 * Puts a snapshot table in its persisted list order. `applyPatch` merges
 * upserts positionally — a row keeps the array slot it already had — so a
 * reorder patch changes each record's `order` without moving anything in the
 * array. Every consumer of an orderable table therefore has to sort, and doing
 * it here means the whole app sees one order (and the same array identity).
 */
function sortByOrder<T extends { id: Id; order: number; createdAt: string }>(rows: T[]): T[] {
  return rows
    .slice()
    .sort((left, right) => left.order - right.order || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

function byId<T extends { id: Id }>(rows: readonly T[]): Map<Id, T> {
  return new Map(rows.map((row) => [row.id, row]));
}

/** Keeps the previous array when no row changed; `extraKeys` are compared beside `id` and `updatedAt`. */
function stableArray<A extends readonly { id: Id; updatedAt: string }[]>(prev: A | null, next: A, extraKeys: readonly string[] = []): A {
  if (!prev || prev.length !== next.length) return next;
  for (let i = 0; i < next.length; i++) {
    if (prev[i].id !== next[i].id || prev[i].updatedAt !== next[i].updatedAt) return next;
    if (extraKeys.some((key) => (prev[i] as Record<string, unknown>)[key] !== (next[i] as Record<string, unknown>)[key])) return next;
  }
  return prev;
}

function readInputs(snapshot: AppSnapshot | null) {
  return {
    presentations: snapshot?.presentations ?? [],
    lyrics: snapshot?.lyrics ?? [],
    slides: snapshot?.slides ?? [],
    slideTags: sortByOrder(snapshot?.slideTags ?? []),
    slideElements: snapshot?.slideElements ?? [],
    mediaAssets: snapshot?.mediaAssets ?? [],
    overlays: sortByOrder(snapshot?.overlays ?? []),
    presentationThemes: sortByOrder(snapshot?.presentationThemes ?? []),
    lyricThemes: sortByOrder(snapshot?.lyricThemes ?? []),
    overlayThemes: sortByOrder(snapshot?.overlayThemes ?? []),
    stages: sortByOrder(snapshot?.stages ?? []),
    cues: snapshot?.cues ?? [],
    automations: sortByOrder(snapshot?.automations ?? []),
    triggerBindings: snapshot?.triggerBindings ?? [],
    playlists: sortByOrder(snapshot?.playlists ?? []),
    timers: sortByOrder(snapshot?.timers ?? []),
  };
}

type ProjectInputs = ReturnType<typeof readInputs>;

function assignStable<K extends keyof ProjectInputs>(
  result: ProjectInputs,
  prev: ProjectInputs | null,
  raw: ProjectInputs,
  key: K,
  extraKeys: readonly string[],
): void {
  result[key] = stableArray(prev?.[key] ?? null, raw[key], extraKeys);
}

interface ThemeLookup {
  presentationsById: ReadonlyMap<Id, Presentation>;
  lyricsById: ReadonlyMap<Id, Lyric>;
  presentationThemesById: ReadonlyMap<Id, PresentationTheme>;
  lyricThemesById: ReadonlyMap<Id, LyricTheme>;
}

/**
 * The theme a linked slide inherits from: the item's `themeId` resolved
 * through the staged draft projection first, then the persisted family map.
 * Overlays/stages/theme slides and items without a `themeId` yield null.
 */
function effectiveThemeForSlide(
  slide: Slide,
  lookup: ThemeLookup,
  projection: ThemeDraftProjection | null,
): { elements: SlideElement[]; background?: SlideBackground | null; updatedAt: string } | null {
  const ref = getSlideItemRef(slide);
  if (!ref) return null;
  const item = ref.type === 'presentation'
    ? lookup.presentationsById.get(ref.id)
    : lookup.lyricsById.get(ref.id);
  const themeId = item?.themeId;
  if (!themeId) return null;
  const draft = projection?.[ref.type]?.get(themeId);
  if (draft) return draft;
  const persisted = ref.type === 'presentation'
    ? lookup.presentationThemesById.get(themeId)
    : lookup.lyricThemesById.get(themeId);
  return persisted ?? null;
}

function runtimeBlankSlide(lyric: Lyric, position: 'start' | 'end', theme: LyricTheme | undefined): Slide {
  return {
    id: `runtime:lyric:${lyric.id}:blank:${position}`,
    background: theme?.background ?? null,
    backgroundSource: theme ? 'theme' : 'local',
    presentationId: null,
    lyricId: lyric.id,
    presentationThemeId: null,
    lyricThemeId: null,
    overlayThemeId: null,
    overlayId: null,
    stageId: null,
    kind: 'lyric',
    width: theme?.width ?? 1920,
    height: theme?.height ?? 1080,
    notes: '',
    order: position === 'start' ? -1 : Number.MAX_SAFE_INTEGER,
    createdAt: lyric.createdAt,
    updatedAt: lyric.updatedAt,
    runtimeBlank: position,
  };
}

export function lyricBlanks(lyric: Lyric, theme: LyricTheme | undefined) {
  const mode = lyric.blankSlideMode;
  return {
    start: mode === 'start' || mode === 'both' ? runtimeBlankSlide(lyric, 'start', theme) : null,
    end: mode === 'end' || mode === 'both' ? runtimeBlankSlide(lyric, 'end', theme) : null,
  };
}

export function withoutTextElements(elements: SlideElement[]): SlideElement[] {
  return elements.flatMap((element) => {
    if (element.type === 'text') return [];
    if (element.type !== 'group' || !('children' in element.payload)) {
      return [{ ...element, payload: { ...element.payload, locked: true } }];
    }
    return [{
      ...element,
      payload: { ...element.payload, locked: true, children: withoutTextElements(element.payload.children) },
    }];
  });
}

const projectContentCache = new WeakMap<AppSnapshot, ProjectContent>();
const projectedContentCache = new WeakMap<AppSnapshot, WeakMap<ThemeDraftProjection, ProjectContent>>();

export function useProjectContent({ includeThemeDrafts = true }: { includeThemeDrafts?: boolean } = {}): ProjectContent {
  const { snapshot } = useCast();
  const draftProjection = useContext(ThemeDraftProjectionContext);
  const themeDraftProjection = includeThemeDrafts ? draftProjection : null;
  // Per-slide stabilization for the live-resolved maps: a theme draft
  // keystroke must only swap the array/slide references whose resolved
  // output actually changed, never the whole project.
  const prevLiveRef = useRef<{
    elements: Map<Id, { sig: string; arr: SlideElement[] }>;
    slides: Map<Id, { sig: string; slide: Slide }>;
  }>({ elements: new Map(), slides: new Map() });
  const adhocResolveRef = useRef<Map<Id, { input: SlideElement[]; theme: object; arr: SlideElement[] }>>(new Map());

  const prevRef = useRef<ProjectInputs | null>(null);

  const stableInputs = useMemo(() => {
    const raw = readInputs(snapshot);
    const prev = prevRef.current;
    const result = {} as ProjectInputs;
    for (const key of Object.keys(raw) as (keyof ProjectInputs)[]) {
      // A media asset's proxy thumbnail changes without bumping `updatedAt`.
      assignStable(result, prev, raw, key, key === 'mediaAssets' ? ['thumbnailSrc'] : []);
    }
    prevRef.current = result;
    return result;
  }, [snapshot]);

  return useMemo(() => {
    const cacheKey = snapshot ?? null;
    if (cacheKey) {
      const cached = themeDraftProjection
        ? projectedContentCache.get(cacheKey)?.get(themeDraftProjection)
        : projectContentCache.get(cacheKey);
      if (cached) return cached;
    }

    const {
      presentations, lyrics, slides, slideTags, slideElements, mediaAssets, overlays,
      presentationThemes, lyricThemes, overlayThemes, stages, cues, automations, triggerBindings,
      playlists, timers,
    } = stableInputs;

    const presentationsById = byId(presentations);

    const lyricsById = byId(lyrics);

    const slidesByItem = new Map<string, Slide[]>();
    for (const item of presentations) slidesByItem.set(itemRefKey({ type: 'presentation', id: item.id }), []);
    for (const item of lyrics) slidesByItem.set(itemRefKey({ type: 'lyric', id: item.id }), []);
    for (const slide of slides) {
      const ref = getSlideItemRef(slide);
      if (!ref) continue;
      const key = itemRefKey(ref);
      const existing = slidesByItem.get(key) ?? [];
      existing.push(slide);
      slidesByItem.set(key, existing);
    }
    slidesByItem.forEach((contentSlides, key) => {
      slidesByItem.set(key, sortSlides(contentSlides));
    });
    const projectedSlides = [...slides];
    for (const lyric of lyrics) {
      const mode = lyric.blankSlideMode ?? 'none';
      if (mode === 'none') continue;
      const key = itemRefKey({ type: 'lyric', id: lyric.id });
      const contentSlides = slidesByItem.get(key) ?? [];
      const theme = lyric.themeId ? lyricThemes.find((candidate) => candidate.id === lyric.themeId) : undefined;
      const { start, end } = lyricBlanks(lyric, theme);
      if (start) {
        contentSlides.unshift(start);
        projectedSlides.push(start);
      }
      if (end) {
        contentSlides.push(end);
        projectedSlides.push(end);
      }
      slidesByItem.set(key, contentSlides);
    }

    const slideElementsBySlideId = new Map<Id, SlideElement[]>();
    for (const slide of projectedSlides) slideElementsBySlideId.set(slide.id, []);
    for (const element of slideElements) {
      const existing = slideElementsBySlideId.get(element.slideId) ?? [];
      existing.push(element);
      slideElementsBySlideId.set(element.slideId, existing);
    }
    slideElementsBySlideId.forEach((elements, slideId) => {
      slideElementsBySlideId.set(slideId, sortElements(elements));
    });

    const slideTagsById = byId(slideTags);

    const timersById = byId(timers);

    const mediaAssetsById = byId(mediaAssets);

    const overlaysById = byId(overlays);

    const presentationThemesById = byId(presentationThemes);

    const lyricThemesById = byId(lyricThemes);

    const overlayThemesById = byId(overlayThemes);

    const stagesById = byId(stages);

    const cuesById = byId(cues);

    const automationsById = byId(automations);

    const themeLookup: ThemeLookup = {
      presentationsById,
      lyricsById,
      presentationThemesById,
      lyricThemesById,
    };
    const slidesById = byId(projectedSlides);
    const resolveElementsForSlide = (slideId: Id, elements: SlideElement[]): SlideElement[] => {
      const slide = slidesById.get(slideId);
      if (!slide) return elements;
      const theme = effectiveThemeForSlide(slide, themeLookup, themeDraftProjection);
      if (!theme) return elements;
      const prev = adhocResolveRef.current.get(slideId);
      if (prev && prev.input === elements && prev.theme === theme) return prev.arr;
      const resolved = resolveLinkedSlideElements(theme, slideId, elements);
      const arr = slide.runtimeBlank ? withoutTextElements(resolved) : resolved;
      adhocResolveRef.current.set(slideId, { input: elements, theme, arr });
      return arr;
    };
    const prevLive = prevLiveRef.current;
    const liveSlideElementsBySlideId = new Map<Id, SlideElement[]>();
    const liveSlidesById = new Map<Id, Slide>();
    for (const slide of projectedSlides) {
      const rawElements = slideElementsBySlideId.get(slide.id) ?? [];
      const theme = effectiveThemeForSlide(slide, themeLookup, themeDraftProjection);
      if (!theme) {
        liveSlideElementsBySlideId.set(slide.id, rawElements);
        liveSlidesById.set(slide.id, slide);
        continue;
      }
      const resolved = resolveLinkedSlideElements(theme, slide.id, rawElements);
      const resolvedElements = slide.runtimeBlank ? withoutTextElements(resolved) : resolved;
      const elementsSig = JSON.stringify(resolvedElements);
      const prevElements = prevLive.elements.get(slide.id);
      const liveElements = prevElements && prevElements.sig === elementsSig ? prevElements.arr : resolvedElements;
      prevLive.elements.set(slide.id, { sig: elementsSig, arr: liveElements });
      liveSlideElementsBySlideId.set(slide.id, liveElements);

      const liveBackground = resolveLinkedSlideBackground(theme.background, slide.background, slide.backgroundSource);
      const liveSlide: Slide = liveBackground === slide.background ? slide : { ...slide, background: liveBackground };
      const slideSig = JSON.stringify(liveSlide);
      const prevSlide = prevLive.slides.get(slide.id);
      const stableSlide = prevSlide && prevSlide.sig === slideSig ? prevSlide.slide : liveSlide;
      prevLive.slides.set(slide.id, { sig: slideSig, slide: stableSlide });
      liveSlidesById.set(slide.id, stableSlide);
    }
    for (const id of [...prevLive.elements.keys()]) {
      if (!slideElementsBySlideId.has(id)) prevLive.elements.delete(id);
    }
    for (const id of [...prevLive.slides.keys()]) {
      if (!slideElementsBySlideId.has(id)) prevLive.slides.delete(id);
    }
    for (const id of [...adhocResolveRef.current.keys()]) {
      if (!slideElementsBySlideId.has(id)) adhocResolveRef.current.delete(id);
    }

    const resolveItemRef = (ref: ItemRef | null | undefined): Presentation | Lyric | null => {
      if (!ref) return null;
      if (ref.type === 'presentation') return presentationsById.get(ref.id) ?? null;
      return lyricsById.get(ref.id) ?? null;
    };

    const slidesForItemRef = (ref: ItemRef | null | undefined): Slide[] => {
      if (!ref) return [];
      return slidesByItem.get(itemRefKey(ref)) ?? [];
    };

    const content = {
      presentations,
      lyrics,
      slides,
      slideTags,
      slideElements,
      mediaAssets,
      overlays,
      presentationThemes,
      lyricThemes,
      overlayThemes,
      stages,
      cues,
      automations,
      triggerBindings,
      playlists,
      timers,
      presentationsById,
      lyricsById,
      slidesByItem,
      slideElementsBySlideId,
      slideTagsById,
      timersById,
      liveSlideElementsBySlideId,
      liveSlidesById,
      mediaAssetsById,
      overlaysById,
      presentationThemesById,
      lyricThemesById,
      overlayThemesById,
      stagesById,
      cuesById,
      automationsById,
      resolveItemRef,
      slidesForItemRef,
      resolveElementsForSlide,
    } satisfies ProjectContent;

    if (cacheKey) {
      if (themeDraftProjection) {
        let projections = projectedContentCache.get(cacheKey);
        if (!projections) { projections = new WeakMap(); projectedContentCache.set(cacheKey, projections); }
        projections.set(themeDraftProjection, content);
      } else projectContentCache.set(cacheKey, content);
    }

    return content;
  }, [snapshot, stableInputs, themeDraftProjection]);
}
