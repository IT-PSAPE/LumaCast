// @vitest-environment jsdom
import { useState } from 'react';
import Konva from 'konva';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { SceneStage } from '../../../apps/cast/renderer/features/canvas/scene-stage';

type Drafts = Record<string, Partial<SlideElement>>;
const app = vi.hoisted(() => ({
  base: [] as SlideElement[],
  drafts: {} as Record<string, Partial<SlideElement>>,
  selected: [] as string[],
  interacting: false,
  commits: [] as unknown[],
  copies: [] as unknown[],
  render: () => {},
}));

vi.mock('../../../apps/cast/renderer/contexts/element/use-element-history', () => ({ hasClipboardContent: () => false }));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({
    baseElements: app.base,
    effectiveElements: app.base.map((element) => ({ ...element, ...app.drafts[element.id] })),
    selectedElementIds: app.selected,
    isCanvasInteracting: app.interacting,
    selectElement: (id: string | null) => { app.selected = id ? [id] : []; app.render(); },
    selectElements: (ids: string[]) => { app.selected = ids; app.render(); },
    toggleElementSelection: (id: string) => {
      app.selected = app.selected.includes(id) ? app.selected.filter((entry) => entry !== id) : [...app.selected, id];
      app.render();
    },
    clearSelection: () => { app.selected = []; app.render(); },
    setDraftElements: (update: (current: Drafts) => Drafts) => { app.drafts = update(app.drafts); app.render(); },
    setCanvasInteracting: (value: boolean) => { app.interacting = value; },
    commitElementUpdates: async (updates: ElementUpdateInput[]) => {
      app.commits.push(updates);
      app.base = app.base.map((element) => ({ ...element, ...updates.find((update) => update.id === element.id) }) as SlideElement);
      app.drafts = {};
      app.render();
    },
    duplicateSelection: async (ids: string[], offset: object) => { app.copies.push({ ids, offset }); },
  }),
}));

const picture = vi.hoisted(() => ({ current: null as HTMLImageElement | null }));
vi.mock('../../../packages/canvas/src/use-k-image', async (original) => ({
  ...await original<object>(),
  useKImage: (src: string | null) => src ? { status: 'loaded', resource: picture.current } : { status: 'idle' },
}));

const slide = { id: 'slide', width: 800, height: 600 };

function element(id: string, extra: Partial<SlideElement> = {}): SlideElement {
  return {
    id, slideId: 'slide', type: 'shape', x: 130, y: 110, width: 200, height: 100, rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    createdAt: '', updatedAt: '', payload: { fillColor: '#ffffff', borderColor: '#ffffff', borderWidth: 0, borderRadius: 0 }, ...extra,
  } as SlideElement;
}
const image = (payload: object = {}, extra: Partial<SlideElement> = {}) => element('image', {
  type: 'image', payload: { src: 'picture.png', ...payload } as SlideElement['payload'], ...extra,
});

function App() {
  const [, setVersion] = useState(0);
  app.render = () => setVersion((value) => value + 1);
  const scene = buildRenderScene(slide, app.base.map((entry) => ({ ...entry, ...app.drafts[entry.id] }) as SlideElement));
  return <SceneStage scene={scene} fixedViewport={{ width: 800, height: 600 }} />;
}

const stage = () => Konva.stages.at(-1)!;
const transformer = () => stage().findOne<Konva.Transformer>('Transformer')!;
/** Element nodes in stacking order; only those can be dragged. */
const nodes = () => stage().find<Konva.Group>('Group').filter((node) => node.draggable());
/** What the canvas shows for an element, whatever mix of attributes gets it there. */
const shown = (index = 0) => {
  const node = nodes()[index]!;
  const corners = [{ x: 0, y: 0 }, { x: node.width(), y: node.height() }].map((point) => node.getAbsoluteTransform().point(point));
  return {
    x: Math.min(corners[0]!.x, corners[1]!.x), y: Math.min(corners[0]!.y, corners[1]!.y),
    width: Math.abs(corners[1]!.x - corners[0]!.x), height: Math.abs(corners[1]!.y - corners[0]!.y),
  };
};
const near = (box: Record<string, number>) => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, expect.closeTo(value, 4)]));

