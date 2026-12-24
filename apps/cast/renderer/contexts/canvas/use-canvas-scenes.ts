import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay, RenderScene, SceneSurface, Slide, SlideElement } from '@lumacast/composition';
import { getSlideItemRef, slideElementsText } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import type { AppSnapshot } from '@lumacast/protocol';
import { buildLayeredRenderScene, buildRenderScene, buildThumbnailScene } from '../../rendering/build-render-scene';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { useDeckEditor } from '../asset-editor/asset-editor-context';
import { useCast } from '../app-context';
import { useAppStore } from '../app-store';
import { usePresentationRenderLayer } from '../playback/playback-context';
import { useSlides } from '../slide-context';
import { useShownTimerReadings } from '../timers/use-shown-timer-readings';
import { useProjectContent } from '../use-project-content';
import { useWorkbench } from '../workbench-context';
import { EMPTY_SLIDE_ELEMENTS, thumbnailSourcePolicy } from './canvas-helpers';
import type { RenderSceneValue, SlideBindingValue } from './scene-contexts';

interface UseCanvasScenesInput {
  activeEditorSource: ActiveEditorSource;
  baseElements: SlideElement[];
  effectiveElements: SlideElement[];
  draftElements: Record<Id, Partial<SlideElement>>;
  isDeckEdit: boolean;
  currentDeckSlideId: Id | null;
}

/** The inputs on Program when editing begins. Playback membership stays fixed until editing ends. */
interface ProgramSceneInputs {
  slide: Slide | null;
  contentElements: SlideElement[];
  nextSlide: Slide | null;
  nextElements: SlideElement[];
  videoAsset: MediaAsset | null;
  videoPlayback: ReturnType<typeof usePresentationRenderLayer>['videoLayerPlayback'];
  mediaAsset: MediaAsset | null;
  overlays: Array<{ overlay: Overlay; opacityMultiplier: number; stackOrder: number; startedAt: number }>;
  includeContent: boolean;
  timerReadings: ReturnType<typeof useShownTimerReadings>;
  proxyMediaBySource: ReadonlyMap<string, string>;
}

