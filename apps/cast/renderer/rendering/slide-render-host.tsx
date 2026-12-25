import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Group, Layer, Stage } from 'react-konva';
import Konva from 'konva';
import type { RenderNode, RenderScene, SceneSurface } from '@lumacast/composition';
import { traverseSceneNodes } from '@lumacast/composition';
import { BindingProvider, renderSceneNodeContent, SceneSlideBackground, useFontAvailabilityEpoch } from '@lumacast/canvas';
import { useThumbnailScene } from '@renderer/contexts/canvas/canvas-context';
import { isEncodedSlideImage, isSlideRasterSize, MAX_SLIDE_RASTER_DIMENSION, MAX_SLIDE_RASTER_PIXELS } from './slide-render-limits';
import { withVideoPictures } from './video-pictures';
import {
  registerSlideRenderHost,
  SlideRenderError,
  type SlideRenderHostController,
  type SlideRenderJob,
} from './slide-render';

// Off-screen slide rasterization host (AI-agent/MCP slide review). Mounted
// once in the provider tree (App.tsx), it registers into render-slide.ts's
// module-level registry and renders one queued request at a time: build the
// same persisted/live-theme scene ScenePreview's callers resolve
// (useThumbnailScene, see below), mount a read-only Konva stage for it,
// wait for media + fonts + paint, capture, resolve, unmount, advance.
//
// This builds its own minimal Konva tree from @lumacast/canvas primitives
// (SceneSlideBackground, renderSceneNodeContent) rather than importing the
// canvas feature's <SceneStage>. This review surface needs a raw Konva.Stage ref, which
// <SceneStage> does not expose, and reusing it would be a feature-to-feature
// import this feature does not need.

// The Konva rendering surface used for every off-screen render: it decodes
// full-resolution media (unlike 'list', which only ever shows thumbnail
// proxies — see SceneNodeMedia/SceneSlideBackgroundMedia's isThumbnailSurface
// checks), disables video autoplay for still capture,
// and paints the same "MISSING MEDIA" placeholder an operator sees for a
// broken asset (MISSING_MEDIA_SURFACES) rather than silently leaving a blank
// slide for a remote reviewer.
const RENDER_SURFACE: SceneSurface = 'monitor';

// getThumbnailScene's *second* argument is a source-policy switch, not the
// Konva surface above: 'show' resolves the slide's persisted/live
// (theme-inherited) content regardless of whatever draft is open in the
// editor — see thumbnailSourcePolicy in canvas-context.tsx. That is the "same
// composition ScenePreview uses" this feature is required to match.
const SCENE_SOURCE_POLICY_SURFACE: SceneSurface = 'show';

const HIDDEN_CONTAINER_STYLE: React.CSSProperties = {
  position: 'fixed',
  left: -100000,
  top: 0,
  pointerEvents: 'none',
  opacity: 0,
};

interface MediaWaitState {
  jobId: number;
  pending: Set<string>;
}

interface ActiveJob {
  jobId: number;
  job: SlideRenderJob;
  scene: RenderScene;
  output: OutputConfig;
}

function resolvePortalContainer(): Element {
  return document.getElementById('overlay-root') ?? document.body;
}

// Recurses into a group's children (arbitrarily nested) so every image/video
// inside one registers its own wait slot, keyed by its own node id — matching
// the load or failure callback from its leaf renderer.
function collectElementMediaSlots(node: RenderNode, slots: Set<string>): void {
  if (node.element.type === 'image' || node.element.type === 'video') {
    const src = (node.element.payload as { src?: string }).src;
    if (src) slots.add(node.id);
    return;
  }
  if (node.element.type === 'group') {
    for (const { node: child } of traverseSceneNodes(node.children ?? [])) collectElementMediaSlots(child, slots);
  }
}

function collectMediaSlots(scene: RenderScene): Set<string> {
  const slots = new Set<string>();
  const background = scene.slide.background;
  if (background && (background.type === 'image' || background.type === 'video') && background.src) {
    slots.add('background');
  }
  for (const { node } of traverseSceneNodes(scene.nodes)) {
    collectElementMediaSlots(node, slots);
  }
  return slots;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function waitUntil(predicate: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    function tick() {
      if (predicate()) {
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    }
    tick();
  });
}

