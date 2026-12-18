import {
  readVisualPayload,
  LAYER_PREVIEW_SLIDE,
  LAYER_VIDEO_NODE_ID,
  mediaAssetToLayerElement,
  overlayToLayerElements,
  type BindingOverride,
  type RenderNode,
  type RenderScene,
  type RenderSceneBackground,
  type RenderSceneSlide,
} from '@lumacast/composition';
import type { GroupElementPayload, MediaAsset, Overlay, Slide, SlideBackground, SlideElement, TimerReading } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import { sortElements } from '../utils/slides';

interface SceneElementInput {
  element: SlideElement;
  nodeId?: string;
  bindingOverride?: BindingOverride;
}

type MediaProxyLookup =
  | ReadonlyMap<string, string | null | undefined>
  | ((mediaKey: string) => string | null | undefined);

interface BuildRenderSceneOptions {
  proxyMediaBySource?: MediaProxyLookup | null;
}

function resolveProxyMediaKey(proxyMediaBySource: MediaProxyLookup | null | undefined, mediaKey: string | null): string | null {
  if (!proxyMediaBySource || !mediaKey) return null;
  const next = typeof proxyMediaBySource === 'function'
    ? proxyMediaBySource(mediaKey)
    : proxyMediaBySource.get(mediaKey);
  return next ?? null;
}

function toRenderNode(
  { element, nodeId, bindingOverride }: SceneElementInput,
  proxyMediaBySource: MediaProxyLookup | null | undefined,
): RenderNode {
  const mediaKey = (element.type === 'image' || element.type === 'video')
    ? ((element.payload as { src?: string }).src ?? null)
    : null;
  // Group children are resolved recursively here (not left as raw elements)
  // so @lumacast/canvas can render them through the same content dispatcher
  // without needing its own proxy-media lookup: nested images/videos get the
  // same proxyMediaKey resolution a top-level node gets.
  const children = element.type === 'group'
    ? (element.payload as GroupElementPayload).children?.map((child) => toRenderNode({ element: child }, proxyMediaBySource))
    : undefined;
  return {
    id: nodeId ?? element.id,
    element,
    visual: readVisualPayload(element.type, element.payload),
    isVideo: element.type === 'video',
    proxyMediaKey: resolveProxyMediaKey(proxyMediaBySource, mediaKey),
    bindingOverride,
    children,
  };
}

type RenderSceneFrameInput =
  | (Pick<Slide, 'width' | 'height'> & { id?: Slide['id']; background?: SlideBackground | null })
  | Slide
  | null;

function resolveRenderSceneBackground(
  background: SlideBackground | null | undefined,
  proxyMediaBySource: MediaProxyLookup | null | undefined,
): RenderSceneBackground | null {
  if (!background) return null;
  if (background.type !== 'image' && background.type !== 'video') {
    return background;
  }
  return {
    ...background,
    proxyMediaKey: resolveProxyMediaKey(proxyMediaBySource, background.src),
  };
}

function resolveSceneSlide(
  frame: RenderSceneFrameInput,
  proxyMediaBySource: MediaProxyLookup | null | undefined,
): RenderSceneSlide {
  if (!frame) return LAYER_PREVIEW_SLIDE;
  if ('id' in frame && 'notes' in frame) {
    return {
      ...frame,
      background: resolveRenderSceneBackground(frame.background ?? null, proxyMediaBySource),
    };
  }
  return {
    ...LAYER_PREVIEW_SLIDE,
    id: 'id' in frame && frame.id ? frame.id : LAYER_PREVIEW_SLIDE.id,
    width: frame.width,
    height: frame.height,
    background: 'background' in frame ? resolveRenderSceneBackground(frame.background ?? null, proxyMediaBySource) : null,
  };
}

function sceneSize(slide: Slide): { width: number; height: number } {
  return {
    width: Math.max(1, slide.width || 1920),
    height: Math.max(1, slide.height || 1080),
  };
}

function toPresentationLayerElement(element: SlideElement): SlideElement {
  if (element.layer === 'content') return element;
  return {
    ...element,
    layer: 'content',
  };
}

