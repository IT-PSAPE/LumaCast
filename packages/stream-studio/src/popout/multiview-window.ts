import { DEFAULT_STREAM_APP_NAME, PROJECTOR_WINDOW_NAMES } from '@lumacast/stream-model';
import { subscribeToCanvasFrames } from '../canvas/canvas-frames';
import { readMultiviewColors, type MultiviewColors } from '../shared/chrome-colors';
import { createPopoutFrameScheduler } from './frame-scheduler';
import { computeMultiviewLayout, hitTestMultiview, type MultiviewTile } from './multiview-layout';

export interface MultiviewScene {
  id: string;
  name: string;
  isPreview: boolean;
  isProgram: boolean;
}

export interface MultiviewWindowSource {
  getCanvas(kind: 'preview' | 'program' | 'scene', sceneId?: string): HTMLCanvasElement | null;
  scenes(): MultiviewScene[];
}

export interface MultiviewWindowHandlers {
  onSelectScene(sceneId: string): void;
  onTransitionToScene(sceneId: string): void;
  onClosed(): void;
}

export interface MultiviewWindowOptions {
  width?: number;
  height?: number;
  frameRate?: number;
  /** Scene-tile grid tier (see multiview-layout.ts); defaults to the smallest (8). */
  maxScenes?: 8 | 18 | 24;
  /** Prefixes the window title. Default `LumaStream`. */
  appName?: string;
}

export interface MultiviewWindowControl {
  close(): void;
  isOpen(): boolean;
}

/** Smallest multiview grid tier that fits every scene, so a small project renders larger thumbnails instead of always reserving a 24-tile grid. */
export function multiviewTileCapacityFor(sceneCount: number): 8 | 18 | 24 {
  if (sceneCount <= 8) return 8;
  if (sceneCount <= 18) return 18;
  return 24;
}

const WATCH_INTERVAL_MS = 500;

