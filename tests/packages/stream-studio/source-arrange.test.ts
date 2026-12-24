import { expect, it } from 'vitest';
import { createDefaultProject, type StreamSource } from '@lumacast/stream-model';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { rotateHandleSide } from '../../../packages/stream-studio/src/source/source-transform';
import { alignSourceSelection, distributeSourceSelection, orderSourceSelection } from '../../../packages/stream-studio/src/source/source-arrange';

const output = createDefaultProject().output;
const canvas = { width: 1920, height: 1080 };
const color = (id: string, x = 0, y = 0, width = 100, height = 100, extra: Partial<StreamSource> = {}) =>
  createSource('color', output, id, { id, ...extra, transform: { x, y, width, height, rotation: 0 } });
const group = (id: string, x: number, y: number, width: number, height: number, children: StreamSource[]) =>
  createSource('group', output, id, { id, transform: { x, y, width, height, rotation: 0 }, children });
const ids = (sources: readonly StreamSource[]) => sources.map((source) => source.id).join('');
const at = (sources: readonly StreamSource[]) => sources.map(({ transform }) => [transform.x, transform.y]);

it('moves a selection through its siblings and keeps its own order', () => {
  const sources = [...'abcde'].map((id) => color(id));
  expect(ids(orderSourceSelection(sources, ['d', 'b'], 'front'))).toBe('acebd');
  expect(ids(orderSourceSelection(sources, ['d', 'b'], 'back'))).toBe('bdace');
  expect(ids(orderSourceSelection(sources, ['b', 'd'], 'forward'))).toBe('acbed');
  expect(ids(orderSourceSelection(sources, ['b', 'd'], 'backward'))).toBe('badce');
  // At the end there is nowhere to go, also for the one right behind it.
  expect(ids(orderSourceSelection(sources, ['d', 'e'], 'forward'))).toBe('abcde');
});

it('orders inside a group without touching the rest', () => {
  const sources = [color('a'), group('g', 0, 0, 100, 100, [color('x'), color('y')])];
  const next = orderSourceSelection(sources, ['x'], 'front');
  expect(ids(next)).toBe('ag');
  expect(ids(next[1]!.children!)).toBe('yx');
  expect(next[0]).toBe(sources[0]);
});

it('aligns one source with the canvas and several with each other', () => {
  const sources = [color('a', 100, 200), color('b', 500, 300, 200, 400)];
  expect(at(alignSourceSelection(sources, ['a'], 'center', canvas))[0]).toEqual([910, 200]);
  expect(at(alignSourceSelection(sources, ['a'], 'bottom', canvas))[0]).toEqual([100, 980]);
  expect(at(alignSourceSelection(sources, ['a', 'b'], 'right', canvas))).toEqual([[600, 200], [500, 300]]);
  expect(at(alignSourceSelection(sources, ['a', 'b'], 'middle', canvas))).toEqual([[100, 400], [500, 250]]);
});

it('aligns by what is seen of a rotated source, moves a group with its members and leaves a locked source', () => {
  const rotated = { ...color('r', 400, 400, 200, 100), transform: { x: 400, y: 400, width: 200, height: 100, rotation: 90 } };
  expect(alignSourceSelection([rotated], ['r'], 'left', canvas)[0]!.transform.x).toBeCloseTo(-50);
  const sources = [group('g', 100, 100, 100, 100, [color('x', 100, 100)]), color('l', 700, 700, 100, 100, { locked: true })];
  const [moved, locked] = alignSourceSelection(sources, ['g', 'l'], 'left', canvas);
  expect(moved!.transform.x).toBe(0);
  expect(moved!.children![0]!.transform.x).toBe(0);
  expect(locked).toBe(sources[1]);
});

it('puts equal gaps between three sources and leaves two alone', () => {
  const sources = [color('c', 900, 0), color('a', 100, 50), color('b', 250, 90, 200)];
  expect(at(distributeSourceSelection(sources, ['a', 'b', 'c'], 'horizontal'))).toEqual([[900, 0], [100, 50], [450, 90]]);
  expect(at(distributeSourceSelection(sources, ['a', 'b'], 'horizontal'))).toEqual(at(sources));
});

it('finds a place on the canvas for the rotate handle', () => {
  expect(rotateHandleSide({ x: 100, y: 100, width: 200, height: 100, rotation: 0 }, canvas, 50)).toBe('top');
  expect(rotateHandleSide({ x: 100, y: 20, width: 200, height: 100, rotation: 0 }, canvas, 50)).toBe('bottom');
  expect(rotateHandleSide({ x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }, canvas, 50)).toBe('inside');
  // Turned upside down, its top points down.
  expect(rotateHandleSide({ x: 100, y: 20, width: 200, height: 100, rotation: 180 }, canvas, 50)).toBe('top');
});