/** Puts a still's own videos where they should stand. A video that cannot be moved is drawn where it is. */
async function placeVideos(stage: Konva.Stage, timeOf: NonNullable<SlideRenderJob['videoTime']>): Promise<void> {
  const videos = new Set(stage.find<Konva.Image>('Image').map((node) => node.image()).filter((image) => image instanceof HTMLVideoElement));
  await Promise.all([...videos].map(async (video) => {
    const wanted = timeOf(video.getAttribute('src') ?? '', video.duration);
    if (wanted === null || !Number.isFinite(wanted)) return;
    // The very end has no frame to show.
    const time = Number.isFinite(video.duration) ? Math.min(wanted, Math.max(0, video.duration - 0.05)) : wanted;
    if (Math.abs(video.currentTime - time) < 0.01) return;
    await new Promise<void>((resolve) => {
      video.addEventListener('seeked', () => resolve(), { once: true });
      video.addEventListener('error', () => resolve(), { once: true });
      video.currentTime = time;
    });
  }));
  if (videos.size > 0) stage.draw();
}

async function waitForFontsReady(): Promise<void> {
  const fonts = typeof document === 'undefined' ? null : document.fonts;
  if (!fonts?.ready) return;
  try {
    await fonts.ready;
  } catch {
    // A rejected `.ready` promise still means no font load is pending.
  }
}

interface OutputConfig {
  width: number;
  height: number;
  pixelRatio: number;
  stageWidth: number;
  stageHeight: number;
  sceneScale: number;
}

function resolveOutputConfig(scene: RenderScene, job: SlideRenderJob): OutputConfig {
  if (!Number.isFinite(job.width) || job.width <= 0
      || (job.height !== undefined && (!Number.isFinite(job.height) || job.height <= 0))) {
    throw new SlideRenderError('capture-failed', 'Slide output dimensions must be positive and finite.');
  }
  const width = Math.max(1, Math.round(job.width));
  if (!Number.isFinite(scene.width) || !Number.isFinite(scene.height) || scene.width <= 0 || scene.height <= 0) {
    throw new SlideRenderError('capture-failed', 'Slide dimensions must be positive and finite.');
  }
  const naturalHeight = scene.height * (width / scene.width);
  const height = Math.max(1, Math.round(job.height ?? naturalHeight));
  if (!isSlideRasterSize(width, height) || !isSlideRasterSize(width, Math.max(1, Math.ceil(naturalHeight)))) {
    throw new SlideRenderError('capture-failed', `Slide capture exceeds ${MAX_SLIDE_RASTER_DIMENSION} pixels per axis or ${MAX_SLIDE_RASTER_PIXELS} pixels.`);
  }

  // The stage is no larger than the picture taken of it: a sheet of small tiles
  // must not paint full-size slides while Program plays. Konva allocates its
  // layer at the device ratio when the stage mounts, so a stage that would
  // exceed the raster budget is made smaller still.
  const deviceRatio = Konva.pixelRatio || window.devicePixelRatio || 1;
  if (!Number.isFinite(deviceRatio) || deviceRatio <= 0) {
    throw new SlideRenderError('capture-failed', 'Invalid canvas pixel ratio.');
  }
  const stageRatio = Math.max(1, deviceRatio);
  let sceneScale = Math.min(1, width / scene.width);
  if (!isSlideRasterSize(Math.ceil(scene.width * sceneScale * stageRatio), Math.ceil(scene.height * sceneScale * stageRatio))) {
    const fit = Math.min(
      sceneScale,
      MAX_SLIDE_RASTER_DIMENSION / scene.width / stageRatio,
      MAX_SLIDE_RASTER_DIMENSION / scene.height / stageRatio,
      Math.sqrt(MAX_SLIDE_RASTER_PIXELS / scene.width / scene.height) / stageRatio,
    );
    const fittedWidth = Math.floor(scene.width * stageRatio * fit);
    const fittedHeight = Math.floor(scene.height * stageRatio * fit);
    sceneScale = Math.min(fittedWidth / scene.width / stageRatio, fittedHeight / scene.height / stageRatio) * (1 - 1e-9);
  }
  const stageWidth = scene.width * sceneScale;
  const stageHeight = scene.height * sceneScale;
  const pixelRatio = width / stageWidth;
  if (!(stageWidth * deviceRatio >= 1 && stageHeight * deviceRatio >= 1) || !Number.isFinite(pixelRatio)) {
    throw new SlideRenderError('capture-failed', 'Slide dimensions cannot be rendered within the canvas limit.');
  }
  return { width, height, pixelRatio, stageWidth, stageHeight, sceneScale };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });
}

