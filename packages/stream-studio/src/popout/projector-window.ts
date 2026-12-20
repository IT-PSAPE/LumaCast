import { PROJECTOR_WINDOW_NAMES, projectorTitleForFrameName, type ProjectorKind } from '@lumacast/stream-model';
import { subscribeToCanvasFrames } from '../canvas/canvas-frames';
import { createPopoutFrameScheduler } from './frame-scheduler';

export interface ProjectorWindowSession {
  popup: Window | null;
  unsubscribeFrames: (() => void) | null;
  onFeedStateChange: ((active: boolean) => void) | null;
  watcherId: number | null;
  generation: number;
}

export function createProjectorWindowSession(): ProjectorWindowSession {
  return { popup: null, unsubscribeFrames: null, onFeedStateChange: null, watcherId: null, generation: 0 };
}

function stopProjectorFeed(session: ProjectorWindowSession): void {
  session.generation += 1;
  if (session.watcherId !== null) window.clearInterval(session.watcherId);
  session.watcherId = null;
  const hadFeed = session.unsubscribeFrames !== null;
  session.unsubscribeFrames?.();
  session.unsubscribeFrames = null;
  if (hadFeed) session.onFeedStateChange?.(false);
  session.onFeedStateChange = null;
}

export function closeProjectorWindow(session: ProjectorWindowSession): void {
  const popup = session.popup;
  stopProjectorFeed(session);
  session.popup = null;
  if (popup && !popup.closed) {
    try { popup.close(); } catch { /* The popup may have closed between the check and close. */ }
  }
}

export function openCanvasProjector(
  kind: ProjectorKind,
  getCanvas: () => HTMLCanvasElement | null,
  frameRate: number,
  session: ProjectorWindowSession,
  onError: (message: string) => void,
  onFeedStateChange?: (active: boolean) => void,
  appName?: string,
): boolean {
  const label = kind === 'preview' ? 'preview' : 'program';
  let sourceCanvas = getCanvas();
  if (!sourceCanvas) {
    onError(`The ${label} output is not ready.`);
    return false;
  }
  const popup = window.open('about:blank', PROJECTOR_WINDOW_NAMES[kind], 'popup,width=1280,height=720');
  if (!popup) {
    onError(`The ${label} projector could not be opened.`);
    return false;
  }

  stopProjectorFeed(session);
  session.popup = popup;
  const generation = session.generation;
  let projectorDocument: Document;
  let projectorCanvas: HTMLCanvasElement;
  let context: CanvasRenderingContext2D;

  function mountCanvas(): void {
    projectorDocument = popup!.document;
    projectorDocument.title = projectorTitleForFrameName(PROJECTOR_WINDOW_NAMES[kind], appName);
    projectorDocument.documentElement.setAttribute('style', 'width:100%;height:100%;overflow:hidden;background:#000');
    projectorDocument.body.setAttribute('style', 'width:100%;height:100%;margin:0;overflow:hidden;background:#000');
    projectorCanvas = projectorDocument.createElement('canvas');
    projectorCanvas.dataset.projectorFeed = kind;
    projectorCanvas.setAttribute('style', 'display:block;width:100%;height:100%;background:#000;object-fit:contain');
    const outputContext = projectorCanvas.getContext('2d', { alpha: false });
    if (!outputContext) throw new Error('Canvas context unavailable.');
    context = outputContext;
    projectorCanvas.addEventListener('dblclick', () => {
      if (projectorDocument.fullscreenElement) void projectorDocument.exitFullscreen().catch(() => undefined);
      else void projectorDocument.documentElement.requestFullscreen().catch(() => undefined);
    });
    projectorDocument.body.replaceChildren(projectorCanvas);
  }

  function drawFrame(): void {
    if (session.generation !== generation || session.popup !== popup || popup!.closed) return;
    const width = Math.max(1, sourceCanvas?.width ?? 1);
    const height = Math.max(1, sourceCanvas?.height ?? 1);
    if (projectorCanvas.width !== width) projectorCanvas.width = width;
    if (projectorCanvas.height !== height) projectorCanvas.height = height;
    if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) context.drawImage(sourceCanvas, 0, 0);
    else {
      context.fillStyle = '#000000';
      context.fillRect(0, 0, width, height);
    }
  }

  try {
    mountCanvas();
    drawFrame();
  } catch {
    onError(`The ${label} projector could not be initialized.`);
    closeProjectorWindow(session);
    return false;
  }

  try { popup.focus(); } catch { /* Focus can be denied while the popup is closing. */ }

  const scheduler = createPopoutFrameScheduler(popup, frameRate, () => {
    try { syncSource(); drawFrame(); }
    catch {
      onError(`The ${label} projector could not connect to the output.`);
      closeProjectorWindow(session);
    }
  });
  let unsubscribe = subscribeToCanvasFrames(sourceCanvas, scheduler.request);
  function syncSource(): boolean {
    const nextCanvas = getCanvas();
    if (nextCanvas === sourceCanvas) return false;
    unsubscribe();
    sourceCanvas = nextCanvas;
    unsubscribe = nextCanvas ? subscribeToCanvasFrames(nextCanvas, scheduler.request) : () => undefined;
    return true;
  }
  session.unsubscribeFrames = () => { unsubscribe(); scheduler.stop(); };
  session.onFeedStateChange = onFeedStateChange ?? null;
  session.onFeedStateChange?.(true);

  const watcherId = window.setInterval(() => {
    if (session.popup !== popup || session.generation !== generation) {
      window.clearInterval(watcherId);
      return;
    }
    if (popup.closed) {
      closeProjectorWindow(session);
      return;
    }
    try {
      if (syncSource()) drawFrame();
      // Named popups can navigate after window.open returns. Reconnect to the
      // replacement document if that happens.
      if (popup.document !== projectorDocument || !projectorDocument.contains(projectorCanvas)) {
        scheduler.reset();
        mountCanvas();
        drawFrame();
      }
    } catch {
      onError(`The ${label} projector could not connect to the output.`);
      closeProjectorWindow(session);
    }
  }, 500);
  session.watcherId = watcherId;
  return true;
}