type Keys = { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; detail?: number };
let at = { clientX: 0, clientY: 0 };
const press = (x: number, y: number, keys: Keys = {}) => {
  at = { clientX: x, clientY: y };
  fireEvent.mouseDown(stage().content, { ...at, ...keys, button: 0 });
};
const move = (x: number, y: number, keys: Keys = {}) => {
  at = { clientX: x, clientY: y };
  fireEvent.mouseMove(stage().content, { ...at, ...keys });
};
const release = async (keys: Keys = {}) => { await act(async () => { fireEvent.mouseUp(stage().content, { ...at, ...keys, button: 0 }); }); };
const frame = () => act(async () => { await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }); });
const key = async (type: 'keyDown' | 'keyUp', name: string, keys: Keys = {}) => {
  const allowed = fireEvent[type](document.body, { key: name, ...keys });
  await frame();
  return allowed;
};

async function show(elements: SlideElement[], selected: string[]) {
  Object.assign(app, { base: elements, drafts: {}, selected, interacting: false, commits: [], copies: [] });
  render(<App />);
  await waitFor(() => expect(transformer().nodes()).toHaveLength(selected.length));
  await frame();
}

beforeEach(() => {
  picture.current = document.createElement('img');
  Object.defineProperty(picture.current, 'naturalWidth', { value: 800 });
  Object.defineProperty(picture.current, 'naturalHeight', { value: 400 });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, name) => name in target ? target[name]
      : name === 'measureText' ? () => ({ width: 10 }) : name === 'getImageData' ? () => ({ data: [0, 0, 0, 0] }) : () => undefined,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  // jsdom paints nothing to hit, so find the handle or element by its place. Konva itself hits nothing during a transform.
  vi.spyOn(Konva.Stage.prototype, 'getIntersection').mockImplementation((point) => {
    if (transformer().isTransforming()) return null;
    const handle = stage().find<Konva.Rect>('._anchor').find((anchor) => {
      const place = anchor.getAbsolutePosition();
      return anchor.isVisible() && Math.hypot(place.x - point.x, place.y - point.y) < 6;
    });
    const inside = nodes().filter((node) => {
      const box = node.getClientRect();
      return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
    }).at(-1);
    return handle ?? inside?.findOne<Konva.Shape>((node: Konva.Node) => node instanceof Konva.Shape) ?? null;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('holds a move to one axis while Shift is held, also when the pointer rests', async () => {
  await show([element('a')], ['a']);
  press(150, 130);
  move(170, 135);
  move(205, 152);
  expect(shown()).toEqual(near({ x: 185, y: 132, width: 200, height: 100 }));
  await key('keyDown', 'Shift', { shiftKey: true });
  expect(shown()).toMatchObject({ x: 185, y: 110 });
  move(160, 190, { shiftKey: true });
  expect(shown()).toMatchObject({ x: 130, y: 170 });
  await key('keyUp', 'Shift');
  expect(shown()).toMatchObject({ x: 140, y: 170 });
  await release();
  expect(app.commits).toHaveLength(1);
  expect(app.base[0]).toMatchObject({ x: 140, y: 170 });
});

it('drops snapping while Alt is held', async () => {
  await show([element('a')], ['a']);
  press(150, 130);
  move(100, 160);
  move(25, 165);
  expect(shown()).toMatchObject({ x: 0, y: 145 });
  expect(await key('keyDown', 'Alt', { altKey: true })).toBe(false);
  expect(shown()).toMatchObject({ x: 5, y: 145 });
  await key('keyUp', 'Alt');
  expect(shown()).toMatchObject({ x: 0, y: 145 });
});

it('drags a copy of the whole selection and leaves the originals in place', async () => {
  await show([element('a'), element('b', { x: 420, y: 230 })], ['a', 'b']);
  press(150, 130);
  move(170, 135);
  move(205, 152);
  expect(shown(1)).toMatchObject({ x: 475, y: 252 });
  await key('keyDown', 'Control', { ctrlKey: true });
  expect(shown(0)).toMatchObject({ x: 130, y: 110 });
  expect(shown(1)).toMatchObject({ x: 420, y: 230 });
  expect(stage().find<Konva.Rect>('Rect').filter((rect) => rect.dash()?.length).map((rect) => rect.position()))
    .toEqual([{ x: 185, y: 132 }, { x: 475, y: 252 }]);
  await release({ ctrlKey: true });
  await frame();
  expect(app.copies).toEqual([{ ids: ['a', 'b'], offset: { x: 55, y: 22 } }]);
  expect(app.commits).toHaveLength(0);
  expect(app.drafts).toEqual({});
  expect(app.interacting).toBe(false);
});

it('puts a moved selection back on Escape without a commit or a changed selection', async () => {
  await show([element('a'), element('b', { x: 420, y: 230 })], ['a', 'b']);
  press(150, 130);
  move(170, 135);
  move(205, 152);
  await frame();
  await key('keyDown', 'Escape');
  expect([shown(0), shown(1)]).toMatchObject([{ x: 130, y: 110 }, { x: 420, y: 230 }]);
  move(300, 300);
  await release();
  await frame();
  expect([shown(0), shown(1)]).toMatchObject([{ x: 130, y: 110 }, { x: 420, y: 230 }]);
  expect(app).toMatchObject({ commits: [], drafts: {}, selected: ['a', 'b'], interacting: false });
});

it('keeps the ratio from a side while Shift is held', async () => {
  await show([element('a')], ['a']);
  press(330, 160);
  move(385, 170);
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 255, height: 100 }));
  await key('keyDown', 'Shift', { shiftKey: true });
  expect(shown()).toEqual(near({ x: 130, y: 96.25, width: 255, height: 127.5 }));
  move(396, 170, { shiftKey: true });
  expect(shown()).toEqual(near({ x: 130, y: 92.5, width: 270, height: 135 }));
  await key('keyUp', 'Shift');
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 270, height: 100 }));
  await release();
  expect(app.commits).toHaveLength(1);
});

