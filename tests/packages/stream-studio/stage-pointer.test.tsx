// @vitest-environment jsdom
import { useMemo, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, flattenSourceNodes, type StreamPlatform, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { useCanvasEdit, type CanvasEdit } from '../../../packages/stream-studio/src/features/sources/use-canvas-edit';
import { useSourceArrangement } from '../../../packages/stream-studio/src/features/sources/use-source-arrangement';
import { useSourceSelection } from '../../../packages/stream-studio/src/features/sources/use-source-selection';
import { useStagePointer } from '../../../packages/stream-studio/src/features/sources/use-stage-pointer';
import type { UseSourcesParams } from '../../../packages/stream-studio/src/features/sources/types';
import type { SourceBounds } from '../../../packages/stream-studio/src/source/source-transform';
import { SceneHistory, sceneEditorState, sceneHistoryChange, type SceneHistoryOptions } from '../../../packages/stream-studio/src/shared/scene-history';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

const output = createDefaultProject().output;
/** Away from every edge and centre line of the canvas, so nothing snaps unless a test wants it to. */
const box = { x: 100, y: 200, width: 400, height: 200 };
const color = (id: string, transform: Partial<StreamSource['transform']> = {}, extra: Partial<StreamSource> = {}) =>
  createSource('color', output, id, { id, ...extra, transform: { ...box, rotation: 0, ...transform } });

let project: StreamProject;
let history: SceneHistory;
let selected: string[];
let copyOffset: { x: number; y: number } | null;
let canvasEdit: CanvasEdit | null;
let marquee: SourceBounds | null;
let editText: { change: (text: string) => void; cancel: () => void; end: () => void };
let setActionError: ReturnType<typeof vi.fn>;
let pictures: Map<string, HTMLImageElement>;
let change: (update: (value: StreamProject) => StreamProject) => void;

const source = (id = 'a') => flattenSourceNodes(project.scenes.flatMap((scene) => scene.sources)).find((item) => item.id === id)!;
const undoSteps = () => {
  let steps = 0;
  while (history.undo(sceneEditorState(project))) steps += 1;
  return steps;
};

function Stage({ initial, platform, shown = true }: { initial: StreamProject; platform: StreamPlatform; shown?: boolean }) {
  const [current, setCurrent] = useState(initial);
  const projectRef = useRef(initial);
  const recorded = useMemo(() => new SceneHistory(), []);
  const setProjectValue = (update: (value: StreamProject) => StreamProject, options?: SceneHistoryOptions) => {
    const next = update(projectRef.current);
    if (next === projectRef.current) return;
    const before = sceneEditorState(projectRef.current);
    if (sceneHistoryChange(before, sceneEditorState(next))) recorded.record(before, options?.historyLabel ?? '', options?.historyGroup, options?.historyReverted);
    projectRef.current = next;
    setCurrent(next);
  };
  const scene = current.scenes.find((item) => item.id === current.activeSceneId)!;
  const params = {
    api: { platform }, project: current, projectRef, activeScene: scene, workspaceKey: 'test', setProjectValue, setActionError,
    videoElements: { current: new Map() }, imageElements: { current: pictures }, runtimes: { current: new Map() },
  } as unknown as UseSourcesParams;
  const selection = useSourceSelection(scene);
  const arrangement = useSourceArrangement(params, selection, vi.fn());
  const editing = useCanvasEdit(params, selection);
  const pointer = useStagePointer(params, selection, arrangement.placeSourceCopies, editing);
  project = current;
  history = recorded;
  selected = selection.selectedSourceIds;
  change = setProjectValue;
  copyOffset = pointer.copyOffset;
  canvasEdit = editing.canvasEdit;
  marquee = pointer.marquee;
  editText = { change: editing.editSourceText, cancel: editing.cancelSourceText, end: editing.endCanvasEdit };
  return shown && <div data-testid="stage" onPointerDown={(event) => pointer.handleStagePointerDown(event, scene)}
    onPointerMove={pointer.handleStagePointerMove} onPointerUp={pointer.handleStagePointerUp}
    onPointerCancel={pointer.handleStagePointerUp} onLostPointerCapture={pointer.handleStagePointerUp}
    onDoubleClick={(event) => pointer.handleStageDoubleClick(event, scene)}
    onContextMenu={(event) => pointer.handleStageContextMenu(event, scene)}>
    {['nw', 'n', 'e', 'se', 's'].map((handle) => <span key={handle} data-testid={handle} data-resize-handle={handle} />)}
    <span data-testid="rotate" data-rotate-handle="top" />
  </div>;
}

type Keys = { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
let pointerAt = { clientX: 0, clientY: 0 };
const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', target: string, x: number, y: number, keys: Keys = {}) => {
  pointerAt = { clientX: x, clientY: y };
  fireEvent[type](screen.getByTestId(target), { ...pointerAt, ...keys, pointerId: 1, button: 0 });
};
const press = (x: number, y: number, keys?: Keys, target = 'stage') => pointer('pointerDown', target, x, y, keys);
const move = (x: number, y: number, keys?: Keys) => pointer('pointerMove', 'stage', x, y, keys);
const release = async (keys?: Keys) => { await act(async () => pointer('pointerUp', 'stage', pointerAt.clientX, pointerAt.clientY, keys)); };
const keyDown = (key: string, keys: Keys = {}) => fireEvent.keyDown(document.body, { key, ...keys });
const keyUp = (key: string, keys: Keys = {}) => fireEvent.keyUp(document.body, { key, ...keys });

function setup(sources: StreamSource[], platform: StreamPlatform = 'linux') {
  const base = createDefaultProject();
  const scene = { ...base.scenes[0]!, sources };
  const initial = { ...base, studioMode: true, activeSceneId: scene.id, scenes: [scene, { ...scene, id: 'other', name: 'Other', sources: [] }] };
  const { rerender } = render(<Stage platform={platform} initial={initial} />);
  return { show: (shown: boolean) => rerender(<Stage platform={platform} initial={initial} shown={shown} />) };
}
const changeSource = (id: string, value: Partial<StreamSource>) => act(() => change((current) => ({
  ...current, scenes: current.scenes.map((scene) => ({ ...scene, sources: scene.sources.map((item) => item.id === id ? { ...item, ...value } : item) })),
})));
const openScene = (activeSceneId: string) => act(() => change((current) => ({ ...current, activeSceneId })));
/** Selects `a` with a plain click. */
async function setupSelected(sources: StreamSource[], platform?: StreamPlatform) {
  setup(sources, platform);
  press(120, 220);
  await release();
}

beforeEach(() => {
  setActionError = vi.fn();
  const picture = document.createElement('img');
  Object.defineProperty(picture, 'naturalWidth', { value: 800 });
  Object.defineProperty(picture, 'naturalHeight', { value: 400 });
  pictures = new Map([['picture', picture]]);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  // One window pixel is one canvas pixel.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, output.baseWidth, output.baseHeight));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture');
});

it('always keeps the ratio on a corner, and on a side from the moment Shift is held', async () => {
  await setupSelected([color('a')]);
  press(500, 400, {}, 'se');
  move(600, 450);
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 500, height: 250 });
  move(640, 417);
  expect(source().transform.width / source().transform.height).toBeCloseTo(2, 1);
  await release();
  expect(undoSteps()).toBe(1);
});

