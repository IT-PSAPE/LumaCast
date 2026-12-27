import { forwardRef, useCallback, useEffect, useRef } from 'react';
import { flattenSourceNodes, isPageSource, type SourceCrop, type StreamProject, type StreamScene, type StreamSource, MAX_SCENE_REFERENCE_DEPTH } from '@lumacast/stream-model';
import { isParked, startCompositionClock } from './composition-clock';
import type { LiveFrames } from './live-frames';
import { canMirrorCapture, publishCanvasFrame } from './canvas-frames';
import { countPicture } from './picture-rate';
import { ChromaKeyProcessor } from './chroma-key';
import { shouldShowMediaFrame } from '../source/media-playback';
import { isOnlineVideoUnavailable, onlineVideoState } from '../source/online-video-playback';
import { pictureTransform } from '../source/source-transform';
import { currentSourceSlideIndex, isSlideSource, slideshowImageElementKey, sourceSlideImages } from '../source/slideshow';
import type { SceneTransition } from './scene-transition';
import { drawCameraColorBars, drawUnavailablePlaceholder } from './source-placeholders';
import { drawTextSource } from './text-overlay';
import { fitCanvasToOutput } from './output-scaling';
import { hasLiveVideoTrack } from './live-video-track';
import { sourceRenderList } from './source-render-list';
import { sceneSourceBufferSize } from './scene-source-buffer';


function rotateSourceContext(context: CanvasRenderingContext2D, source: StreamSource): void {
  const rotation = source.transform.rotation ?? 0;
  if (rotation === 0) return;
  const centerX = source.transform.x + source.transform.width / 2;
  const centerY = source.transform.y + source.transform.height / 2;
  context.translate(centerX, centerY);
  context.rotate(rotation * Math.PI / 180);
  context.translate(-centerX, -centerY);
}

/** Returns null when keying is unavailable; the source is then drawn as it is. */
interface FrameRenderer {
  live?: LiveFrames;
  /** Told about each video picture drawn. */
  onPicture?: (video: HTMLVideoElement, drawn: HTMLVideoElement | VideoFrame) => void;
  render: (...args: Parameters<ChromaKeyProcessor['render']>) => HTMLCanvasElement | null;
}

interface Props {
  project: StreamProject;
  scene: StreamScene;
  videoElements: Map<string, HTMLVideoElement>;
  /** Optional per-view video elements take precedence for matching runtime IDs. */
  overlayVideoElements?: ReadonlyMap<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  renderScale?: number;
  /** Limits thumbnail composition work while keeping Program output uncapped by default. */
  maxFrameRate?: number;
  /** Composes faster than the project's output, for a display. Encoders still take the output's own rate from it. */
  minFrameRate?: number;
  /** A native sender reads this canvas independently of display subscribers. */
  sending?: boolean;
  /** Stops rendering offscreen thumbnails while preserving their last frame. */
  renderEnabled?: boolean;
  /** Frozen outgoing graph for animated Program transitions. */
  outgoingProject?: StreamProject | null;
  outgoingScene?: StreamScene | null;
  transition?: SceneTransition | null;
  onTransitionEnd?: () => void;
}

function clampCrop(crop: SourceCrop | undefined, width: number, height: number): SourceCrop {
  const left = Math.min(crop?.left ?? 0, width);
  const right = Math.min(crop?.right ?? 0, width - left);
  const top = Math.min(crop?.top ?? 0, height);
  const bottom = Math.min(crop?.bottom ?? 0, height - top);
  return { left, right, top, bottom };
}

