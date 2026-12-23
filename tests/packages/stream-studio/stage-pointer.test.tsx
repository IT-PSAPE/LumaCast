// @vitest-environment jsdom
import { useMemo, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, flattenSourceNodes, type StreamPlatform, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { useSourceArrangement } from '../../../packages/stream-studio/src/features/sources/use-source-arrangement';
import { useSourceSelection } from '../../../packages/stream-studio/src/features/sources/use-source-selection';
import { useStagePointer } from '../../../packages/stream-studio/src/features/sources/use-stage-pointer';
import type { UseSourcesParams } from '../../../packages/stream-studio/src/features/sources/types';
import { SceneHistory, sceneEditorState, type SceneHistoryOptions } from '../../../packages/stream-studio/src/shared/scene-history';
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
let setActionError: ReturnType<typeof vi.fn>;

const source = (id = 'a') => flattenSourceNodes(project.scenes[0]!.sources).find((item) => item.id === id)!;
const undoSteps = () => {
  let steps = 0;
  while (history.undo(sceneEditorState(project))) steps += 1;
  return steps;
};

function Stage({ initial, platform }: { initial: StreamProject; platform: StreamPlatform }) {
  const [current, setCurrent] = useState(initial);
  const projectRef = useRef(initial);
  const recorded = useMemo(() => new SceneHistory(), []);
  const setProjectValue = (update: (value: StreamProject) => StreamProject, options?: SceneHistoryOptions) => {
    const next = update(projectRef.current);
    if (next === projectRef.current) return;
    recorded.record(sceneEditorState(projectRef.current), options?.historyLabel ?? '', options?.historyGroup, options?.historyReverted);
    projectRef.current = next;
    setCurrent(next);
  };
  const picture = document.createElement('img');
  Object.defineProperty(picture, 'naturalWidth', { value: 800 });
  Object.defineProperty(picture, 'naturalHeight', { value: 400 });
  const params = {
    api: { platform }, project: current, projectRef, activeScene: current.scenes[0]!, workspaceKey: 'test', setProjectValue, setActionError,
    videoElements: { current: new Map() }, imageElements: { current: new Map([['picture', picture]]) }, runtimes: { current: new Map() },
  } as unknown as UseSourcesParams;
  const selection = useSourceSelection(current.scenes[0]!);
  const arrangement = useSourceArrangement(params, selection, vi.fn());
  const pointer = useStagePointer(params, selection, arrangement.placeSourceCopies);
  project = current;
  history = recorded;
  selected = selection.selectedSourceIds;
  copyOffset = pointer.copyOffset;
  return <div data-testid="stage" onPointerDown={(event) => pointer.handleStagePointerDown(event, current.scenes[0]!)}
    onPointerMove={pointer.handleStagePointerMove} onPointerUp={pointer.handleStagePointerUp}
    onPointerCancel={pointer.handleStagePointerUp} onLostPointerCapture={pointer.handleStagePointerUp}
    onDoubleClick={(event) => pointer.handleStageDoubleClick(event, current.scenes[0]!)}>
    {['nw', 'n', 'e', 'se', 's'].map((handle) => <span key={handle} data-testid={handle} data-resize-handle={handle} />)}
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
  render(<Stage platform={platform} initial={{ ...base, studioMode: true, scenes: [{ ...base.scenes[0]!, sources }] }} />);
}
/** Selects `a` with a plain click. */
async function setupSelected(sources: StreamSource[], platform?: StreamPlatform) {
  setup(sources, platform);
  press(120, 220);
  await release();
}

beforeEach(() => {
  setActionError = vi.fn();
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

it('keeps the ratio from the moment Shift is held and frees it on release, without moving the pointer', async () => {
  await setupSelected([color('a')]);
  press(500, 400, {}, 'se');
  move(640, 417);
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 540, height: 217 });
  keyDown('Shift', { shiftKey: true });
  const locked = source().transform;
  expect(locked.width / locked.height).toBeCloseTo(2, 1);
  keyUp('Shift');
  expect(source().transform).toMatchObject({ x: 100, y: 200, width: 540, height: 217 });
  await release();
  expect(undoSteps()).toBe(1);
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