it('frees a side again when Shift is let go, without moving the pointer', async () => {
  await setupSelected([color('a')]);
  press(500, 300, {}, 'e');
  move(640, 300);
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 540, height: 200 });
  keyDown('Shift', { shiftKey: true });
  expect(source().transform).toMatchObject({ x: 100, y: 165, width: 540, height: 270 });
  keyUp('Shift');
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 540, height: 200 });
  await release();
  expect(undoSteps()).toBe(1);
});

it('resizes from the center while Alt is held, on a side and on a corner', async () => {
  await setupSelected([color('a')]);
  press(500, 300, {}, 'e');
  move(540, 300, { altKey: true });
  expect(source().transform).toMatchObject({ x: 60, y: 200, width: 480, height: 200 });
  keyUp('Alt');
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 440, height: 200 });
  keyDown('Escape');
  press(500, 400, {}, 'se');
  move(540, 420, { altKey: true });
  expect(source().transform).toMatchObject({ x: 60, y: 180, width: 480, height: 240 });
});

it('switches between cropping and resizing in one drag, each from where it began', async () => {
  const picture = createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } });
  await setupSelected([picture]);
  press(500, 300, {}, 'e');
  move(440, 300);
  expect(source('picture').transform.width).toBe(340);
  keyDown('Control', { ctrlKey: true });
  expect(source('picture')).toMatchObject({ transform: { width: 340 }, crop: { right: 120 } });
  expect(history.undoLabel).toBe('crop source');
  keyUp('Control');
  expect(source('picture').transform.width).toBe(340);
  expect(source('picture').crop?.right ?? 0).toBe(0);
  await release();
  expect(undoSteps()).toBe(1);
});

