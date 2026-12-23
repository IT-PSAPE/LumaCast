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

/** Stands in for a projection that changes no slide, so every consumer shares one computed content. */
const NO_DRAFTS: ThemeDraftProjection = { presentation: null, lyric: null, overlay: null };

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
   *
   * A slide is resolved when it is asked for, so a change costs the slides on
   * screen rather than the whole project. That is why this cannot be iterated.
   */
  liveSlideElementsBySlideId: Pick<ReadonlyMap<Id, SlideElement[]>, 'get'>;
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
  if (!prev || prev === next || prev.length !== next.length) return next;
  for (let i = 0; i < next.length; i++) {
    if (prev[i].id !== next[i].id || prev[i].updatedAt !== next[i].updatedAt) return next;
    if (extraKeys.some((key) => (prev[i] as Record<string, unknown>)[key] !== (next[i] as Record<string, unknown>)[key])) return next;
  }
  return prev;
}

/** Keeps the previous array when it holds the very same rows. */
function keepUnchanged<T>(prev: T[] | undefined, next: T[]): T[] {
  return prev && prev.length === next.length && prev.every((row, index) => row === next[index]) ? prev : next;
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

function readStableInputs(snapshot: AppSnapshot | null, prev: ProjectInputs | null): ProjectInputs {
  const raw = readInputs(snapshot);
  const result = {} as ProjectInputs;
  for (const key of Object.keys(raw) as (keyof ProjectInputs)[]) {
    // A media asset's proxy thumbnail changes without bumping `updatedAt`.
    assignStable(result, prev, raw, key, key === 'mediaAssets' ? ['thumbnailSrc'] : []);
  }
  return result;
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
  projection: ThemeDraftProjection,
): { elements: SlideElement[]; background?: SlideBackground | null; updatedAt: string } | null {
  const ref = getSlideItemRef(slide);
  if (!ref) return null;
  const item = ref.type === 'presentation'
    ? lookup.presentationsById.get(ref.id)
    : lookup.lyricsById.get(ref.id);
  const themeId = item?.themeId;
  if (!themeId) return null;
  const draft = projection[ref.type]?.get(themeId);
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

interface LyricBlanks {
  theme: LyricTheme | undefined;
  start: Slide | null;
  end: Slide | null;
}

const lyricBlanksCache = new WeakMap<Lyric, LyricBlanks>();

/** The same song and theme rows give the same slide objects, like a persisted slide's. */
export function lyricBlanks(lyric: Lyric, theme: LyricTheme | undefined): LyricBlanks {
  const cached = lyricBlanksCache.get(lyric);
  if (cached && cached.theme === theme) return cached;
  const mode = lyric.blankSlideMode;
  const blanks = {
    theme,
    start: mode === 'start' || mode === 'both' ? runtimeBlankSlide(lyric, 'start', theme) : null,
    end: mode === 'end' || mode === 'both' ? runtimeBlankSlide(lyric, 'end', theme) : null,
  };
  lyricBlanksCache.set(lyric, blanks);
  return blanks;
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

/** One slide's elements as last resolved, and what they were resolved from. */
interface ResolvedSlide {
  input: SlideElement[];
  theme: { elements: SlideElement[]; updatedAt: string };
  output: SlideElement[];
}

/** Computed content, with what the next computation reuses from it. */
interface ProjectMemo {
  content: ProjectContent;
  inputs: ProjectInputs;
  /** Persisted slides and runtime blanks, before their theme background is applied. */
  slidesById: ReadonlyMap<Id, Slide>;
  resolvedLive: Map<Id, ResolvedSlide>;
  resolvedAdhoc: Map<Id, ResolvedSlide>;
}

const projectMemoCache = new WeakMap<AppSnapshot, WeakMap<ThemeDraftProjection, ProjectMemo>>();

export function useProjectContent({ includeThemeDrafts = true }: { includeThemeDrafts?: boolean } = {}): ProjectContent {
  const { snapshot } = useCast();
  const draftProjection = useContext(ThemeDraftProjectionContext);
  // Only presentation and lyric themes reach the slides resolved here.
  const drafts = includeThemeDrafts && (draftProjection?.presentation || draftProjection?.lyric) ? draftProjection : NO_DRAFTS;
  // What this consumer last saw. An edit or a theme draft keystroke must only
  // swap the references whose content changed, never the whole project.
  const previousRef = useRef<ProjectMemo | null>(null);

  return useMemo(() => {
    const cached = snapshot ? projectMemoCache.get(snapshot)?.get(drafts) : undefined;
    if (cached) {
      previousRef.current = cached;
      return cached.content;
    }
    const previous = previousRef.current;
    const inputs = readStableInputs(snapshot, previous?.inputs ?? null);

    const {
      presentations, lyrics, slides, slideTags, slideElements, mediaAssets, overlays,
      presentationThemes, lyricThemes, overlayThemes, stages, cues, automations, triggerBindings,
      playlists, timers,
    } = inputs;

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
    slidesByItem.forEach((contentSlides, key) => {
      slidesByItem.set(key, keepUnchanged(previous?.content.slidesByItem.get(key), contentSlides));
    });

    const slideElementsBySlideId = new Map<Id, SlideElement[]>();
    for (const slide of projectedSlides) slideElementsBySlideId.set(slide.id, []);
    for (const element of slideElements) {
      const existing = slideElementsBySlideId.get(element.slideId) ?? [];
      existing.push(element);
      slideElementsBySlideId.set(element.slideId, existing);
    }
    slideElementsBySlideId.forEach((elements, slideId) => {
      slideElementsBySlideId.set(slideId, keepUnchanged(previous?.content.slideElementsBySlideId.get(slideId), sortElements(elements)));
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
    const resolveSlide = (resolvedSlides: Map<Id, ResolvedSlide>, slideId: Id, input: SlideElement[]): SlideElement[] => {
      const slide = slidesById.get(slideId);
      const theme = slide ? effectiveThemeForSlide(slide, themeLookup, drafts) : null;
      if (!slide || !theme) return input;
      const last = resolvedSlides.get(slideId);
      // Staging another theme rebuilds every draft wrapper, so compare what is read from it.
      if (last && last.input === input && last.theme.elements === theme.elements && last.theme.updatedAt === theme.updatedAt) {
        return last.output;
      }
      const resolved = resolveLinkedSlideElements(theme, slideId, input);
      const next = slide.runtimeBlank ? withoutTextElements(resolved) : resolved;
      const output = last && JSON.stringify(last.output) === JSON.stringify(next) ? last.output : next;
      resolvedSlides.set(slideId, { input, theme, output });
      return output;
    };
    const carryOver = (resolvedSlides: Map<Id, ResolvedSlide> | undefined) => (
      new Map([...resolvedSlides ?? []].filter(([slideId]) => slidesById.has(slideId)))
    );
    const resolvedLive = carryOver(previous?.resolvedLive);
    const resolvedAdhoc = carryOver(previous?.resolvedAdhoc);
    const resolveElementsForSlide = (slideId: Id, elements: SlideElement[]) => resolveSlide(resolvedAdhoc, slideId, elements);
    const liveSlideElementsBySlideId: ProjectContent['liveSlideElementsBySlideId'] = {
      get: (slideId) => (slidesById.has(slideId)
        ? resolveSlide(resolvedLive, slideId, slideElementsBySlideId.get(slideId) ?? [])
        : undefined),
    };

    const liveSlidesById = new Map<Id, Slide>();
    for (const slide of projectedSlides) {
      const theme = effectiveThemeForSlide(slide, themeLookup, drafts);
      if (!theme) {
        liveSlidesById.set(slide.id, slide);
        continue;
      }
      const background = resolveLinkedSlideBackground(theme.background, slide.background, slide.backgroundSource);
      const last = previous?.content.liveSlidesById.get(slide.id);
      if (last && last.background === background && previous?.slidesById.get(slide.id) === slide) {
        liveSlidesById.set(slide.id, last);
        continue;
      }
      const liveSlide = background === slide.background ? slide : { ...slide, background };
      liveSlidesById.set(slide.id, last && JSON.stringify(last) === JSON.stringify(liveSlide) ? last : liveSlide);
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

    const memo: ProjectMemo = { content, inputs, slidesById, resolvedLive, resolvedAdhoc };
    previousRef.current = memo;
    if (snapshot) {
      let bySnapshot = projectMemoCache.get(snapshot);
      if (!bySnapshot) { bySnapshot = new WeakMap(); projectMemoCache.set(snapshot, bySnapshot); }
      bySnapshot.set(drafts, memo);
    }

    return content;
  }, [snapshot, drafts]);
}
