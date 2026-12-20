// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publishCanvasFrame } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import { computeMultiviewLayout } from '../../../packages/stream-studio/src/popout/multiview-layout';
import { openMultiviewWindow } from '../../../packages/stream-studio/src/popout/multiview-window';
import { closeProjectorWindow, createProjectorWindowSession, openCanvasProjector } from '../../../packages/stream-studio/src/popout/projector-window';

function makePopup() {
  const popup = {
    document: document.implementation.createHTMLDocument(),
    closed: false,
    requestAnimationFrame: vi.fn((fn: FrameRequestCallback) => window.requestAnimationFrame(fn)),
    cancelAnimationFrame: vi.fn((id: number) => window.cancelAnimationFrame(id)),
    focus: vi.fn(),
    close: vi.fn(() => { popup.closed = true; }),
  };
  return popup;
}

let frames: Map<number, FrameRequestCallback>;
let watchers: Map<number, () => void>;
let nextId: number;
const context = {
  drawImage: vi.fn(), fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(),
  strokeRect: vi.fn(), fillText: vi.fn(),
};

function runFrame(now: number) {
  const callbacks = [...frames.values()];
  frames.clear();
  for (const callback of callbacks) callback(now);
}

function runWatchers() {
  for (const callback of [...watchers.values()]) callback();
}