it('uses Command for the crop on a Mac', async () => {
  await setupSelected([createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } })], 'darwin');
  press(500, 300, {}, 'e');
  move(440, 300, { ctrlKey: true });
  expect(source('picture').crop?.right ?? 0).toBe(0);
  keyDown('Meta', { metaKey: true });
  expect(source('picture').crop?.right).toBe(120);
});

it('holds a move to the longer axis while Shift is held', async () => {
  await setupSelected([color('a')]);
  press(120, 220);
  move(190, 251);
  expect(source().transform).toMatchObject({ x: 170, y: 231 });
  keyDown('Shift', { shiftKey: true });
  expect(source().transform).toMatchObject({ x: 170, y: 200 });
  move(131, 290, { shiftKey: true });
  expect(source().transform).toMatchObject({ x: 100, y: 270 });
  keyUp('Shift');
  expect(source().transform).toMatchObject({ x: 111, y: 270 });
  await release();
  expect(undoSteps()).toBe(1);
});

it('drops snapping while Alt is held, also when the pointer rests', async () => {
  await setupSelected([color('a')]);
  press(120, 220);
  move(23, 260);
  expect(source().transform.x).toBe(0);
  expect(keyDown('Alt', { altKey: true })).toBe(false);
  expect(source().transform.x).toBe(3);
  keyUp('Alt');
  expect(source().transform.x).toBe(0);
});

it('puts everything back on Escape and leaves nothing to undo', async () => {
  await setupSelected([color('a')]);
  const clearSelection = vi.fn();
  window.addEventListener('keydown', clearSelection);
  press(120, 220);
  move(190, 251);
  keyDown('Escape');
  window.removeEventListener('keydown', clearSelection);
  expect(source().transform).toMatchObject(box);
  expect(clearSelection).not.toHaveBeenCalled();
  expect(selected).toEqual(['a']);
  move(300, 300);
  await release();
  expect(source().transform).toMatchObject(box);
  expect(history.canUndo).toBe(false);
});

it('resizes a group from its origin so a detour leaves its members unchanged', async () => {
  const members = [color('b', { x: 100, y: 200, width: 100, height: 100 }), color('c', { x: 333, y: 267, width: 167, height: 133 })];
  await setupSelected([createSource('group', output, 'Group', { id: 'a', transform: { ...box, rotation: 0 }, children: members })]);
  const before = structuredClone(source('c').transform);
  press(500, 400, {}, 'se');
  move(117, 217);
  move(900, 700);
  move(501, 401);
  move(500, 400);
  expect(source('c').transform).toEqual(before);
  await release();
  expect(history.canUndo).toBe(false);
});

it('drags a copy to the drop point as one undo step and leaves the original in place', async () => {
  await setupSelected([color('a')]);
  press(120, 220);
  move(190, 251);
  keyDown('Control', { ctrlKey: true });
  expect(source().transform).toMatchObject(box);
  expect(copyOffset).toEqual({ x: 70, y: 31 });
  expect(project.scenes[0]!.sources).toHaveLength(1);
  move(200, 252, { ctrlKey: true, shiftKey: true });
  await release({ ctrlKey: true, shiftKey: true });
  const [original, copy] = project.scenes[0]!.sources;
  expect(original!.transform).toMatchObject(box);
  expect(copy).toMatchObject({ name: 'Copy of a', transform: { x: 180, y: 200 } });
  expect(selected).toEqual([copy!.id]);
  expect(copyOffset).toBeNull();
  expect(setActionError).not.toHaveBeenCalledWith(expect.stringContaining('Could not'));
  expect(undoSteps()).toBe(1);
});