it('keeps the ratio of a corner exact when it snaps', async () => {
  await show([element('a')], ['a']);
  press(330, 210);
  move(360, 225);
  move(396, 243);
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 270, height: 135 }));
});

it('resizes from the centre while Alt is held, from the original centre', async () => {
  await show([element('a')], ['a']);
  press(330, 160);
  move(350, 160);
  move(385, 160);
  await key('keyDown', 'Alt', { altKey: true });
  expect(shown()).toEqual(near({ x: 75, y: 110, width: 310, height: 100 }));
  await key('keyUp', 'Alt');
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 255, height: 100 }));
});

it('snaps the side under the pointer of a mirrored picture', async () => {
  await show([image({ flipX: true })], ['image']);
  press(330, 160);
  move(360, 160);
  move(395, 160);
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 270, height: 100 }));
});

it('does not build up errors over a long resize of several elements', async () => {
  await show([element('a'), element('b', { x: 420, y: 230, width: 90, height: 70 })], ['a', 'b']);
  press(510, 300);
  for (let step = 0; step < 40; step += 1) move(300 + step * 9, 230 + step * 6);
  move(511, 300);
  move(510, 300);
  expect(shown(0)).toEqual(near({ x: 130, y: 110, width: 200, height: 100 }));
  expect(shown(1)).toEqual(near({ x: 420, y: 230, width: 90, height: 70 }));
  move(550, 330);
  await release();
  expect(app.commits).toHaveLength(1);
});

it('puts a resized or turned element back on Escape', async () => {
  await show([element('a', { rotation: 30 })], ['a']);
  const handle = transformer().findOne<Konva.Rect>('.bottom-right')!.getAbsolutePosition();
  press(handle.x, handle.y);
  move(handle.x + 30, handle.y + 40);
  move(handle.x + 60, handle.y + 80);
  await frame();
  await key('keyDown', 'Escape');
  await release();
  await frame();
  expect(nodes()[0]!.getAttrs()).toMatchObject({ x: 130, y: 110, width: 200, height: 100, rotation: 30, scaleX: 1 });
  expect(app).toMatchObject({ commits: [], drafts: {}, selected: ['a'], interacting: false });
  const rotater = transformer().findOne<Konva.Rect>('.rotater')!.getAbsolutePosition();
  press(rotater.x, rotater.y);
  move(rotater.x + 40, rotater.y + 40);
  expect(nodes()[0]!.rotation()).not.toBeCloseTo(30);
  await key('keyDown', 'Escape');
  await release();
  expect(nodes()[0]!.rotation()).toBe(30);
});

it('turns in 15 degree steps from the moment Shift is held', async () => {
  await show([element('a')], ['a']);
  const rotater = transformer().findOne<Konva.Rect>('.rotater')!.getAbsolutePosition();
  press(rotater.x, rotater.y);
  move(rotater.x + 62, rotater.y + 10);
  const free = nodes()[0]!.rotation();
  await key('keyDown', 'Shift', { shiftKey: true });
  const steps = nodes()[0]!.rotation() / 15;
  expect(steps).toBeCloseTo(Math.round(free / 15));
  expect(free / 15).not.toBeCloseTo(steps);
  await key('keyUp', 'Shift');
  expect(nodes()[0]!.rotation()).toBeCloseTo(free);
});

