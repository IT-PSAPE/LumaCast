import { useLayoutEffect } from 'react';
import { resolveLinkedSlideBackground, resolveLinkedSlideElements, slideElementsText, type Slide, type SlideElement } from '@lumacast/composition';
import { sortElements, sortSlides } from '../utils/slides';
import { lyricBlanks, withoutTextElements } from './use-project-content';
import type { AppSnapshot } from '@lumacast/protocol';
import { useAppStore } from './app-store';
import { useSlideData } from './slide-context';
import { useAudio, usePresentationMediaLayer, usePresentationOverlayLayer, useStagePlayback } from './playback/playback-context';

export interface LiveHistoryTargets {
  slideId: string | null;
  overlayIds: readonly string[];
  stageId: string | null;
  mediaAssetIds: readonly string[];
}

function collectMediaReferences(value: unknown, ids: Set<string>, sources: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectMediaReferences(item, ids, sources);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if ((key === 'mediaAssetId' || key === 'assetId') && typeof item === 'string') ids.add(item);
    if (key === 'src' && typeof item === 'string') sources.add(item);
    if (item && typeof item === 'object') collectMediaReferences(item, ids, sources);
  }
}

// Use the same order, virtual blanks and inheritance as the playback surfaces.
// Only the current slide and (when bound) its successor need to be resolved.
function liveDeck(snapshot: AppSnapshot, id: string | null) {
  if (!id) return null;
  const persisted = snapshot.slides.find(slide => slide.id === id);
  const lyricId = persisted?.lyricId ?? /^runtime:lyric:(.+):blank:(?:start|end)$/.exec(id)?.[1];
  const lyric = lyricId ? snapshot.lyrics.find(row => row.id === lyricId) : undefined;
  const deck = persisted?.presentationId ? snapshot.presentations.find(row => row.id === persisted.presentationId) : undefined;
  if (!deck && !lyric) return null;
  const lyricTheme = lyric?.themeId ? snapshot.lyricThemes.find(row => row.id === lyric.themeId) : undefined;
  const theme = deck?.themeId ? snapshot.presentationThemes.find(row => row.id === deck.themeId) : lyricTheme;
  const blanks = lyric ? lyricBlanks(lyric, lyricTheme) : null;
  const slide = persisted ?? [blanks?.start, blanks?.end].find(row => row?.id === id);
  if (!slide) return null;

  function resolve(row: Slide) {
    const raw = sortElements(snapshot.slideElements.filter(element => element.slideId === row.id));
    if (!theme) return raw;
    const resolved = resolveLinkedSlideElements(theme, row.id, raw);
    return row.runtimeBlank ? withoutTextElements(resolved) : resolved;
  }

  return {
    slide,
    elements: resolve(slide),
    background: theme ? resolveLinkedSlideBackground(theme.background, slide.background, slide.backgroundSource) : slide.background,
    nextText() {
      const slides = sortSlides(snapshot.slides.filter(row => deck ? row.presentationId === deck.id : row.lyricId === lyricId));
      if (blanks?.start) slides.unshift(blanks.start);
      if (blanks?.end) slides.push(blanks.end);
      const next = slides[slides.findIndex(row => row.id === id) + 1];
      return next ? slideElementsText(resolve(next)) : null;
    },
  };
}

function liveProjection(snapshot: AppSnapshot, targets: LiveHistoryTargets) {
  const deck = liveDeck(snapshot, targets.slideId);
  const slide = deck?.slide;
  const mediaIds = new Set(targets.mediaAssetIds);
  const sources = new Set<string>();
  const timerIds = new Set<string>();
  let showNotes = false;
  let showNext = false;
  function renderedElements(elements: SlideElement[] = []): unknown[] {
    return elements.filter(row => row.payload.visible !== false).map(row => {
      const { id, type, x, y, width, height, rotation, opacity, zIndex, layer, payload } = row;
      if ('binding' in payload) {
        const binding = payload.binding;
        if (binding?.kind === 'slide-notes') showNotes = true;
        if (binding?.kind === 'next-slide-text') showNext = true;
        if (binding?.kind === 'timer' && binding.timerId) timerIds.add(binding.timerId);
      }
      const children = 'children' in payload ? renderedElements(payload.children) : undefined;
      return {
        id, type, x, y, width, height, rotation, opacity, zIndex, layer,
        payload: { ...payload, children, name: undefined, locked: undefined },
      };
    });
  }
  const stage = targets.stageId ? snapshot.stages.find(row => row.id === targets.stageId) : null;
  const surfaces = {
    slide: slide ? {
      id: slide.id, background: deck.background, width: slide.width, height: slide.height, kind: slide.kind,
      elements: renderedElements(deck.elements),
    } : null,
    overlays: targets.overlayIds.map(id => {
      const overlay = snapshot.overlays.find(row => row.id === id);
      return overlay ? {
        id, enabled: overlay.enabled, background: overlay.background, animation: overlay.animation,
        elements: renderedElements(overlay.elements),
      } : null;
    }),
    stage: stage ? {
      id: stage.id, width: stage.width, height: stage.height,
      background: stage.background, elements: renderedElements(stage.elements),
    } : null,
  };
  collectMediaReferences(surfaces, mediaIds, sources);
  return {
    surfaces,
    notes: showNotes ? slide?.notes : undefined,
    nextText: showNext ? deck?.nextText() : undefined,
    timers: timerIds.size ? (snapshot.timers ?? []).filter(row => timerIds.has(row.id)).map(row => ({
      ...row, createdAt: undefined, updatedAt: undefined, order: undefined, name: undefined,
    })) : [],
    mediaAssets: snapshot.mediaAssets.filter(row => mediaIds.has(row.id) || sources.has(row.src))
      .map(({ id, type, src, width, height, duration, codec }) => ({ id, type, src, width, height, duration, codec }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function isSafeCastHistoryStep(current: AppSnapshot, target: AppSnapshot, targets: LiveHistoryTargets): boolean {
  return JSON.stringify(liveProjection(current, targets)) === JSON.stringify(liveProjection(target, targets));
}

/** Keeps project history from changing a surface already on Program. */
export function HistoryLiveGuard() {
  const { liveSlide } = useSlideData();
  const { activeOverlayIds } = usePresentationOverlayLayer();
  const { mediaLayerAssetId, videoLayerAssetId } = usePresentationMediaLayer();
  const { currentAudioAssetId } = useAudio();
  const { currentStageId } = useStagePlayback();
  const setHistoryGuard = useAppStore((state) => state.setHistoryGuard);
  useLayoutEffect(() => {
    const targets: LiveHistoryTargets = {
      slideId: liveSlide?.id ?? null,
      overlayIds: activeOverlayIds,
      stageId: currentStageId,
      mediaAssetIds: [mediaLayerAssetId, videoLayerAssetId, currentAudioAssetId].filter((id): id is string => !!id),
    };
    if (!targets.slideId && targets.overlayIds.length === 0 && !targets.stageId && targets.mediaAssetIds.length === 0) {
      setHistoryGuard(null);
      return;
    }
    setHistoryGuard((current, target) => isSafeCastHistoryStep(current, target, targets));
    return () => setHistoryGuard(null);
  }, [currentAudioAssetId, currentStageId, liveSlide?.id, mediaLayerAssetId, activeOverlayIds, setHistoryGuard, videoLayerAssetId]);
  return null;
}