function drawSources(
  context: CanvasRenderingContext2D,
  sources: readonly StreamSource[],
  canvasWidth: number,
  canvasHeight: number,
  videos: Map<string, HTMLVideoElement>,
  overlayVideos: ReadonlyMap<string, HTMLVideoElement> | undefined,
  images: Map<string, HTMLImageElement>,
  keyProcessor: FrameRenderer,
  scenesById: Map<string, StreamScene>,
  sceneCanvases: Map<string, HTMLCanvasElement>,
  scenePath: Set<string>,
  referenceDepth: number,
  pixelScaleX: number,
  pixelScaleY: number,
): void {
  for (const { source, runtimeSourceId, filter } of sourceRenderList(sources)) {
    context.save();
    if (filter !== 'none') context.filter = filter;
    context.globalAlpha *= (source.filters?.opacity ?? 100) / 100;
    const { x, y, width: boxWidth, height: boxHeight } = source.transform;
    if (source.kind === 'scene') {
      rotateSourceContext(context, source);
      const referencedSceneId = source.referencedSceneId;
      const referencedScene = referencedSceneId ? scenesById.get(referencedSceneId) : undefined;
      if (referencedScene && referenceDepth < MAX_SCENE_REFERENCE_DEPTH && !scenePath.has(referencedScene.id)) {
        const bufferSize = sceneSourceBufferSize(boxWidth, boxHeight, pixelScaleX, pixelScaleY);
        let sceneCanvas = sceneCanvases.get(runtimeSourceId);
        if (!sceneCanvas) {
          sceneCanvas = document.createElement('canvas');
          sceneCanvases.set(runtimeSourceId, sceneCanvas);
        }
        if (sceneCanvas.width !== bufferSize.width) sceneCanvas.width = bufferSize.width;
        if (sceneCanvas.height !== bufferSize.height) sceneCanvas.height = bufferSize.height;
        const sceneContext = sceneCanvas.getContext('2d');
        if (sceneContext) {
          sceneContext.setTransform(1, 0, 0, 1, 0, 0);
          sceneContext.globalAlpha = 1;
          sceneContext.filter = 'none';
          sceneContext.clearRect(0, 0, sceneCanvas.width, sceneCanvas.height);
          const nestedPixelScaleX = bufferSize.width / canvasWidth;
          const nestedPixelScaleY = bufferSize.height / canvasHeight;
          sceneContext.setTransform(nestedPixelScaleX, 0, 0, nestedPixelScaleY, 0, 0);
          scenePath.add(referencedScene.id);
          drawSources(sceneContext, referencedScene.sources, canvasWidth, canvasHeight, videos, overlayVideos, images, keyProcessor, scenesById, sceneCanvases, scenePath, referenceDepth + 1, nestedPixelScaleX, nestedPixelScaleY);
          scenePath.delete(referencedScene.id);
          try { context.drawImage(sceneCanvas, x, y, boxWidth, boxHeight); } catch { /* The target scene may be changing while its frame is drawn. */ }
        }
      }
    } else if (source.kind === 'color') {
      rotateSourceContext(context, source);
      context.fillStyle = source.color ?? '#17191f';
      context.fillRect(x, y, boxWidth, boxHeight);
    } else if (source.kind === 'text') {
      rotateSourceContext(context, source);
      drawTextSource(context, source);
    } else if (source.kind === 'image' || isPageSource(source) || isSlideSource(source)) {
      const slideshowImages = sourceSlideImages(source);
      const slideIndex = isSlideSource(source) ? currentSourceSlideIndex(source) : -1;
      const imageKey = slideshowImageElementKey(runtimeSourceId, slideshowImages, slideIndex);
      const image = images.get(imageKey);
      if (source.kind === 'online-video' && !shouldShowMediaFrame(onlineVideoState(runtimeSourceId)?.ended === true, source.showNothingWhenPlaybackEnds ?? true)) {
        // Played to its end.
      } else if (image?.complete && image.naturalWidth > 0) {
        const crop = clampCrop(source.crop, image.naturalWidth, image.naturalHeight);
        const cropWidth = image.naturalWidth - crop.left - crop.right;
        const cropHeight = image.naturalHeight - crop.top - crop.bottom;
        if (cropWidth > 0 && cropHeight > 0) {
          const frame = pictureTransform(source, { width: image.naturalWidth, height: image.naturalHeight });
          let keyed: HTMLCanvasElement | null = null;
          if (source.chromaKey?.enabled) {
            try { keyed = keyProcessor.render(image, frame, source.chromaKey, crop, image.naturalWidth, image.naturalHeight); } catch { /* Keep drawing the original if a frame cannot be keyed. */ }
          }
          try {
            if (keyed) context.drawImage(keyed, 0, 0, canvasWidth, canvasHeight);
            else {
              rotateSourceContext(context, source);
              context.drawImage(image, crop.left, crop.top, cropWidth, cropHeight, frame.x, frame.y, frame.width, frame.height);
            }
          } catch { /* The image may become unavailable while it decodes. */ }
        }
      } else if (source.kind === 'image' && (!source.assetId || !image || image.dataset.sourceUnavailable === 'true')) {
        rotateSourceContext(context, source);
        drawUnavailablePlaceholder(context, x, y, boxWidth, boxHeight, 'Image unavailable');
      } else if (source.kind === 'browser' && (!image || image.dataset.sourceUnavailable === 'true')) {
        rotateSourceContext(context, source);
        drawUnavailablePlaceholder(context, x, y, boxWidth, boxHeight, 'Browser unavailable');
      } else if (source.kind === 'online-video' && isOnlineVideoUnavailable(runtimeSourceId)) {
        rotateSourceContext(context, source);
        drawUnavailablePlaceholder(context, x, y, boxWidth, boxHeight, 'Video unavailable');
      } else if (isSlideSource(source) && (slideIndex < 0 || !image || image.dataset.sourceUnavailable === 'true')) {
        rotateSourceContext(context, source);
        drawUnavailablePlaceholder(context, x, y, boxWidth, boxHeight, source.kind === 'presentation' ? 'Presentation unavailable' : 'Image unavailable');
      }
    } else {
      const video = overlayVideos?.get(runtimeSourceId) ?? videos.get(runtimeSourceId);
      const isCaptureSource = source.kind === 'camera' || source.kind === 'display' || source.kind === 'window' || source.kind === 'ndi' || source.kind === 'host-feed';
      const hasLiveCaptureTrack = isCaptureSource && hasLiveVideoTrack(video);
      const hasVideoFrame = video
        && (!isCaptureSource || hasLiveCaptureTrack)
        && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        && video.videoWidth > 0 && video.videoHeight > 0;
      const ended = video?.ended === true || (source.kind === 'media' && video?.dataset.runtimeMediaEnded === 'true');
      const canDrawVideoFrame = hasVideoFrame && video && shouldShowMediaFrame(ended, source.showNothingWhenPlaybackEnds ?? true);
      if (canDrawVideoFrame && video) {
        const frame = isCaptureSource ? keyProcessor.live?.get(video) ?? video : video;
        const crop = clampCrop(source.crop, video.videoWidth, video.videoHeight);
        const cropWidth = video.videoWidth - crop.left - crop.right;
        const cropHeight = video.videoHeight - crop.top - crop.bottom;
        if (cropWidth > 0 && cropHeight > 0) {
          let keyed: HTMLCanvasElement | null = null;
          if (source.chromaKey?.enabled) {
            try { keyed = keyProcessor.render(frame, source.transform, source.chromaKey, crop, video.videoWidth, video.videoHeight); } catch { /* Keep drawing the original if a frame cannot be keyed. */ }
          }
          try {
            if (keyed) context.drawImage(keyed, 0, 0, canvasWidth, canvasHeight);
            else {
              rotateSourceContext(context, source);
              context.drawImage(frame, crop.left, crop.top, cropWidth, cropHeight, x, y, boxWidth, boxHeight);
            }
            keyProcessor.onPicture?.(video, frame);
          } catch { /* A frame may become unavailable while capture ends. */ }
        }
      } else if (isCaptureSource) {
        rotateSourceContext(context, source);
        drawCameraColorBars(context, x, y, boxWidth, boxHeight);
      } else if (source.kind === 'media' && source.mediaKind === 'video'
        && (!source.assetId || !video || video.error || video.dataset.sourceUnavailable === 'true')) {
        rotateSourceContext(context, source);
        drawUnavailablePlaceholder(context, x, y, boxWidth, boxHeight, 'Media unavailable');
      }
    }
    context.restore();
  }
}