export function openMultiviewWindow(
  source: MultiviewWindowSource,
  handlers: MultiviewWindowHandlers,
  options?: MultiviewWindowOptions,
): MultiviewWindowControl {
  const width = options?.width ?? 1280;
  const height = options?.height ?? 720;
  const maxScenes = options?.maxScenes ?? 8;

  const openedPopup = window.open('about:blank', PROJECTOR_WINDOW_NAMES.multiview, 'popup,width=1280,height=720');
  if (!openedPopup) throw new Error('The multiview window could not be opened.');
  // Re-bound to a non-nullable const: `function`-declared helpers below are
  // hoisted, so TypeScript cannot carry the null-check narrowing above into
  // their bodies even though `popup` itself never changes.
  const popup: Window = openedPopup;

  let closed = false;
  let watcherId: number | null = null;
  let popupDocument: Document;
  let canvas: HTMLCanvasElement;
  let context: CanvasRenderingContext2D;
  let latestTiles: MultiviewTile[] = [];
  let latestSceneSignature = '';
  let colors = readMultiviewColors();
  const subscriptions = new Map<HTMLCanvasElement, () => void>();

  function stopFeed(): void {
    scheduler.stop();
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
    if (watcherId !== null) window.clearInterval(watcherId);
    watcherId = null;
    popupDocument?.removeEventListener('keydown', handleKeyDown);
  }

  function finishClose(notify: boolean): void {
    if (closed) return;
    closed = true;
    stopFeed();
    if (!popup.closed) {
      try { popup.close(); } catch { /* The popup may have closed between the check and close. */ }
    }
    if (notify) handlers.onClosed();
  }

  function mapClientPointToCanvas(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || !canvas.width || !canvas.height) return null;
    const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const displayWidth = canvas.width * scale;
    const displayHeight = canvas.height * scale;
    const offsetX = (rect.width - displayWidth) / 2;
    const offsetY = (rect.height - displayHeight) / 2;
    const px = clientX - rect.left - offsetX;
    const py = clientY - rect.top - offsetY;
    if (px < 0 || py < 0 || px > displayWidth || py > displayHeight) return null;
    return { x: px / scale, y: py / scale };
  }

  function handlePointer(event: MouseEvent, transition: boolean): void {
    const point = mapClientPointToCanvas(event.clientX, event.clientY);
    if (!point) return;
    const tile = hitTestMultiview(latestTiles, point.x, point.y);
    if (!tile || tile.kind !== 'scene' || !tile.sceneId) return;
    if (transition) handlers.onTransitionToScene(tile.sceneId);
    else handlers.onSelectScene(tile.sceneId);
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') finishClose(true);
  }

  function mountCanvas(): void {
    popupDocument?.removeEventListener('keydown', handleKeyDown);
    popupDocument = popup.document;
    popupDocument.title = `${options?.appName ?? DEFAULT_STREAM_APP_NAME} Multiview`;
    popupDocument.documentElement.setAttribute('style', 'width:100%;height:100%;overflow:hidden;background:#000');
    popupDocument.body.setAttribute('style', 'width:100%;height:100%;margin:0;overflow:hidden;background:#000');
    canvas = popupDocument.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.dataset.multiviewFeed = 'true';
    canvas.setAttribute('style', 'display:block;width:100%;height:100%;background:#000;object-fit:contain');
    const outputContext = canvas.getContext('2d', { alpha: false });
    if (!outputContext) throw new Error('Canvas context unavailable.');
    context = outputContext;
    canvas.addEventListener('click', (event) => handlePointer(event, false));
    canvas.addEventListener('dblclick', (event) => handlePointer(event, true));
    popupDocument.addEventListener('keydown', handleKeyDown);
    popupDocument.body.replaceChildren(canvas);
  }

  const scheduler = createPopoutFrameScheduler(popup, options?.frameRate ?? 30, () => {
    if (closed) return;
    if (popup.closed) { finishClose(true); return; }
    try { drawFrame(); }
    catch { finishClose(true); }
  });

  try {
    mountCanvas();
  } catch {
    finishClose(false);
    throw new Error('The multiview window could not be initialized.');
  }

  try { popup.focus(); } catch { /* Focus can be denied while the popup is closing. */ }

  function drawTile(ctx: CanvasRenderingContext2D, tile: MultiviewTile, scenesById: Map<string, MultiviewScene>, colors: MultiviewColors): void {
    const sourceCanvas = tile.kind === 'scene' ? source.getCanvas('scene', tile.sceneId) : source.getCanvas(tile.kind);
    ctx.save();
    // Always paint a dark fill first, so a missing/letterboxed canvas reads as
    // an empty tile rather than falling through to the window's black backdrop.
    ctx.fillStyle = colors.placeholder;
    ctx.fillRect(tile.x, tile.y, tile.width, tile.height);
    if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
      ctx.drawImage(sourceCanvas, tile.x, tile.y, tile.width, tile.height);
    }

    const scene = tile.kind === 'scene' && tile.sceneId ? scenesById.get(tile.sceneId) : undefined;
    // Every tile gets a neutral outline so inactive scene tiles are still
    // legible against the black backdrop; preview/program tiles (and the
    // scene currently live in them) override it with their accent color.
    let border = colors.neutral;
    let borderWidth = 1;
    let caption: string | null = null;
    if (tile.kind === 'preview') { border = colors.preview; borderWidth = 2; caption = 'PREVIEW'; }
    else if (tile.kind === 'program') { border = colors.program; borderWidth = 2; caption = 'PROGRAM'; }
    else if (scene?.isProgram) { border = colors.program; borderWidth = 2; caption = 'PROGRAM'; }
    else if (scene?.isPreview) { border = colors.preview; borderWidth = 2; caption = 'PREVIEW'; }

    if (tile.width > 4 && tile.height > 4) {
      ctx.strokeStyle = border;
      ctx.lineWidth = borderWidth;
      const inset = borderWidth / 2;
      ctx.strokeRect(tile.x + inset, tile.y + inset, tile.width - borderWidth, tile.height - borderWidth);
    }

    ctx.font = '12px system-ui, -apple-system, sans-serif';
    if (caption) {
      ctx.fillStyle = border;
      ctx.textBaseline = 'top';
      ctx.fillText(caption, tile.x + 6, tile.y + 4);
    }
    if (scene) {
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'bottom';
      ctx.fillText(scene.name, tile.x + 6, tile.y + tile.height - 4);
    }
    ctx.restore();
  }

  function sceneSignature(scenes: MultiviewScene[]): string {
    return JSON.stringify(scenes.map(({ id, name, isPreview, isProgram }) => [id, name, isPreview, isProgram]));
  }

  // Canvases can mount, unmount or be replaced while the window is open.
  // Each distinct source has one subscription even if it appears in two tiles.
  function syncSources(scenes: MultiviewScene[]): boolean {
    const current = new Set<HTMLCanvasElement>();
    const add = (sourceCanvas: HTMLCanvasElement | null) => {
      if (sourceCanvas) current.add(sourceCanvas);
    };
    add(source.getCanvas('preview'));
    add(source.getCanvas('program'));
    for (const scene of scenes.slice(0, maxScenes)) add(source.getCanvas('scene', scene.id));
    let changed = false;
    for (const [sourceCanvas, unsubscribe] of subscriptions) {
      if (current.has(sourceCanvas)) continue;
      unsubscribe();
      subscriptions.delete(sourceCanvas);
      changed = true;
    }
    for (const sourceCanvas of current) {
      if (subscriptions.has(sourceCanvas)) continue;
      subscriptions.set(sourceCanvas, subscribeToCanvasFrames(sourceCanvas, scheduler.request));
      changed = true;
    }
    return changed;
  }

  function drawFrame(): void {
    const scenes = source.scenes();
    syncSources(scenes);
    latestSceneSignature = sceneSignature(scenes);
    context.fillStyle = '#000000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const scenesById = new Map(scenes.map((scene) => [scene.id, scene] as const));
    latestTiles = computeMultiviewLayout(canvas.width, canvas.height, scenes.map((scene) => scene.id), { maxScenes });
    for (const tile of latestTiles) drawTile(context, tile, scenesById, colors);
  }

  try {
    drawFrame();
  } catch {
    finishClose(false);
    throw new Error('The multiview output could not be initialized.');
  }

  watcherId = window.setInterval(() => {
    if (closed) return;
    if (popup.closed) { finishClose(true); return; }
    try {
      // A named popup may navigate after window.open returns.
      if (popup.document !== popupDocument || !popupDocument.contains(canvas)) {
        scheduler.reset();
        mountCanvas();
        drawFrame();
      }
      const scenes = source.scenes();
      const changed = syncSources(scenes);
      const nextColors = readMultiviewColors();
      const colorsChanged = (Object.keys(nextColors) as (keyof MultiviewColors)[]).some((key) => nextColors[key] !== colors[key]);
      colors = nextColors;
      if (changed || colorsChanged || sceneSignature(scenes) !== latestSceneSignature) scheduler.request();
    } catch {
      finishClose(true);
    }
  }, WATCH_INTERVAL_MS);

  return {
    close: () => finishClose(false),
    isOpen: () => !closed && !popup.closed,
  };
}