type CaptureStage = Pick<Konva.Stage, 'toCanvas' | 'getLayers'>;

async function captureStage(
  stage: CaptureStage,
  config: OutputConfig & { mimeType: string; quality: number | undefined },
): Promise<string> {
  function validate(dataUrl: string): string {
    if (!isEncodedSlideImage(dataUrl)) throw new Error('Canvas image encoding failed.');
    return dataUrl;
  }
  try {
    const rendered = stage.toCanvas({ pixelRatio: config.pixelRatio });
    if (rendered.width === config.width && rendered.height === config.height) {
      return validate(rendered.toDataURL(config.mimeType, config.quality));
    }
    const output = document.createElement('canvas');
    output.width = config.width;
    output.height = config.height;
    const ctx = output.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(rendered, 0, 0, config.width, config.height);
    return validate(output.toDataURL(config.mimeType, config.quality));
  } catch {
    // A canvas that cannot be exported directly can still yield pixels
    // through a plain bitmap copy.
    try {
      const canvasEl = stage.getLayers()[0]?.getNativeCanvasElement();
      if (!canvasEl) throw new Error('No native canvas to capture.');
      const bitmap = await createImageBitmap(canvasEl);
      let offscreen: OffscreenCanvas;
      try {
        offscreen = new OffscreenCanvas(config.width, config.height);
        const ctx = offscreen.getContext('2d');
        if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable.');
        ctx.drawImage(bitmap, 0, 0, config.width, config.height);
      } finally {
        bitmap.close();
      }
      const blob = await offscreen.convertToBlob({ type: config.mimeType, quality: config.quality });
      if (!blob.size) throw new Error('Canvas image encoding failed.');
      return validate(await blobToDataUrl(blob));
    } catch {
      throw new SlideRenderError('capture-failed', 'Failed to capture the rendered slide.');
    }
  }
}