function drawScene(
  context: CanvasRenderingContext2D,
  scene: StreamScene,
  canvasWidth: number,
  canvasHeight: number,
  videos: Map<string, HTMLVideoElement>,
  overlayVideos: ReadonlyMap<string, HTMLVideoElement> | undefined,
  images: Map<string, HTMLImageElement>,
  keyProcessor: FrameRenderer,
  scenesById: Map<string, StreamScene>,
  sceneCanvases: Map<string, HTMLCanvasElement>,
  pixelScaleX: number,
  pixelScaleY: number,
  alpha: number,
  offsetX = 0,
): void {
  context.save();
  context.globalAlpha = alpha;
  if (offsetX !== 0) context.translate(offsetX, 0);
  drawSources(context, scene.sources, canvasWidth, canvasHeight, videos, overlayVideos, images, keyProcessor, scenesById, sceneCanvases, new Set([scene.id]), 0, pixelScaleX, pixelScaleY);
  context.restore();
}

/** The scene and every scene shown inside it. The list stays the same one until any of those changes. */
function useDrawnScenes(scene: StreamScene, scenes: StreamScene[]): StreamScene[] {
  const drawn = new Set([scene]);
  for (const { sources } of drawn) {
    for (const source of flattenSourceNodes(sources)) {
      const nested = source.kind === 'scene' && scenes.find((item) => item.id === source.referencedSceneId);
      if (nested) drawn.add(nested);
    }
  }
  const last = useRef<StreamScene[]>([]);
  if (last.current.length !== drawn.size || last.current.some((item) => !drawn.has(item))) last.current = [...drawn];
  return last.current;
}