/** Builds the edit / show / live / program / thumbnail render scenes. */
export function useCanvasScenes({
  activeEditorSource, baseElements, effectiveElements, draftElements, isDeckEdit, currentDeckSlideId,
}: UseCanvasScenesInput): RenderSceneValue {
  const { currentSlide, liveSlide, liveElements, nextLiveSlide, slideElementsById } = useSlides();
  const {
    liveSlideElementsBySlideId: projectLiveElementsBySlideId,
    liveSlidesById: projectLiveSlidesById,
    resolveElementsForSlide,
  } = useProjectContent();
  // Program must never use the live theme draft projection when a save completes.
  const persistedProject = useProjectContent({ includeThemeDrafts: false });
  const { snapshot } = useCast();
  const { getSlideElements } = useDeckEditor();
  const { mediaLayerAsset, videoLayerAsset, videoLayerPlayback, activeOverlays, contentLayerVisible } = usePresentationRenderLayer();
  const { state: { workbenchMode } } = useWorkbench();
  // A layered scene takes only its overlays' timers. Slide text gets its own through `BindingProvider`.
  const timerReadings = useShownTimerReadings(useMemo(() => activeOverlays.flatMap(({ overlay }) => overlay.elements), [activeOverlays]));
  const mediaProxyBySource = useMediaProxyMap();

  // Live inherited themes: the item editor paints the resolved slide (current
  // theme styling with local overrides preserved) while all editing state
  // (selection, drafts, history, staged writes) keeps operating on the raw
  // persisted rows underneath — resolved rows keep stable persisted IDs, so
  // the two layers address the same elements.
  const editScene = useMemo(() => {
    if (isDeckEdit && currentDeckSlideId) {
      const resolvedBase = resolveElementsForSlide(currentDeckSlideId, baseElements);
      const withDrafts = resolvedBase.map((element) => {
        const patch = draftElements[element.id];
        return patch ? { ...element, ...patch } : element;
      });
      return buildRenderScene(activeEditorSource.frame, withDrafts, { proxyMediaBySource: mediaProxyBySource });
    }
    return buildRenderScene(activeEditorSource.frame, effectiveElements, { proxyMediaBySource: mediaProxyBySource });
  }, [activeEditorSource.frame, baseElements, currentDeckSlideId, draftElements, effectiveElements, isDeckEdit, mediaProxyBySource, resolveElementsForSlide]);

  const showScene = useMemo(() => {
    const currentElements = currentSlide ? (slideElementsById.get(currentSlide.id) ?? EMPTY_SLIDE_ELEMENTS) : EMPTY_SLIDE_ELEMENTS;
    const frame = currentSlide ? (projectLiveSlidesById.get(currentSlide.id) ?? currentSlide) : currentSlide;
    return buildRenderScene(frame, currentElements, { proxyMediaBySource: mediaProxyBySource });
  }, [currentSlide, mediaProxyBySource, projectLiveSlidesById, slideElementsById]);

  const liveScene = useMemo(() => {
    return buildLayeredRenderScene({
      slide: liveSlide ? (projectLiveSlidesById.get(liveSlide.id) ?? liveSlide) : liveSlide,
      contentElements: liveElements,
      videoAsset: videoLayerAsset,
      videoPlayback: videoLayerPlayback,
      mediaAsset: mediaLayerAsset,
      overlays: activeOverlays.map((overlay) => ({
        overlay: overlay.overlay,
        opacityMultiplier: 1,
        stackOrder: overlay.stackOrder,
        startedAt: overlay.startedAt,
      })),
      includeContent: contentLayerVisible,
      timerReadings,
    }, { proxyMediaBySource: mediaProxyBySource });
  }, [activeOverlays, contentLayerVisible, liveElements, liveSlide, mediaLayerAsset, mediaProxyBySource, projectLiveSlidesById, timerReadings, videoLayerAsset, videoLayerPlayback]);

  // Stream is not editing: what LumaCast has on air keeps updating exactly as in Show.
  const isEditing = workbenchMode !== 'show' && workbenchMode !== 'stream';
  const liveSlideId = liveSlide?.id ?? null;
  const isEditingRef = useRef(isEditing);
  isEditingRef.current = isEditing;
  const liveSlideIdRef = useRef(liveSlideId);
  liveSlideIdRef.current = liveSlideId;
  const [frozenInputs, setFrozenInputs] = useState<ProgramSceneInputs | null>(null);
  const [commitRequest, setCommitRequest] = useState<{
    snapshot: AppSnapshot | null;
    mode: typeof workbenchMode;
    slideId: Id | null;
  } | null>(null);
  const persistedInputs = useMemo<ProgramSceneInputs>(() => ({
    slide: liveSlide ? (persistedProject.liveSlidesById.get(liveSlide.id) ?? liveSlide) : null,
    contentElements: liveSlide ? (persistedProject.liveSlideElementsBySlideId.get(liveSlide.id) ?? []) : [],
    nextSlide: nextLiveSlide ? (persistedProject.liveSlidesById.get(nextLiveSlide.id) ?? nextLiveSlide) : null,
    nextElements: nextLiveSlide ? (persistedProject.liveSlideElementsBySlideId.get(nextLiveSlide.id) ?? []) : [],
    videoAsset: videoLayerAsset,
    videoPlayback: videoLayerPlayback,
    mediaAsset: mediaLayerAsset,
    overlays: activeOverlays.map((layer) => ({
      overlay: layer.overlay, opacityMultiplier: 1, stackOrder: layer.stackOrder, startedAt: layer.startedAt,
    })),
    includeContent: contentLayerVisible,
    timerReadings,
    proxyMediaBySource: mediaProxyBySource,
  }), [activeOverlays, contentLayerVisible, liveSlide, mediaLayerAsset, mediaProxyBySource, nextLiveSlide,
    persistedProject, timerReadings, videoLayerAsset, videoLayerPlayback]);
  const latestInputsRef = useRef(persistedInputs);
  latestInputsRef.current = persistedInputs;
  useLayoutEffect(() => {
    // An explicit take starts a new freeze, even if the editor stays open.
    // Clearing the live slide also discards its frozen inputs and pending save.
    setFrozenInputs(isEditing && liveSlideId !== null ? latestInputsRef.current : null);
    setCommitRequest(null);
  }, [isEditing, liveSlideId]);

  const commitProgramScene = useCallback(() => {
    if (isEditingRef.current && liveSlideIdRef.current === liveSlideId) {
      // A push updates the store before its promise resolves. React may have
      // rendered that snapshot already, or may still be rendering the old one.
      setCommitRequest({ snapshot: useAppStore.getState().snapshot, mode: workbenchMode, slideId: liveSlideId });
    }
  }, [liveSlideId, workbenchMode]);

  useEffect(() => {
    if (!isEditing || !commitRequest || commitRequest.slideId !== liveSlideId) return;
    // A later store snapshot can supersede the requested one before React
    // renders it. In that case the current store snapshot is also safe to use.
    if (snapshot !== commitRequest.snapshot && snapshot !== useAppStore.getState().snapshot) return;
    setFrozenInputs((previous) => {
      if (!previous) return latestInputsRef.current;
      if (commitRequest.mode === 'item-editor' || commitRequest.mode === 'theme-editor') {
        if (!previous.slide) return previous;
        const slideId = previous.slide.id;
        const slide = persistedProject.liveSlidesById.get(slideId) ?? previous.slide;
        const itemSlides = persistedProject.slidesForItemRef(getSlideItemRef(slide));
        const slideIndex = itemSlides.findIndex((item) => item.id === slideId);
        const nextSlide = slideIndex >= 0 ? itemSlides[slideIndex + 1] ?? null : null;
        return {
          ...previous,
          slide,
          contentElements: persistedProject.liveSlideElementsBySlideId.get(slideId) ?? previous.contentElements,
          nextSlide: nextSlide ? (persistedProject.liveSlidesById.get(nextSlide.id) ?? nextSlide) : null,
          nextElements: nextSlide ? (persistedProject.liveSlideElementsBySlideId.get(nextSlide.id) ?? []) : [],
        };
      }
      if (commitRequest.mode === 'overlay-editor') {
        return {
          ...previous,
          overlays: previous.overlays.flatMap((layer) => {
            const overlay = persistedProject.overlaysById.get(layer.overlay.id);
            return overlay ? [{ ...layer, overlay }] : [];
          }),
        };
      }
      return previous;
    });
    setCommitRequest(null);
  }, [commitRequest, isEditing, liveSlideId, persistedProject, snapshot]);

  const frozenTimerReadings = useShownTimerReadings(useMemo(
    () => frozenInputs?.overlays.flatMap(({ overlay }) => overlay.elements) ?? [], [frozenInputs],
  ));
  const frozenProgramScene = useMemo(() => frozenInputs
    ? buildLayeredRenderScene(
      { ...frozenInputs, includeContent: contentLayerVisible, timerReadings: frozenTimerReadings },
      { proxyMediaBySource: frozenInputs.proxyMediaBySource },
    )
    : null, [contentLayerVisible, frozenInputs, frozenTimerReadings]);

  const persistedProgramScene = useMemo(() => (
    buildLayeredRenderScene(persistedInputs, { proxyMediaBySource: persistedInputs.proxyMediaBySource })
  ), [persistedInputs]);
  // Never render a previous slide's freeze while the new take is being committed.
  const useFrozenProgram = isEditing && liveSlideId !== null && frozenInputs?.slide?.id === liveSlideId;
  const programInputs = useFrozenProgram && frozenInputs ? frozenInputs : persistedInputs;
  const programScene = useFrozenProgram && frozenProgramScene ? frozenProgramScene : persistedProgramScene;
  const programSlideBinding = useMemo<SlideBindingValue>(() => ({
    currentSlideText: programInputs.slide ? slideElementsText(programInputs.contentElements) : null,
    nextSlideText: programInputs.nextSlide ? slideElementsText(programInputs.nextElements) : null,
    slideNotes: programInputs.slide?.notes ?? null,
  }), [programInputs.slide, programInputs.contentElements, programInputs.nextSlide, programInputs.nextElements]);

  // Thumbnail scene cache keyed by slide id. Each entry remembers every
  // reference that contributes to the built scene. `stableArray` in
  // useProjectContent keeps these refs stable when content is unchanged, so
  // selection and layout renders still hit the cache while derivative and
  // resolved-theme updates rebuild the media keys and frame they changed.
  const thumbnailCacheRef = useRef<Map<Id, {
    frame: Slide;
    elements: SlideElement[];
    mediaProxyBySource: ReadonlyMap<string, string>;
    scene: RenderScene;
  }>>(new Map());

  useEffect(() => {
    const cache = thumbnailCacheRef.current;
    for (const id of cache.keys()) {
      if (!projectLiveSlidesById.has(id)) cache.delete(id);
    }
  }, [projectLiveSlidesById]);

  const getThumbnailScene = useCallback((slideId: Id, surface: SceneSurface): RenderScene | null => {
    // The live projection includes generated lyric blanks as well as stored slides.
    const frame = projectLiveSlidesById.get(slideId);
    if (!frame) return null;
    const policy = thumbnailSourcePolicy(surface, currentSlide?.id === slideId);
    const elements = policy === 'draft'
      ? resolveElementsForSlide(slideId, currentSlide?.id === slideId ? effectiveElements : getSlideElements(slideId))
      : (projectLiveElementsBySlideId.get(slideId) ?? []);
    const cache = thumbnailCacheRef.current;
    const cached = cache.get(slideId);
    if (
      cached
      && cached.frame === frame
      && cached.elements === elements
      && cached.mediaProxyBySource === mediaProxyBySource
    ) {
      return cached.scene;
    }
    const scene = buildThumbnailScene(frame, elements, { proxyMediaBySource: mediaProxyBySource });
    cache.set(slideId, { frame, elements, mediaProxyBySource, scene });
    return scene;
  }, [currentSlide?.id, effectiveElements, getSlideElements, mediaProxyBySource, projectLiveElementsBySlideId, projectLiveSlidesById, resolveElementsForSlide]);

  return useMemo<RenderSceneValue>(() => ({
    editScene, showScene, liveScene, programScene, programSlideBinding, getThumbnailScene, commitProgramScene,
  }), [commitProgramScene, editScene, getThumbnailScene, liveScene, programScene, programSlideBinding, showScene]);
}