it('switches between resizing and cropping in one drag, each from where it began', async () => {
  await show([image()], ['image']);
  press(330, 160);
  move(300, 160);
  move(280, 160);
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 150, height: 100 }));
  await key('keyDown', 'Control', { ctrlKey: true });
  expect(app.drafts.image).toMatchObject({ width: 150, payload: { crop: near({ x: 0, width: 0.75 }) } });
  await key('keyUp', 'Control');
  expect(app.drafts.image?.payload).not.toHaveProperty('crop');
  await key('keyDown', 'Control', { ctrlKey: true });
  await release({ ctrlKey: true });
  expect(app.commits).toHaveLength(1);
  expect(app.base[0]).toMatchObject({ ...near({ x: 130, width: 150 }), payload: { crop: near({ x: 0, y: 0, width: 0.75, height: 1 }) } });
});

it('shows the whole picture again on Ctrl with a double-click on a handle', async () => {
  await show([image({ crop: { x: 0.25, y: 0, width: 0.5, height: 1 }, cropFrame: { x: 0, y: 0, width: 1, height: 1 } }, { width: 100 })], ['image']);
  const doubleClick = async (keys: Keys) => {
    for (const detail of [1, 2]) { press(230, 160, { ...keys, detail }); await release({ ...keys, detail }); }
  };
  await doubleClick({});
  expect(app.base[0]).toMatchObject({ width: 100, payload: { crop: { x: 0.25 } } });
  await doubleClick({ ctrlKey: true });
  expect(app.commits.at(-1)).toMatchObject([{ payload: { crop: null } }]);
  expect(app.base[0]).toMatchObject({ ...near({ x: 80, y: 110, width: 200, height: 100 }), payload: { crop: null, cropFrame: null } });
});

it.each([['across', { flipX: true }], ['upside down', { flipY: true }]])('resizes and crops a picture mirrored %s from the handle under the pointer', async (_name, flip) => {
  await show([image(flip)], ['image']);
  press(330, 210);
  move(350, 220);
  move(370, 230);
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 240, height: 120 }));
  await release();
  expect(app.base[0]).toMatchObject({ ...near({ x: 130, y: 110, width: 240, height: 120 }), rotation: 0 });
  await frame();
  press(370, 230, { ctrlKey: true });
  move(310, 200, { ctrlKey: true });
  expect(shown()).toEqual(near({ x: 130, y: 110, width: 180, height: 90 }));
  await release({ ctrlKey: true });
  expect(app.base[0]).toMatchObject({ payload: { crop: near({
    x: 'flipX' in flip ? 0.25 : 0, y: 'flipY' in flip ? 0.25 : 0, width: 0.75, height: 0.75,
  }) } });
});

it('resizes a group with the same keys and puts it back on Escape', async () => {
  const group = element('group', { type: 'group', payload: { children: [element('child', { x: 20, y: 10, width: 100, height: 50 })] } as SlideElement['payload'] });
  await show([group], ['group']);
  const covered = () => nodes()[0]!.getClientRect();
  press(330, 160);
  move(350, 160);
  move(370, 160);
  expect(covered()).toMatchObject(near({ x: 130, y: 110, width: 240, height: 100 }));
  await key('keyDown', 'Shift', { shiftKey: true });
  expect(covered()).toMatchObject(near({ x: 130, y: 100, width: 240, height: 120 }));
  await key('keyDown', 'Escape', { shiftKey: true });
  await release();
  expect(covered()).toMatchObject(near({ x: 130, y: 110, width: 200, height: 100 }));
  expect(app).toMatchObject({ commits: [], drafts: {} });
  press(330, 160);
  move(350, 160);
  move(370, 160, { altKey: true });
  await release({ altKey: true });
  expect(app.commits).toHaveLength(1);
  expect(app.base[0]).toMatchObject({ ...near({ x: 90, y: 110, width: 280, height: 100 }),
    payload: { children: [near({ x: 28, y: 10, width: 140, height: 50 })] } });
});

it('turns a mirrored picture around its centre', async () => {
  await show([image({ flipX: true })], ['image']);
  const handle = transformer().findOne<Konva.Rect>('.rotater')!.getAbsolutePosition();
  const centre = { x: 230, y: 160 };
  const [x, y] = [handle.x - centre.x, handle.y - centre.y];
  const angle = 40 * Math.PI / 180;
  press(handle.x, handle.y);
  move(handle.x - 5, handle.y);
  move(centre.x + x * Math.cos(angle) - y * Math.sin(angle), centre.y + x * Math.sin(angle) + y * Math.cos(angle));
  await release();
  const { rotation, x: left, y: top, width, height } = app.base[0]!;
  expect({ rotation, width, height }).toEqual(near({ rotation: 40, width: 200, height: 100 }));
  expect(left + 100 * Math.cos(angle) - 50 * Math.sin(angle)).toBeCloseTo(centre.x);
  expect(top + 100 * Math.sin(angle) + 50 * Math.cos(angle)).toBeCloseTo(centre.y);
});