it('moves instead when the copy key is let go before the drop, and copies nothing on an interrupted drag', async () => {
  await setupSelected([color('a')]);
  press(120, 220, { ctrlKey: true });
  move(190, 251, { ctrlKey: true });
  keyUp('Control');
  await release();
  expect(project.scenes[0]!.sources).toHaveLength(1);
  expect(source().transform).toMatchObject({ x: 170, y: 231 });
  press(190, 251, { ctrlKey: true });
  move(260, 290, { ctrlKey: true });
  await act(async () => pointer('pointerCancel', 'stage', 260, 290, { ctrlKey: true }));
  expect(project.scenes[0]!.sources).toHaveLength(1);
  expect(source().transform).toMatchObject({ x: 170, y: 231 });
});

it('copies only what may move and never a locked source', async () => {
  setup([color('locked', { x: 700 }, { locked: true }), color('a')]);
  press(120, 220);
  await release();
  press(720, 220, { ctrlKey: true });
  await release({ ctrlKey: true });
  expect(selected).toEqual(['a', 'locked']);
  press(120, 220, { ctrlKey: true });
  move(150, 300, { ctrlKey: true });
  await release({ ctrlKey: true });
  expect(project.scenes[0]!.sources.map((item) => item.name)).toEqual(['locked', 'a', 'Copy of a']);
});

it('still toggles a selected source with a Ctrl or Shift click that does not become a drag', async () => {
  setup([color('b', { x: 700 }), color('a')]);
  press(120, 220);
  await release();
  press(720, 220, { ctrlKey: true });
  await release({ ctrlKey: true });
  expect(selected).toEqual(['a', 'b']);
  press(120, 220, { ctrlKey: true });
  move(121, 221, { ctrlKey: true });
  expect(selected).toEqual(['a', 'b']);
  await release({ ctrlKey: true });
  expect(selected).toEqual(['b']);
  expect(source().transform).toMatchObject(box);
  expect(history.canUndo).toBe(false);
});

it('shows the whole picture again on Ctrl with a double-click on a handle, with the visible part in place', async () => {
  const picture = createSource('image', output, 'Picture', {
    id: 'picture', transform: { x: 300, y: 250, width: 200, height: 150, rotation: 0 }, crop: { left: 400, top: 100, right: 0, bottom: 0 },
  });
  setup([picture]);
  press(320, 260);
  await release();
  const handle = screen.getByTestId('e');
  press(500, 300, {}, 'e');
  await release();
  fireEvent.doubleClick(handle);
  expect(source('picture').crop?.left).toBe(400);
  fireEvent.doubleClick(handle, { ctrlKey: true });
  expect(source('picture')).toMatchObject({ transform: { x: 100, y: 200, width: 400, height: 200 }, crop: { left: 0, top: 0, right: 0, bottom: 0 } });
  expect(undoSteps()).toBe(1);
});

it('rotates around its center, in 15° steps while Shift is held', async () => {
  await setupSelected([color('a')]);
  press(300, 176, {}, 'rotate');
  // A quarter turn clockwise, from straight above the center to its right.
  move(424, 300);
  expect(source().transform).toMatchObject({ ...box, rotation: 90 });
  move(420, 330);
  expect(source().transform.rotation).toBeCloseTo(104, 0);
  keyDown('Shift', { shiftKey: true });
  expect(source().transform.rotation).toBe(105);
  keyUp('Shift');
  expect(source().transform.rotation).not.toBe(105);
  await release();
  expect(history.undoLabel).toBe('rotate source');
  expect(undoSteps()).toBe(1);
});

