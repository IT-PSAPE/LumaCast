import { useEffect, useMemo, useRef, useState } from 'react';
import type Konva from 'konva';
import type { Context } from 'konva/lib/Context';
import { Group, Image as KonvaImage, Rect } from 'react-konva';
import type { Id } from '@lumacast/kernel';
import { LAYER_MEDIA_NODE_ID, LAYER_VIDEO_NODE_ID, OVERLAY_ELEMENT_SLIDE_ID, readMediaCrop, readMediaCropFrame, readMediaFit } from '@lumacast/composition';
import type { ImageElementPayload, VideoElementPayload } from '@lumacast/composition';
import type { RenderNode, ResolvedMediaState, SceneSurface, SlideBackgroundFit } from '@lumacast/composition';
import { MISSING_MEDIA_SURFACES, MissingMediaPlaceholder } from './missing-media-placeholder';
import { resolveMediaFit } from './resolve-media-cover';
import { useKImage } from './use-k-image';
import { isLayerVideoHeld, subscribeToVideoPool, useKVideo } from './use-k-video';
import { buildVideoNodeClaimKey } from './video-claim-keys';
import { useSceneVideoResource, useSceneVideoSilenced } from './scene-video-resources';
import { authoredVideoOptions } from './scene-video-options';

/** Empty/no-fill sentinel: fully transparent, but a real color so the element
 *  stays hit-testable in its own bounds (Konva hit-tests a Rect's painted
 *  shape, not its alpha) even when no visible fill is authored. */
const NO_FILL_COLOR = '#2b303900';

interface SceneNodeMediaProps {
  node: RenderNode;
  surface?: SceneSurface;
  /** Called with this node's own id (see SceneNodeContentOptions.onMediaLoad). */
  onLoad?: (nodeId: Id) => void;
  onUnavailable?: (nodeId: Id) => void;
  videoAutoplay?: boolean;
}

type LoadedMedia =
  | {
    key: string;
    kind: 'image';
    resource: HTMLImageElement;
  }
  | {
    key: string;
    kind: 'video';
    resource: HTMLVideoElement;
  };

function getMediaRequestKey(node: RenderNode): string | null {
  if (node.element.type === 'image') {
    const payload = node.element.payload as { src: string };
    return payload.src ? `image:${payload.src}` : null;
  }

  if (node.element.type === 'video') {
    const payload = node.element.payload as VideoElementPayload;
    return payload.src ? `video:${payload.src}` : null;
  }

  return null;
}

function resolveDraw(
  media: LoadedMedia,
  fit: SlideBackgroundFit,
  width: number,
  height: number,
  crop: ReturnType<typeof readMediaCrop>,
  cropFrame: ReturnType<typeof readMediaCropFrame>,
) {
  const sourceWidth = media.kind === 'image' ? media.resource.naturalWidth : media.resource.videoWidth;
  const sourceHeight = media.kind === 'image' ? media.resource.naturalHeight : media.resource.videoHeight;
  return resolveMediaFit(sourceWidth, sourceHeight, width, height, fit, crop, cropFrame);
}

// Konva's Image has no `cornerRadius`, so a rounded corner clips the media
// (and, via the same Group, the fill painted behind it) through an explicit
// path instead. Paint-only (path construction calls only), memoized on the
// geometry that determines it, per the canvas package's paint-only-sceneFunc
// convention.
function roundedRectClipFunc(radius: number, width: number, height: number): (ctx: Context) => void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  return (ctx) => {
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(width - r, 0);
    ctx.arcTo(width, 0, width, r, r);
    ctx.lineTo(width, height - r);
    ctx.arcTo(width, height, width - r, height, r);
    ctx.lineTo(r, height);
    ctx.arcTo(0, height, 0, height - r, r);
    ctx.lineTo(0, r);
    ctx.arcTo(0, 0, r, 0, r);
    ctx.closePath();
  };
}

function resolveLoadedMedia(
  node: RenderNode,
  requestKey: string | null,
  primaryState: ResolvedMediaState,
  proxyState: ResolvedMediaState,
): LoadedMedia | null {
  if (!requestKey) return null;
  if (primaryState.status === 'loaded') {
    if (node.element.type === 'image' && primaryState.resource instanceof HTMLImageElement) {
      return { key: requestKey, kind: 'image', resource: primaryState.resource };
    }
    if (node.element.type === 'video' && primaryState.resource instanceof HTMLVideoElement) {
      return { key: requestKey, kind: 'video', resource: primaryState.resource };
    }
  }
  if (proxyState.status === 'loaded' && proxyState.resource instanceof HTMLImageElement) {
    return { key: requestKey, kind: 'image', resource: proxyState.resource };
  }
  return null;
}