function firstInputByElement(inputs: SceneElementInput[]): Map<SlideElement, SceneElementInput> {
  const byElement = new Map<SlideElement, SceneElementInput>();
  for (const entry of inputs) {
    if (!byElement.has(entry.element)) {
      byElement.set(entry.element, entry);
    }
  }
  return byElement;
}

export function buildRenderScene(
  frame: RenderSceneFrameInput,
  elements: SlideElement[] | SceneElementInput[],
  options: BuildRenderSceneOptions = {},
): RenderScene {
  const nextSlide = resolveSceneSlide(frame, options.proxyMediaBySource ?? null);
  const size = sceneSize(nextSlide);
  const normalizedInputs = elements.map((entry) => ('element' in entry ? entry : { element: entry }));
  const inputsByElement = firstInputByElement(normalizedInputs);
  const sorted = sortElements(normalizedInputs.map((entry) => entry.element))
    .map((element) => inputsByElement.get(element) ?? { element })
    .map((entry) => toRenderNode(entry, options.proxyMediaBySource ?? null));
  return { slide: nextSlide, width: size.width, height: size.height, nodes: sorted };
}

interface LayeredSceneInput {
  slide: Slide | null;
  contentElements: SlideElement[];
  videoAsset: MediaAsset | null;
  videoPlayback?: {
    autoplay?: boolean;
    loop?: boolean;
    muted?: boolean;
    playbackRate?: number;
  };
  mediaAsset: MediaAsset | null;
  overlays: Array<{
    overlay: Overlay;
    opacityMultiplier: number;
    stackOrder: number;
    startedAt: number;
  }>;
  includeContent: boolean;
  /**
   * Live timer readings (from the renderer's timers context — this module is
   * a plain function, not a hook, so the caller supplies them). Threaded onto
   * every overlay element's `bindingOverride` so overlay text linked to a
   * timer resolves the same live value the rest of the app sees.
   */
  timerReadings: Readonly<Record<Id, TimerReading>>;
}

const OVERLAY_LAYER_Z_INDEX_OFFSET = 10000;
const OVERLAY_STACK_Z_INDEX_OFFSET = 1000;

export function buildOverlayRenderNodeId(overlayId: string, stackOrder: number, elementId: string): string {
  return `${overlayId}::${stackOrder}::${elementId}`;
}

export function buildLayeredRenderScene({
  slide,
  contentElements,
  videoAsset,
  videoPlayback,
  mediaAsset,
  overlays,
  includeContent,
  timerReadings,
}: LayeredSceneInput, options: BuildRenderSceneOptions = {}): RenderScene {
  const merged: SceneElementInput[] = [];
  if (videoAsset) merged.push({ element: mediaAssetToLayerElement(videoAsset, {
    id: LAYER_VIDEO_NODE_ID,
    zIndex: -1,
    videoPlayback,
  }) });
  if (mediaAsset) merged.push({ element: mediaAssetToLayerElement(mediaAsset) });
  if (includeContent) merged.push(...contentElements.map((element) => ({ element: toPresentationLayerElement(element) })));

  for (const overlayLayer of overlays) {
    if (overlayLayer.opacityMultiplier <= 0) continue;
    merged.push(...overlayToLayerElements(overlayLayer.overlay).map((element) => ({
      nodeId: buildOverlayRenderNodeId(overlayLayer.overlay.id, overlayLayer.stackOrder, element.id),
      element: {
        ...element,
        opacity: element.opacity * overlayLayer.opacityMultiplier,
        zIndex: element.zIndex + OVERLAY_LAYER_Z_INDEX_OFFSET + (overlayLayer.stackOrder * OVERLAY_STACK_Z_INDEX_OFFSET),
      },
      bindingOverride: { timerReadings },
    })));
  }
  return buildRenderScene(slide, merged, options);
}

export function buildThumbnailScene(
  slide: Slide,
  slideElements: SlideElement[],
  options: BuildRenderSceneOptions = {},
): RenderScene {
  return buildRenderScene(slide, slideElements, options);
}
