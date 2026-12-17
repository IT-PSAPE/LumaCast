import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { RenderScene, SceneSurface, Slide, SlideElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { buildLayeredRenderScene, buildRenderScene, buildThumbnailScene } from '../../rendering/build-render-scene';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { useDeckEditor } from '../asset-editor/asset-editor-context';
import { usePresentationRenderLayer } from '../playback/playback-context';
import { useSlides } from '../slide-context';
import { useTimers } from '../timers/timers-context';
import { useProjectContent } from '../use-project-content';
import { useWorkbench } from '../workbench-context';
import { EMPTY_SLIDE_ELEMENTS, thumbnailSourcePolicy } from './canvas-helpers';
import type { RenderSceneValue } from './scene-contexts';

interface UseCanvasScenesInput {
  activeEditorSource: ActiveEditorSource;
  baseElements: SlideElement[];
  effectiveElements: SlideElement[];
  draftElements: Record<Id, Partial<SlideElement>>;
  isDeckEdit: boolean;
  currentDeckSlideId: Id | null;
}

/** Builds the edit / show / live / program / thumbnail render scenes. */
export function useCanvasScenes({
  activeEditorSource, baseElements, effectiveElements, draftElements, isDeckEdit, currentDeckSlideId,
}: UseCanvasScenesInput): RenderSceneValue {
  const { currentSlide, liveSlide, liveElements, slideElementsById } = useSlides();
  const {
    liveSlideElementsBySlideId: projectLiveElementsBySlideId,
    liveSlidesById: projectLiveSlidesById,
    resolveElementsForSlide,
  } = useProjectContent();
  const { getSlideElements } = useDeckEditor();
  const { mediaLayerAsset, videoLayerAsset, videoLayerPlayback, activeOverlays, contentLayerVisible } = usePresentationRenderLayer();
  const { state: { workbenchMode } } = useWorkbench();
  const { readings: timerReadings } = useTimers();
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
  const [frozenProgramScene, setFrozenProgramScene] = useState<RenderScene | null>(null);
  const pendingCommitRef = useRef(false);
  // Latest live scene, so the freeze effect below fires only on edit-mode flips.
  const liveSceneRef = useRef(liveScene);
  useEffect(() => {
    liveSceneRef.current = liveScene;
  }, [liveScene]);

  useEffect(() => {
    if (isEditing) {
      setFrozenProgramScene(liveSceneRef.current);
    } else {
      setFrozenProgramScene(null);
      pendingCommitRef.current = false;
    }
  }, [isEditing]);

  useEffect(() => {
    if (pendingCommitRef.current && isEditing) {
      setFrozenProgramScene(liveScene);
      pendingCommitRef.current = false;
    }
  }, [isEditing, liveScene]);

  const commitProgramScene = useCallback(() => {
    pendingCommitRef.current = true;
  }, []);

  const hasLiveProgram = liveSlide !== null;
  const programScene = !hasLiveProgram ? liveScene : isEditing && frozenProgramScene ? frozenProgramScene : liveScene;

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
    editScene, showScene, liveScene, programScene, getThumbnailScene, commitProgramScene,
  }), [commitProgramScene, editScene, getThumbnailScene, liveScene, programScene, showScene]);
}