it('resizes a turned source along its own axes', async () => {
  // Turned by a quarter it covers 200, 100 to 400, 500, so its right edge is at the bottom.
  await setupSelected([color('a', { rotation: 90 }), color('b', { x: 1400, y: 700 })]);
  press(300, 300);
  await release();
  expect(selected).toEqual(['a']);
  press(300, 500, {}, 'e');
  move(300, 560, { altKey: true });
  expect(source().transform).toMatchObject({ x: 40, y: 200, width: 520, height: 200, rotation: 90 });
  move(300, 560);
  keyUp('Alt');
  // The far edge stays at the top of the canvas, 100 px down.
  expect(source().transform).toMatchObject({ width: 460, height: 200, rotation: 90 });
  expect(source().transform.y + source().transform.height / 2 - source().transform.width / 2).toBe(100);
});

it('resizes and rotates several sources as one box and leaves a locked one alone', async () => {
  setup([color('a'), color('b', { x: 700, y: 500, width: 200, height: 100 }), color('locked', { x: 1500, y: 900, width: 100, height: 100 }, { locked: true })]);
  press(120, 220);
  await release();
  press(720, 520, { ctrlKey: true });
  await release({ ctrlKey: true });
  press(1520, 920, { ctrlKey: true });
  await release({ ctrlKey: true });
  expect(selected).toHaveLength(3);
  // The box around `a` and `b` runs from 100, 200 to 900, 600.
  press(900, 600, {}, 'se');
  move(1300, 800);
  expect(source('a').transform).toMatchObject({ x: 100, y: 200, width: 600, height: 300 });
  expect(source('b').transform).toMatchObject({ x: 1000, y: 650, width: 300, height: 150 });
  keyDown('Escape');
  press(500, 176, {}, 'rotate');
  move(724, 400);
  expect(source('a').transform).toMatchObject({ x: 400, y: 100, rotation: 90, width: 400, height: 200 });
  expect(source('locked').transform).toMatchObject({ x: 1500, y: 900, width: 100, height: 100 });
  await release();
  expect(undoSteps()).toBe(1);
});

it('selects what a box over empty canvas touches, once it is let go', async () => {
  setup([color('locked', { x: 700, y: 600 }, { locked: true }), color('a'), color('b', { x: 700 })]);
  press(20, 20);
  move(22, 22);
  expect(marquee).toBeNull();
  move(150, 250);
  expect(marquee).toEqual({ left: 20, top: 20, right: 150, bottom: 250 });
  expect(selected).toEqual([]);
  await release();
  expect(marquee).toBeNull();
  expect(selected).toEqual(['a']);
  // With a selection key it adds, and it can begin on a source that does not move.
  press(720, 780, { shiftKey: true });
  move(690, 380, { shiftKey: true });
  await release({ shiftKey: true });
  expect(selected).toEqual(['a', 'b']);
  press(20, 20);
  move(1500, 900);
  keyDown('Escape');
  await release();
  expect(selected).toEqual([]);
  expect(history.canUndo).toBe(false);
});

it('opens a picture to crop on a double-click: handles crop, the picture moves inside and Shift keeps the ratio', async () => {
  setup([createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } }), color('b', { x: 700 })]);
  press(120, 220);
  await release();
  fireEvent.doubleClick(screen.getByTestId('stage'), { clientX: 120, clientY: 220 });
  expect(canvasEdit).toMatchObject({ kind: 'crop', source: { id: 'picture' }, pictureSize: { width: 800, height: 400 } });
  press(500, 400, {}, 'se');
  move(460, 390);
  expect(source('picture')).toMatchObject({ transform: { x: 100, y: 200, width: 360, height: 190 }, crop: { right: 80, bottom: 20 } });
  move(460, 380, { shiftKey: true });
  expect(source('picture')).toMatchObject({ transform: { width: 360, height: 180 }, crop: { right: 80, bottom: 40 } });
  await release();
  press(300, 300);
  move(290, 295);
  expect(source('picture')).toMatchObject({ transform: { x: 100, y: 200, width: 360, height: 180 }, crop: { left: 20, top: 10, right: 60, bottom: 30 } });
  move(-900, 295);
  expect(source('picture').crop).toMatchObject({ left: 80, right: 0 });
  await release();
  expect(canvasEdit?.kind).toBe('crop');
  expect(undoSteps()).toBe(2);
});