beforeEach(() => {
  vi.clearAllMocks();
  frames = new Map();
  watchers = new Map();
  nextId = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = ++nextId;
    frames.set(id, callback);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { frames.delete(id); });
  vi.spyOn(window, 'setInterval').mockImplementation(((callback: () => void) => {
    const id = ++nextId;
    watchers.set(id, callback);
    return id;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation((id) => { watchers.delete(Number(id)); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as WebGL2RenderingContext);
});

afterEach(() => { vi.restoreAllMocks(); });

it('mirrors independent projectors, limits drawing, and reconnects after navigation', () => {
  const first = makePopup();
  const second = makePopup();
  vi.spyOn(window, 'open').mockReturnValueOnce(first as unknown as Window).mockReturnValueOnce(second as unknown as Window);
  const source = document.createElement('canvas');
  source.width = 640;
  source.height = 360;
  const preview = createProjectorWindowSession();
  const program = createProjectorWindowSession();
  const changes = vi.fn();
  const errors = vi.fn();

  expect(openCanvasProjector('preview', () => source, 30, preview, errors, changes)).toBe(true);
  expect(openCanvasProjector('program', () => source, 30, program, errors)).toBe(true);
  expect(first.focus).toHaveBeenCalledOnce();
  expect(first.document.querySelector('canvas')?.width).toBe(640);
  expect(first.document.querySelector('video')).toBeNull();
  expect(context.drawImage).toHaveBeenCalledTimes(2);

  publishCanvasFrame(source);
  publishCanvasFrame(source);
  expect(first.requestAnimationFrame).toHaveBeenCalledOnce();
  expect(second.requestAnimationFrame).toHaveBeenCalledOnce();
  expect(frames.size).toBe(2);
  runFrame(0);
  expect(context.drawImage).toHaveBeenCalledTimes(4);
  publishCanvasFrame(source);
  runFrame(16);
  expect(context.drawImage).toHaveBeenCalledTimes(4);
  runFrame(34);
  expect(context.drawImage).toHaveBeenCalledTimes(6);

  first.document = document.implementation.createHTMLDocument();
  runWatchers();
  expect(first.document.querySelector('[data-projector-feed="preview"]')).toBeTruthy();
  expect(context.drawImage).toHaveBeenCalledTimes(7);
  closeProjectorWindow(preview);
  expect(changes.mock.calls).toEqual([[true], [false]]);
  expect(first.closed).toBe(true);
  publishCanvasFrame(source);
  expect(frames.size).toBe(1);
  runFrame(68);
  expect(context.drawImage).toHaveBeenCalledTimes(8);
  second.closed = true;
  runWatchers();
  expect(program.unsubscribeFrames).toBeNull();
  expect(watchers.size).toBe(0);
  expect(errors).not.toHaveBeenCalled();
});

it('resumes a projector after navigation discards a queued refresh and resets the popup clock', () => {
  const popup = makePopup();
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const source = document.createElement('canvas');
  const session = createProjectorWindowSession();
  openCanvasProjector('program', () => source, 120, session, vi.fn());
  publishCanvasFrame(source);
  runFrame(10_000);
  publishCanvasFrame(source);
  expect(frames.size).toBe(1);
  frames.clear();
  popup.document = document.implementation.createHTMLDocument();
  runWatchers();
  context.drawImage.mockClear();
  publishCanvasFrame(source);
  runFrame(1);
  expect(context.drawImage).toHaveBeenCalledOnce();
  closeProjectorWindow(session);
});

it('reports initialization failure and leaves no frame listeners or timers', () => {
  const popup = makePopup();
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
  const source = document.createElement('canvas');
  const session = createProjectorWindowSession();
  const errors = vi.fn();
  expect(openCanvasProjector('program', () => source, 30, session, errors)).toBe(false);
  expect(errors).toHaveBeenCalledOnce();
  expect(popup.closed).toBe(true);
  publishCanvasFrame(source);
  expect(frames.size).toBe(0);
  expect(watchers.size).toBe(0);
});

it('reconnects a projector when its source canvas unmounts and remounts', () => {
  const popup = makePopup();
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const original = document.createElement('canvas');
  let source: HTMLCanvasElement | null = original;
  const session = createProjectorWindowSession();
  expect(openCanvasProjector('program', () => source, 30, session, vi.fn())).toBe(true);
  source = null;
  runWatchers();
  publishCanvasFrame(original);
  expect(frames.size).toBe(0);
  expect(context.fillRect).toHaveBeenCalled();
  const replacement = document.createElement('canvas');
  replacement.width = 800;
  source = replacement;
  runWatchers();
  expect(popup.document.querySelector('canvas')?.width).toBe(800);
  publishCanvasFrame(original);
  expect(frames.size).toBe(0);
  publishCanvasFrame(replacement);
  expect(frames.size).toBe(1);
  closeProjectorWindow(session);
  expect(frames.size).toBe(0);
});

it('updates multiview sources, preserves letterboxed hit testing and closes on Escape', () => {
  const popup = makePopup();
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  let sourceCanvas = document.createElement('canvas');
  const sharedCanvas = document.createElement('canvas');
  const scenes = [{ id: 'scene', name: 'Scene', isPreview: true, isProgram: false }];
  const select = vi.fn();
  const transition = vi.fn();
  const onClosed = vi.fn();
  const control = openMultiviewWindow({
    getCanvas: (kind) => kind === 'scene' ? sourceCanvas : sharedCanvas,
    scenes: () => scenes,
  }, { onSelectScene: select, onTransitionToScene: transition, onClosed }, { width: 1280, height: 720 });
  const canvas = popup.document.querySelector('canvas')!;
  expect(canvas).toBeTruthy();
  expect(popup.document.querySelector('video')).toBeNull();
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000, toJSON: () => ({}),
  });
  const tile = computeMultiviewLayout(1280, 720, ['scene'])[2]!;
  const x = (tile.x + tile.width / 2) * 1000 / 1280;
  const y = 218.75 + (tile.y + tile.height / 2) * 1000 / 1280;
  canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: 50 }));
  expect(select).not.toHaveBeenCalled();
  canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y }));
  canvas.dispatchEvent(new MouseEvent('dblclick', { clientX: x, clientY: y }));
  expect(select).toHaveBeenCalledWith('scene');
  expect(transition).toHaveBeenCalledWith('scene');

  context.drawImage.mockClear();
  publishCanvasFrame(sharedCanvas);
  publishCanvasFrame(sourceCanvas);
  expect(frames.size).toBe(1);
  runFrame(0);
  expect(context.drawImage).toHaveBeenCalledTimes(3);

  const oldSource = sourceCanvas;
  sourceCanvas = document.createElement('canvas');
  scenes[0]!.name = 'Renamed';
  runWatchers();
  runFrame(34);
  expect(context.fillText).toHaveBeenCalledWith('Renamed', expect.any(Number), expect.any(Number));
  publishCanvasFrame(oldSource);
  expect(frames.size).toBe(0);
  publishCanvasFrame(sourceCanvas);
  expect(frames.size).toBe(1);
  frames.clear();
  popup.document = document.implementation.createHTMLDocument();
  runWatchers();
  context.drawImage.mockClear();
  publishCanvasFrame(sourceCanvas);
  runFrame(0);
  expect(context.drawImage).toHaveBeenCalledTimes(3);
  popup.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(control.isOpen()).toBe(false);
  expect(onClosed).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
  expect(watchers.size).toBe(0);
});