function toSlideRenderError(error: unknown): SlideRenderError {
  if (error instanceof SlideRenderError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new SlideRenderError('capture-failed', `Failed to render slide: ${message}`);
}

let nextJobId = 0;

export function SlideRenderHost() {
  const getThumbnailScene = useThumbnailScene();
  const getThumbnailSceneRef = useRef(getThumbnailScene);
  getThumbnailSceneRef.current = getThumbnailScene;

  // Subscribes the shared font-availability tracker so it is actively
  // observing document.fonts/loadingdone while this host is mounted; the
  // pipeline below awaits document.fonts.ready directly below, the same
  // primitive that tracker is itself sourced from.
  useFontAvailabilityEpoch();

  const [active, setActive] = useState<ActiveJob | null>(null);
  const queueRef = useRef<SlideRenderJob[]>([]);
  const activeJobRef = useRef<SlideRenderJob | null>(null);
  const processingRef = useRef(false);
  const stageRef = useRef<Konva.Stage | null>(null);
  const mediaStateRef = useRef<MediaWaitState | null>(null);

  if (active && mediaStateRef.current?.jobId !== active.jobId) {
    mediaStateRef.current = { jobId: active.jobId, pending: collectMediaSlots(active.scene) };
  } else if (!active) {
    mediaStateRef.current = null;
  }

  const markSlotSettled = useCallback((jobId: number, key: string) => {
    const state = mediaStateRef.current;
    if (!state || state.jobId !== jobId) return;
    state.pending.delete(key);
  }, []);

  const advance = useCallback(() => {
    for (;;) {
      const next = queueRef.current.shift();
      if (!next) {
        activeJobRef.current = null;
        processingRef.current = false;
        setActive(null);
        return;
      }
      let scene: RenderScene | null;
      try {
        scene = next.scene ?? getThumbnailSceneRef.current(next.slideId, SCENE_SOURCE_POLICY_SURFACE);
        if (scene && next.videoPicture) scene = withVideoPictures(scene, next.videoPicture);
      } catch (error) {
        next.reject(toSlideRenderError(error));
        continue;
      }
      if (!scene) {
        next.reject(new SlideRenderError('not-found', `No slide found for id "${next.slideId}".`));
        continue;
      }
      let output: OutputConfig;
      try {
        output = resolveOutputConfig(scene, next);
      } catch (error) {
        next.reject(toSlideRenderError(error));
        continue;
      }
      nextJobId += 1;
      activeJobRef.current = next;
      setActive({ jobId: nextJobId, job: next, scene, output });
      return;
    }
  }, []);

  useEffect(() => {
    const queue = queueRef.current;
    const controller: SlideRenderHostController = {
      enqueue(job) {
        queueRef.current.push(job);
        if (!processingRef.current) {
          processingRef.current = true;
          advance();
        }
      },
    };
    const unregister = registerSlideRenderHost(controller);
    return () => {
      unregister();
      const error = new SlideRenderError('not-mounted', 'SlideRenderHost unmounted before rendering completed.');
      activeJobRef.current?.reject(error);
      activeJobRef.current = null;
      for (const job of queue.splice(0)) job.reject(error);
      processingRef.current = false;
    };
  }, [advance]);

  useEffect(() => {
    if (!active) return;
    const { job, output, jobId } = active;
    const stage = stageRef.current;
    let settled = false;

    if (!stage) {
      job.reject(new SlideRenderError('capture-failed', 'Konva stage failed to mount for rendering.'));
      advance();
      return;
    }

    function isReady(): boolean {
      if (settled) return true;
      const state = mediaStateRef.current;
      if (!state || state.jobId !== jobId) return true;
      return state.pending.size === 0;
    }

    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      job.reject(new SlideRenderError('timeout', `Rendering slide "${job.slideId}" timed out after ${job.timeoutMs}ms.`));
      advance();
    }, job.timeoutMs);

    async function run() {
      try {
        await waitUntil(isReady);
        if (settled) return;

        await waitForFontsReady();
        if (settled) return;

        await nextAnimationFrame();
        if (settled) return;
        await nextAnimationFrame();
        if (settled) return;

        if (job.videoTime) await placeVideos(stage!, job.videoTime);
        if (settled) return;

        const dataUrl = await captureStage(stage!, {
          ...output,
          mimeType: job.format === 'jpeg' ? 'image/jpeg' : 'image/png',
          quality: job.quality,
        });
        if (settled) return;

        settled = true;
        clearTimeout(timeoutId);
        job.resolve({ slideId: job.slideId, dataUrl, width: output.width, height: output.height, format: job.format });
        advance();
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        job.reject(toSlideRenderError(error));
        advance();
      }
    }

    void run();

    return () => {
      settled = true;
      clearTimeout(timeoutId);
    };
  }, [active, advance]);

  if (!active) return null;

  const { scene, jobId, output, job: { binding, surface = RENDER_SURFACE } } = active;
  const settleMedia = (nodeId: string) => markSlotSettled(jobId, nodeId);
  const settleBackground = () => settleMedia('background');

  const content = (
    <Group scaleX={output.sceneScale} scaleY={output.sceneScale}>
      <SceneSlideBackground
        background={scene.slide.background}
        width={scene.width}
        height={scene.height}
        surface={surface}
        ownerId={scene.slide.id}
        onMediaLoad={settleBackground}
        onMediaUnavailable={settleBackground}
        videoAutoplay={false}
      />
      {traverseSceneNodes(scene.nodes).map(({ node, frame }) => (
        <Group
          key={node.id}
          x={frame.x}
          y={frame.y}
          width={frame.width}
          height={frame.height}
          rotation={frame.rotation}
          opacity={frame.opacity}
          scaleX={frame.scaleX}
          scaleY={frame.scaleY}
          offsetX={frame.offsetX}
          offsetY={frame.offsetY}
        >
          {renderSceneNodeContent(node, surface, {
            onMediaLoad: settleMedia,
            onMediaUnavailable: settleMedia,
            videoAutoplay: false,
          })}
        </Group>
      ))}
    </Group>
  );

  return createPortal(
    <div key={jobId} style={HIDDEN_CONTAINER_STYLE} aria-hidden>
      <Stage ref={stageRef} width={output.stageWidth} height={output.stageHeight} listening={false}>
        <Layer listening={false}>
          {binding ? <BindingProvider value={binding}>{content}</BindingProvider> : content}
        </Layer>
      </Stage>
    </div>,
    resolvePortalContainer(),
  );
}