it('ends cropping when something else is pressed, and shows the whole picture on a double-click on a handle', async () => {
  setup([createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } }), color('b', { x: 700 })]);
  press(120, 220);
  await release();
  fireEvent.doubleClick(screen.getByTestId('stage'), { clientX: 120, clientY: 220 });
  press(500, 300, {}, 'e');
  move(400, 300);
  await release();
  press(400, 300, {}, 'e');
  await release();
  fireEvent.doubleClick(screen.getByTestId('e'));
  expect(source('picture')).toMatchObject({ transform: box, crop: { left: 0, right: 0 } });
  press(720, 220);
  await release();
  expect(canvasEdit).toBeNull();
  expect(selected).toEqual(['b']);
});

it('edits text in place as one undo step, and puts it back on cancel', async () => {
  setup([createSource('text', output, 'Title', { id: 'text', text: 'Welcome', transform: { ...box, rotation: 0 } }), createSource('text', output, 'Fixed', { id: 'locked', locked: true, transform: { ...box, x: 700, rotation: 0 } })]);
  const open = (x: number) => fireEvent.doubleClick(screen.getByTestId('stage'), { clientX: x, clientY: 220 });
  open(720);
  expect(canvasEdit).toBeNull();
  open(120);
  expect(canvasEdit).toMatchObject({ kind: 'text', source: { id: 'text' } });
  act(() => editText.change('Welcome h'));
  act(() => editText.change('Welcome home'));
  expect(source('text').text).toBe('Welcome home');
  act(() => editText.cancel());
  expect(source('text').text).toBe('Welcome');
  expect(canvasEdit).toBeNull();
  expect(history.canUndo).toBe(false);
  open(120);
  act(() => editText.change('Welcome h'));
  act(() => editText.change('Welcome home'));
  act(() => editText.end());
  expect(canvasEdit).toBeNull();
  expect(undoSteps()).toBe(1);
});

it('selects what a right click lands on, and keeps a selection it lands in', async () => {
  setup([color('a'), color('b', { x: 700 })]);
  const rightClick = (x: number) => fireEvent.contextMenu(screen.getByTestId('stage'), { clientX: x, clientY: 220 });
  rightClick(720);
  expect(selected).toEqual(['b']);
  press(120, 220, { ctrlKey: true });
  await release({ ctrlKey: true });
  rightClick(720);
  expect(selected).toEqual(['b', 'a']);
  rightClick(20);
  expect(selected).toEqual(['b', 'a']);
});

it('keeps the selection when the menu key opens the menu, which reports the middle of the canvas', async () => {
  await setupSelected([color('a'), color('middle', { x: 800, y: 440 })]);
  fireEvent.contextMenu(screen.getByTestId('stage'), { clientX: 960, clientY: 540, button: -1 });
  expect(selected).toEqual(['a']);
});

it('lets go of a drag when its canvas is taken away', async () => {
  const { show } = setup([color('a')]);
  press(120, 220);
  move(190, 251);
  show(false);
  const dropped = source().transform;
  expect(dropped).toMatchObject({ x: 170, y: 231 });
  const onKey = vi.fn();
  window.addEventListener('keydown', onKey);
  keyDown('Control', { ctrlKey: true });
  keyDown('Escape');
  window.removeEventListener('keydown', onKey);
  expect(onKey).toHaveBeenCalledTimes(2);
  show(true);
  move(900, 700);
  expect(source().transform).toEqual(dropped);
});

it('lets go of a drag when the release is lost along with the canvas', () => {
  const { show } = setup([color('a')]);
  press(120, 220);
  move(190, 251);
  show(false);
  fireEvent(document, new Event('lostpointercapture'));
  show(true);
  move(900, 700);
  expect(source().transform).toMatchObject({ x: 170, y: 231 });
});