export const CanvasComposition = forwardRef<HTMLCanvasElement, Props>(function CanvasComposition(
  { project, scene, videoElements, overlayVideoElements, imageElements, renderScale = 1, maxFrameRate, minFrameRate = 0, sending = false, renderEnabled = true, outgoingProject, outgoingScene, transition, onTransitionEnd },
  canvasRef,
) {
  const localCanvas = useRef<HTMLCanvasElement | null>(null);
  const setCanvas = useCallback((element: HTMLCanvasElement | null) => {
    localCanvas.current = element;
    if (typeof canvasRef === 'function') canvasRef(element);
    else if (canvasRef) canvasRef.current = element;
  }, [canvasRef]);
  const onTransitionEndRef = useRef(onTransitionEnd);
  onTransitionEndRef.current = onTransitionEnd;
  const renderScaleRef = useRef(renderScale);
  renderScaleRef.current = renderScale;
  const { baseWidth, baseHeight, width: outputWidth, height: outputHeight } = project.output;
  const frameRate = Math.max(project.output.frameRate, minFrameRate);
  const drawnScenes = useDrawnScenes(scene, project.scenes);
  // A transition can come from any scene.
  const scenes = transition ? project.scenes : drawnScenes;
  useEffect(() => {
    const canvas = localCanvas.current;
    if (!canvas || !renderEnabled) return;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return;
    const canvasViewport = fitCanvasToOutput(
      { width: baseWidth, height: baseHeight },
      { width: outputWidth, height: outputHeight },
    );
    const resizeCanvas = () => {
      const scale = Math.max(0.1, Math.min(1, renderScaleRef.current));
      const canvasWidth = Math.max(1, Math.round(outputWidth * scale));
      const canvasHeight = Math.max(1, Math.round(outputHeight * scale));
      if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
      if (canvas.height !== canvasHeight) canvas.height = canvasHeight;
      return scale;
    };
    const initialScale = resizeCanvas();
    let finishedTransition = false;
    let keyProcessor: ChromaKeyProcessor | null | undefined;
    const scenesById = new Map(scenes.map((item) => [item.id, item]));
    const outgoingScenesById = new Map((outgoingProject?.scenes ?? scenes).map((item) => [item.id, item]));
    const sceneCanvases = new Map<string, HTMLCanvasElement>();
    const entries = sourceRenderList(scene.sources);
    const mirrorId = canMirrorCapture(entries.map((entry) => entry.source), {
      baseWidth, baseHeight, width: outputWidth, height: outputHeight,
    }) ? entries[0].runtimeSourceId : null;
    let keyRenderScale = initialScale * Math.min(1, canvasViewport.scale);
    // Opened for the first keyed source only: the browser drops the oldest WebGL context past 16, and a collection can
    // show more scene thumbnails than that.
    const keyRenderer: FrameRenderer = {
      render: (...args) => {
        if (keyProcessor === undefined) {
          try { keyProcessor = new ChromaKeyProcessor(baseWidth, baseHeight, keyRenderScale); } catch { keyProcessor = null; /* Chroma key is unavailable when WebGL cannot initialize. */ }
        }
        return keyProcessor?.render(...args) ?? null;
      },
    };
    const stopClock = startCompositionClock(canvas, frameRate, maxFrameRate, sending, (missed, live) => {
      keyRenderer.live = live;
      // A parked canvas is slowed on purpose, so its rate says nothing about the video.
      keyRenderer.onPicture = !maxFrameRate && (live || !isParked(canvas)) ? (video, drawn) => countPicture(canvas, video, drawn) : undefined;
      const scale = resizeCanvas();
      const sourcePixelScale = (canvas.width / outputWidth) * canvasViewport.scale;
      keyRenderScale = scale * Math.min(1, canvasViewport.scale);
      keyProcessor?.resize(keyRenderScale);
      context.fillStyle = '#000000';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.save();
      context.scale(canvas.width / outputWidth, canvas.height / outputHeight);
      const drawToOutput = (targetScene: StreamScene, targetScenesById: Map<string, StreamScene>, alpha: number, offsetX = 0) => {
        context.save();
        context.translate(canvasViewport.x, canvasViewport.y);
        context.scale(canvasViewport.scale, canvasViewport.scale);
        drawScene(context, targetScene, baseWidth, baseHeight, videoElements, overlayVideoElements, imageElements, keyRenderer, targetScenesById, sceneCanvases, sourcePixelScale, sourcePixelScale, alpha, offsetX);
        context.restore();
      };
      const fromScene = transition
        ? (outgoingScene?.id === transition.fromSceneId ? outgoingScene : (outgoingProject?.scenes ?? scenes).find((item) => item.id === transition.fromSceneId))
        : null;
      const progress = transition ? Math.min(1, Math.max(0, (performance.now() - transition.startedAt) / transition.durationMs)) : 1;
      if (transition && fromScene && progress < 1) {
        if (transition.type === 'Fade') {
          drawToOutput(fromScene, outgoingScenesById, 1 - progress);
          drawToOutput(scene, scenesById, progress);
        } else if (transition.type === 'FadeToColor') {
          if (progress < 0.5) {
            drawToOutput(fromScene, outgoingScenesById, 1);
            context.save();
            context.globalAlpha = progress * 2;
            context.fillStyle = transition.color ?? '#000000';
            context.fillRect(0, 0, outputWidth, outputHeight);
            context.restore();
          } else {
            context.fillStyle = transition.color ?? '#000000';
            context.fillRect(0, 0, outputWidth, outputHeight);
            drawToOutput(scene, scenesById, (progress - 0.5) * 2);
          }
        } else if (transition.type === 'Swipe') {
          drawToOutput(fromScene, outgoingScenesById, 1);
          context.save();
          context.beginPath();
          context.rect(canvasViewport.x, canvasViewport.y, canvasViewport.width * progress, canvasViewport.height);
          context.clip();
          drawToOutput(scene, scenesById, 1);
          context.restore();
        } else {
          drawToOutput(fromScene, outgoingScenesById, 1, -baseWidth * progress);
          drawToOutput(scene, scenesById, 1, baseWidth * (1 - progress));
        }
      } else drawToOutput(scene, scenesById, 1);
      context.restore();
      // A transition always owns the whole picture, including its first and last blended frames.
      const capture = mirrorId && progress >= 1 ? overlayVideoElements?.get(mirrorId) ?? videoElements.get(mirrorId) : undefined;
      if (missed !== null) publishCanvasFrame(canvas, capture, frameRate, missed);
      if (transition && progress >= 1 && !finishedTransition) {
        finishedTransition = true;
        onTransitionEndRef.current?.();
      }
    });
    return () => {
      stopClock();
      keyProcessor?.dispose();
      for (const sceneCanvas of sceneCanvases.values()) {
        sceneCanvas.width = 0;
        sceneCanvas.height = 0;
      }
      sceneCanvases.clear();
    };
  }, [baseWidth, baseHeight, outputWidth, outputHeight, frameRate, scenes, scene, videoElements, overlayVideoElements, imageElements, maxFrameRate, sending, renderEnabled, outgoingProject, outgoingScene, transition]);
  return <canvas ref={setCanvas} className="composition-canvas" />;
});