export function SceneNodeMedia({ node, surface = 'show', onLoad, onUnavailable, videoAutoplay = true }: SceneNodeMediaProps) {
  const imageRef = useRef<Konva.Image | null>(null);
  const isThumbnailSurface = surface === 'list';
  const isVideoNode = node.element.type === 'video';
  const imagePayload = node.element.type === 'image' ? node.element.payload as ImageElementPayload : null;
  const imageSrc = imagePayload?.src ?? null;
  const videoPayload = isVideoNode ? node.element.payload as VideoElementPayload : null;
  const videoSrc = videoPayload?.src ?? null;
  const fit = readMediaFit(isVideoNode ? 'video' : 'image', (isVideoNode ? videoPayload : imagePayload) ?? { src: '' });
  const crop = readMediaCrop(isVideoNode ? videoPayload : imagePayload);
  const cropFrame = readMediaCropFrame(isVideoNode ? videoPayload : imagePayload);
  const proxyImageSrc = node.proxyMediaKey && node.proxyMediaKey !== imageSrc && node.proxyMediaKey !== videoSrc
    ? node.proxyMediaKey
    : null;
  const videoOptions = authoredVideoOptions(videoPayload);
  const silenced = useSceneVideoSilenced();
  // These outlast a slide, so a new picture here replaces the old one. A slide's node must never show another slide's.
  const outlastsSlide = node.element.id === LAYER_MEDIA_NODE_ID || node.element.slideId === OVERLAY_ELEMENT_SLIDE_ID;
  const imageState = useKImage(isThumbnailSurface ? null : imageSrc, { keepsPrevious: outlastsSlide });
  const proxyImageState = useKImage(proxyImageSrc);
  const isLayerVideoNode = node.element.id === LAYER_VIDEO_NODE_ID;
  const isLiveSurface = surface !== 'list' && surface !== 'deck-editor';
  // The GPU output window follows the source player's snapshots. Autoplay here
  // would race a paused/seeked snapshot each time the scene is mounted.
  const isNdiLayerVideo = isLayerVideoNode && (surface === 'ndi-show' || surface === 'ndi-stage');
  // A still capture must also avoid an already-playing layer player.
  const layerOwned = isLayerVideoNode && videoAutoplay;
  const ownedVideo = useSceneVideoResource(surface, node.id, videoAutoplay && !isLayerVideoNode ? videoSrc : null);
  const localVideo = useKVideo(isThumbnailSurface || ownedVideo ? null : videoSrc, {
    autoplay: videoAutoplay && videoOptions.autoplay && isLiveSurface && !isNdiLayerVideo,
    loop: videoOptions.loop,
    muted: videoOptions.muted || silenced || surface !== 'show',
    playbackRate: videoOptions.playbackRate,
    // A still opens its own decoder: the one kept warm is for the slide that goes on next.
  }, layerOwned, isLayerVideoNode || !videoAutoplay ? null : buildVideoNodeClaimKey(surface, node.element.id));
  const videoState = ownedVideo ?? localVideo;
  const requestKey = getMediaRequestKey(node);
  const primaryState = isThumbnailSurface
    ? ({ status: 'loading' } satisfies ResolvedMediaState)
    : node.element.type === 'image'
      ? imageState
      : videoState;
  const loadedMedia = useMemo<LoadedMedia | null>(() => {
    return resolveLoadedMedia(node, requestKey, primaryState, proxyImageState);
  }, [node, primaryState, proxyImageState, requestKey]);
  const holdsLastVideo = layerOwned && primaryState.status === 'loading';
  const [displayedMedia, setDisplayedMedia] = useState<LoadedMedia | null>(loadedMedia);

  useEffect(() => {
    if (!requestKey) {
      setDisplayedMedia(null);
      return;
    }

    if (!loadedMedia) {
      // The node's src changed and the incoming media has not resolved yet.
      // Holding the outgoing element on screen would paint the previous
      // slide's media here, so drop it and fall through to the placeholder.
      // The video layer outlasts slides, and its last video plays on until this one can.
      const drop = () => setDisplayedMedia((current) => {
        if (!current || current.key === requestKey) return current;
        return holdsLastVideo && current.kind === 'video' && isLayerVideoHeld(current.resource) ? current : null;
      });
      drop();
      return holdsLastVideo ? subscribeToVideoPool(drop) : undefined;
    }

    setDisplayedMedia((current) => {
      // Not its poster either.
      if (holdsLastVideo && loadedMedia.kind === 'image' && current?.kind === 'video' && isLayerVideoHeld(current.resource)) return current;
      if (current?.key === loadedMedia.key && current.resource === loadedMedia.resource) return current;
      return loadedMedia;
    });
  }, [holdsLastVideo, loadedMedia, requestKey]);

  const isPrimaryBroken = primaryState.status === 'broken';

  useEffect(() => {
    if (!requestKey || !isPrimaryBroken || proxyImageState.status === 'loaded') return;
    setDisplayedMedia(null);
  }, [isPrimaryBroken, proxyImageState.status, requestKey]);

  useEffect(() => {
    if (!loadedMedia || !onLoad) return;

    const frameId = requestAnimationFrame(() => {
      onLoad(node.id);
    });

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [loadedMedia, node.id, onLoad]);

  useEffect(() => {
    if (!displayedMedia || displayedMedia.kind !== 'video') return;

    const displayedVideo = displayedMedia.resource;
    let rafId: number | null = null;
    let frameCallbackId: number | null = null;
    let cancelled = false;

    const draw = () => {
      imageRef.current?.getLayer()?.batchDraw();
    };

    if ('requestVideoFrameCallback' in displayedVideo) {
      const handleFrame: VideoFrameRequestCallback = () => {
        if (cancelled) return;
        draw();
        frameCallbackId = displayedVideo.requestVideoFrameCallback(handleFrame);
      };

      frameCallbackId = displayedVideo.requestVideoFrameCallback(handleFrame);
      return () => {
        cancelled = true;
        if (frameCallbackId !== null && 'cancelVideoFrameCallback' in displayedVideo) {
          displayedVideo.cancelVideoFrameCallback(frameCallbackId);
        }
      };
    }

    const tick = () => {
      if (cancelled) return;
      draw();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [displayedMedia]);

  const draw = displayedMedia
    ? resolveDraw(displayedMedia, fit, node.element.width, node.element.height, crop, cropFrame)
    : null;
  // Thumbnails decode only derivatives, so the proxy reports missing files.
  const isMediaUnavailable = isPrimaryBroken || (isThumbnailSurface && proxyImageState.status === 'broken');
  useEffect(() => {
    if (isMediaUnavailable && (proxyImageState.status === 'empty' || proxyImageState.status === 'broken')) onUnavailable?.(node.id);
  }, [isMediaUnavailable, node.id, onUnavailable, proxyImageState.status]);

  const shouldRenderMissingPlaceholder = isMediaUnavailable
    && proxyImageState.status !== 'loaded'
    && MISSING_MEDIA_SURFACES.has(surface);

  const { visual } = node;
  const cornerRadius = Math.max(0, visual.borderRadius);
  const clipFunc = useMemo(
    () => (cornerRadius > 0 ? roundedRectClipFunc(cornerRadius, node.element.width, node.element.height) : undefined),
    [cornerRadius, node.element.width, node.element.height],
  );

  return (
    <>
      {/* Fill + shadow behind the media: visible in any letterboxed margin a
          'contain'/'fill' fit leaves uncovered, and (like scene-node-shape.tsx)
          left unclipped so a blurred/offset shadow can extend past the box. */}
      <Rect
        x={0}
        y={0}
        width={node.element.width}
        height={node.element.height}
        fill={visual.fillEnabled ? visual.fillColor : NO_FILL_COLOR}
        cornerRadius={cornerRadius}
        shadowEnabled={visual.shadowEnabled}
        shadowColor={visual.shadowColor}
        shadowBlur={visual.shadowBlur}
        shadowOffsetX={visual.shadowOffsetX}
        shadowOffsetY={visual.shadowOffsetY}
      />
      {displayedMedia && draw ? (
        <Group clipFunc={clipFunc}>
          <KonvaImage
            ref={imageRef}
            name="element-media"
            image={displayedMedia.resource}
            x={draw.x}
            y={draw.y}
            width={draw.width}
            height={draw.height}
            crop={draw.crop}
          />
        </Group>
      ) : shouldRenderMissingPlaceholder ? (
        <MissingMediaPlaceholder width={node.element.width} height={node.element.height} />
      ) : null}
      {visual.strokeEnabled ? (
        <Rect
          x={0}
          y={0}
          width={node.element.width}
          height={node.element.height}
          stroke={visual.strokeColor}
          strokeWidth={visual.strokeWidth}
          cornerRadius={cornerRadius}
          listening={false}
        />
      ) : null}
    </>
  );
}