it('ends a drag when another scene comes up, and drops no copy into it', async () => {
  setup([color('a')]);
  press(120, 220);
  move(190, 251);
  openScene('other');
  move(900, 700);
  await release();
  expect(source().transform).toMatchObject({ x: 170, y: 231 });
  openScene(project.scenes[0]!.id);
  press(200, 260, { ctrlKey: true });
  move(400, 300, { ctrlKey: true });
  expect(copyOffset).not.toBeNull();
  openScene('other');
  await release({ ctrlKey: true });
  expect(copyOffset).toBeNull();
  expect(project.scenes.map((scene) => scene.sources.length)).toEqual([1, 0]);
});

it('stretches a turned source in a shared box along the side it shows', async () => {
  // Turned by a quarter, `a` covers 200..400 by 100..500.
  await setupSelected([color('a', { rotation: 90 }), color('b', { x: 600, y: 100, width: 200, height: 400 })]);
  press(300, 300);
  await release();
  press(700, 300, { ctrlKey: true });
  await release({ ctrlKey: true });
  press(800, 300, {}, 'e');
  move(1400, 300, { altKey: true });
  // Alt resizes from the center, so the box grows from 600 to 1800 wide around 500.
  expect(source('a').transform).toMatchObject({ width: 400, height: 600, rotation: 90 });
  expect(source('b').transform).toMatchObject({ width: 600, height: 400 });
  const { x, y, width, height } = source('a').transform;
  expect([x + width / 2, y + height / 2]).toEqual([-100, 300]);
});

it('leaves nothing to undo when a resize or a crop ends where it began', async () => {
  await setupSelected([createSource('image', output, 'Picture', { id: 'picture', transform: { x: 0, y: 0, width: output.baseWidth, height: output.baseHeight, rotation: 0 } })]);
  const before = source('picture');
  for (const keys of [{}, { ctrlKey: true }]) {
    press(output.baseWidth, 540, keys, 'e');
    move(1700, 540, keys);
    expect(source('picture').transform.width).toBeLessThan(1701);
    // Close enough to snap back to the edge.
    move(output.baseWidth - 3, 540, keys);
    await release(keys);
    expect(source('picture')).toEqual({ ...before, crop: source('picture').crop });
    expect(history.canUndo).toBe(false);
  }
});

it('leaves the crop of one picture alone on a double-click on a handle around several sources', async () => {
  const picture = createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 }, crop: { left: 100, top: 0, right: 0, bottom: 0 } });
  await setupSelected([picture, color('b', { x: 700 })]);
  press(720, 220, { ctrlKey: true });
  await release({ ctrlKey: true });
  press(120, 220);
  await release();
  expect(selected).toHaveLength(2);
  press(1100, 300, { ctrlKey: true }, 'e');
  await release({ ctrlKey: true });
  fireEvent.doubleClick(screen.getByTestId('e'), { ctrlKey: true });
  expect(source('picture')).toMatchObject({ transform: box, crop: { left: 100 } });
});

it('does not open text or a crop again when its source is shown or unlocked', () => {
  setup([createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } }), createSource('text', output, 'Title', { id: 'text', text: 'Welcome', transform: { ...box, x: 700, rotation: 0 } })]);
  const open = (x: number) => fireEvent.doubleClick(screen.getByTestId('stage'), { clientX: x, clientY: 220 });
  open(720);
  expect(canvasEdit?.kind).toBe('text');
  changeSource('text', { visible: false });
  changeSource('text', { visible: true });
  expect(canvasEdit).toBeNull();
  open(120);
  expect(canvasEdit?.kind).toBe('crop');
  changeSource('picture', { locked: true });
  changeSource('picture', { locked: false });
  expect(canvasEdit).toBeNull();
});

it('keeps cropping for the whole drag when the picture goes away', () => {
  setup([createSource('image', output, 'Picture', { id: 'picture', transform: { ...box, rotation: 0 } })]);
  fireEvent.doubleClick(screen.getByTestId('stage'), { clientX: 120, clientY: 220 });
  press(500, 300, {}, 'e');
  move(440, 300);
  pictures.delete('picture');
  move(430, 300);
  move(400, 300);
  expect(source('picture')).toMatchObject({ transform: { width: 300, height: 200 }, crop: { right: 200 } });
});
