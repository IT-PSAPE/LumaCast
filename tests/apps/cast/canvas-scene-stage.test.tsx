// @vitest-environment jsdom
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderScene, SlideElement } from '@lumacast/composition';
import { SceneStage } from '../../../apps/cast/renderer/features/canvas/scene-stage';

const state = vi.hoisted(() => ({
  elements: [] as SlideElement[],
  selected: [] as string[],
  canPaste: false,
  selectElement: vi.fn(),
  selectElements: vi.fn(),
  toggleElementSelection: vi.fn(),
  clearSelection: vi.fn(),
  setDraftElements: vi.fn(),
  commitElementUpdates: vi.fn(async () => undefined),
  setCanvasInteracting: vi.fn(),
  reorderElements: vi.fn(async () => undefined),
  copySelection: vi.fn(),
  cutSelection: vi.fn(async () => undefined),
  pasteSelection: vi.fn(async () => undefined),
  duplicateSelection: vi.fn(async () => undefined),
  deleteSelected: vi.fn(async () => 1),
  nudgeSelection: vi.fn(async () => undefined),
  groupSelection: vi.fn(async () => undefined),
  ungroupSelection: vi.fn(async () => undefined),
  alignSelection: vi.fn(async () => undefined),
  distributeSelection: vi.fn(async () => undefined),
}));

// The scene editor reads geometry from Konva nodes. This stand-in exposes
// the same geometry operations for exercising drag and transform gestures.
class TestSceneNode {
  private attrs: Record<string, number>;
  constructor(element: SlideElement) {
    this.attrs = { x: element.x, y: element.y, width: element.width, height: element.height,
      rotation: element.rotation, scaleX: 1, scaleY: 1 };
  }
  x() { return this.attrs.x; }
  y() { return this.attrs.y; }
  width() { return this.attrs.width; }
  height() { return this.attrs.height; }
  rotation() { return this.attrs.rotation; }
  scaleX() { return this.attrs.scaleX; }
  scaleY() { return this.attrs.scaleY; }
  getTransform() {
    const { x, y, scaleX, scaleY } = this.attrs;
    return { getMatrix: () => [scaleX, 0, 0, scaleY, x, y],
      point: (point: { x: number; y: number }) => ({ x: x + point.x * scaleX, y: y + point.y * scaleY }) };
  }
  _transformedRect(rect: { x: number; y: number; width: number; height: number }) {
    return { ...rect, x: this.x(), y: this.y() };
  }
  position(position: { x: number; y: number }) { this.setAttrs(position); }
  setAttrs(attrs: Record<string, number>) { Object.assign(this.attrs, attrs); }
}

vi.mock('../../../apps/cast/renderer/contexts/element/use-element-history', () => ({
  hasClipboardContent: () => state.canPaste,
}));

vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', async () => {
  const { useState } = await import('react');
  return { useElements: () => {
    const [selected, setSelected] = useState(state.selected);
    return {
    effectiveElements: state.elements, baseElements: state.elements, selectedElementIds: selected,
    selectElement: (id: string | null) => { state.selectElement(id); setSelected(id ? [id] : []); },
    selectElements: (ids: string[]) => { state.selectElements(ids); setSelected(ids); },
    toggleElementSelection: (id: string) => {
      state.toggleElementSelection(id);
      setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    },
    clearSelection: () => { state.clearSelection(); setSelected([]); },
    setDraftElements: state.setDraftElements, commitElementUpdates: state.commitElementUpdates,
    setCanvasInteracting: state.setCanvasInteracting, reorderElements: state.reorderElements,
    copySelection: state.copySelection, cutSelection: state.cutSelection, pasteSelection: state.pasteSelection,
    duplicateSelection: state.duplicateSelection, deleteSelected: state.deleteSelected,
    nudgeSelection: state.nudgeSelection, groupSelection: state.groupSelection,
    ungroupSelection: state.ungroupSelection, alignSelection: state.alignSelection,
    distributeSelection: state.distributeSelection,
    };
  } };
});

// Konva's canvas has no DOM in jsdom. Keep the scene editor and menu real
// while exposing node interactions through accessible buttons.
vi.mock('react-konva', () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Stage = ({ children, ref, onMouseDown, onMouseMove, onMouseUp }: {
    children?: ReactNode; ref?: Ref<unknown>;
    onMouseDown: (event: object) => void; onMouseMove: () => void; onMouseUp: () => void;
  }) => {
    const point = useRef({ x: 0, y: 0 });
    const stage = useMemo(() => ({
      getPointerPosition: () => point.current,
      getStage() { return this; },
      getClassName: () => 'Stage',
      hasName: () => false,
    }), []);
    useImperativeHandle(ref, () => stage);
    const start = (shiftKey: boolean) => {
      point.current = { x: 5, y: 5 };
      onMouseDown({ target: stage, evt: { button: 0, shiftKey } });
    };
    return <div>
      <button onClick={() => start(false)}>Start selection box</button>
      <button onClick={() => start(true)}>Extend selection box</button>
      <button onClick={() => { point.current = { x: 145, y: 60 }; onMouseMove(); }}>Move selection box</button>
      <button onClick={onMouseUp}>Finish selection box</button>
      {children}
    </div>;
  };
  const Transformer = ({ boundBoxFunc, rotationSnaps }: {
    boundBoxFunc: (old: object, next: object) => object; rotationSnaps: number[];
  }) => {
    const [result, setResult] = useState('');
    const old = { x: 0, y: 0, width: 50, height: 40 };
    return <>
      <button onClick={() => setResult(JSON.stringify(boundBoxFunc(old, { ...old, width: 15 })))}>Narrow candidate</button>
      <button onClick={() => setResult(JSON.stringify(boundBoxFunc(old, { ...old, height: 15 })))}>Short candidate</button>
      <button onClick={() => setResult(JSON.stringify(boundBoxFunc(old, { ...old, width: -20 })))}>Flipped candidate</button>
      <output data-testid="transform-result">{result}</output>
      <output data-testid="rotation-snaps">{rotationSnaps.join(',')}</output>
    </>;
  };
  return { Stage, Layer: Container, Group: Container,
    Line: () => <div data-testid="alignment-guide" />, Rect: () => <div data-testid="selection-box" />, Transformer };
});
vi.mock('../../../apps/cast/renderer/rendering/scene-node', () => ({
  SceneNode: ({ node, interactions }: { node: { id: string; element: SlideElement }; interactions: {
    onSelect: (id: string, toggle: boolean) => void;
    onDoubleClick: (id: string) => void;
    onContextMenu: (id: string, x: number, y: number) => void;
    setNodeRef: (id: string, node: unknown) => void;
    onDragStart: (id: string) => void;
    onDragMove: (id: string) => void;
    onDragEnd: () => void;
    onTransform: () => void;
    onTransformEnd: () => void;
  } }) => {
    const geometry = useMemo(() => new TestSceneNode(node.element), [node.element]);
    useLayoutEffect(() => {
      interactions.setNodeRef(node.id, geometry);
      return () => interactions.setNodeRef(node.id, null);
    }, [geometry, interactions, node.id]);
    return <div>
    <button onClick={(event) => interactions.onSelect(node.id, event.shiftKey)}
      onDoubleClick={() => interactions.onDoubleClick(node.id)}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        interactions.onContextMenu(node.id, event.clientX, event.clientY);
      }}>{node.id}</button>
    <button onClick={() => interactions.onDragStart(node.id)}>Start drag {node.id}</button>
    <button onClick={() => { geometry.position({ x: 2, y: 11 }); interactions.onDragMove(node.id); }}>Move {node.id}</button>
    <button onClick={() => interactions.onDragEnd()}>Finish drag {node.id}</button>
    <button onClick={() => { geometry.setAttrs({ scaleX: 2, scaleY: 1.5 }); interactions.onTransform(); }}>Resize {node.id}</button>
    <button onClick={() => interactions.onTransformEnd()}>Finish resize {node.id}</button>
    </div>;
  },
}));

function item(id: string, index: number): SlideElement {
  return {
    id, slideId: 'slide', type: 'text', x: index * 30, y: 10, width: 100, height: 40,
    rotation: 0, opacity: 1, zIndex: index, layer: 'content', createdAt: '', updatedAt: '',
    payload: { text: id, fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left' },
  };
}

function scene(): RenderScene {
  return {
    width: 800, height: 600,
    slide: { id: 'slide', kind: 'presentation', backgroundSource: 'local', presentationId: null, lyricId: null,
      presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
      width: 800, height: 600, notes: '', order: 0, createdAt: '', updatedAt: '' },
    nodes: state.elements.map((element) => ({
      id: element.id, element, visual: { visible: true } as RenderScene['nodes'][number]['visual'], isVideo: false,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.elements = [item('A', 0), item('B', 1), item('C', 2)];
  state.selected = ['B'];
  state.canPaste = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openMenu(id?: string) {
  const { container } = render(<SceneStage scene={scene()} />);
  if (id) fireEvent.contextMenu(screen.getByRole('button', { name: id }), { clientX: 40, clientY: 50 });
  else fireEvent.contextMenu(container.firstElementChild!, { clientX: 40, clientY: 50 });
  await screen.findByRole('menuitem', { name: 'Bring to front' });
}

describe('editable scene stage', () => {
  it('reuses equal fixed viewports and publishes changes to viewport and drop callbacks', async () => {
    const sceneData = scene();
    const change = vi.fn();
    const firstDrop = vi.fn();
    const secondDrop = vi.fn();
    const view = render(<SceneStage scene={sceneData} fixedViewport={{ width: 400, height: 300 }}
      onViewportChange={change} onDrop={firstDrop} />);
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    view.rerender(<SceneStage scene={sceneData} fixedViewport={{ width: 400, height: 300 }}
      onViewportChange={change} onDrop={firstDrop} />);
    expect(change).toHaveBeenCalledTimes(1);
    view.rerender(<SceneStage scene={sceneData} fixedViewport={{ width: 500, height: 300 }}
      onViewportChange={change} onDrop={secondDrop} />);
    await waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    fireEvent.drop(view.container.firstElementChild!);
    expect(firstDrop).not.toHaveBeenCalled();
    expect(secondDrop).toHaveBeenCalledOnce();
    view.rerender(<SceneStage scene={sceneData} onViewportChange={change} onDrop={secondDrop} />);
    await waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    view.rerender(<SceneStage scene={sceneData} fixedViewport={null} onViewportChange={change} onDrop={secondDrop} />);
    expect(change).toHaveBeenCalledTimes(3);
  }, 30000);

  it('snaps a drag, draws guides, commits geometry and clears interaction after a failed save', async () => {
    state.commitElementUpdates.mockRejectedValueOnce(new Error('save failed'));
    render(<SceneStage scene={scene()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start drag B' }));
    expect(state.setCanvasInteracting).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Move B' }));
    expect(screen.getAllByTestId('alignment-guide').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Finish drag B' }));
    await waitFor(() => expect(state.setCanvasInteracting).toHaveBeenLastCalledWith(false));
    expect(state.commitElementUpdates).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'B', x: 0, y: 10, width: 100, height: 40 }),
    ]);
    expect(screen.queryByTestId('alignment-guide')).toBeNull();
  }, 30000);

  it('bakes a text resize into the committed element geometry', async () => {
    render(<SceneStage scene={scene()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resize B' }));
    expect(state.setCanvasInteracting).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Finish resize B' }));
    await waitFor(() => expect(state.commitElementUpdates).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'B', x: 30, y: 10, width: 200, height: 60 }),
    ]));
    expect(state.setCanvasInteracting).toHaveBeenLastCalledWith(false);
  }, 30000);

  it('enforces the transformer minimum in both dimensions while allowing flipped bounds', () => {
    render(<SceneStage scene={scene()} />);
    const result = screen.getByTestId('transform-result');
    fireEvent.click(screen.getByRole('button', { name: 'Narrow candidate' }));
    expect(JSON.parse(result.textContent!)).toEqual({ x: 0, y: 0, width: 50, height: 40 });
    fireEvent.click(screen.getByRole('button', { name: 'Short candidate' }));
    expect(JSON.parse(result.textContent!)).toEqual({ x: 0, y: 0, width: 50, height: 40 });
    fireEvent.click(screen.getByRole('button', { name: 'Flipped candidate' }));
    expect(JSON.parse(result.textContent!)).toEqual({ x: 0, y: 0, width: -20, height: 40 });
  });

  it('draws and completes additive and replacement selection boxes, excluding locked elements', () => {
    state.elements[2] = { ...state.elements[2], payload: { ...state.elements[2].payload, locked: true } };
    state.selected = ['C'];
    render(<SceneStage scene={scene()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Extend selection box' }));
    expect(state.clearSelection).not.toHaveBeenCalled();
    expect(screen.getByTestId('selection-box')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move selection box' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish selection box' }));
    expect(state.selectElements).toHaveBeenLastCalledWith(['C', 'A', 'B']);
    expect(screen.queryByTestId('selection-box')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start selection box' }));
    expect(state.clearSelection).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Move selection box' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish selection box' }));
    expect(state.selectElements).toHaveBeenLastCalledWith(['A', 'B']);
  }, 30000);

  it('enables rotation snapping while Shift is held and removes it on release', () => {
    render(<SceneStage scene={scene()} />);
    const snaps = screen.getByTestId('rotation-snaps');
    expect(snaps.textContent).toBe('');
    fireEvent.keyDown(window, { key: 'Shift' });
    expect(snaps.textContent?.split(',')).toHaveLength(24);
    fireEvent.keyUp(window, { key: 'Shift' });
    expect(snaps.textContent).toBe('');
  });

  it('publishes viewport geometry and selects nodes through the editor', async () => {
    const change = vi.fn();
    render(<SceneStage scene={scene()} fixedViewport={{ width: 400, height: 300 }} onViewportChange={change} />);
    await waitFor(() => expect(change).toHaveBeenCalledWith(expect.objectContaining({
      viewportWidth: 400, viewportHeight: 300, sceneScale: 0.5, sceneWidth: 800, sceneHeight: 600,
    })));
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(state.selectElement).toHaveBeenCalledWith('A');
    fireEvent.click(screen.getByRole('button', { name: 'C' }), { shiftKey: true });
    expect(state.toggleElementSelection).toHaveBeenCalledWith('C');
  });

  it('opens the text editor on double-click and commits its rich text', async () => {
    render(<SceneStage scene={scene()} />);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'A' }));
    expect(state.selectElement).toHaveBeenCalledWith('A');
    const editor = await screen.findByRole('textbox', { name: 'Slide text' });
    await waitFor(() => expect(document.activeElement).toBe(editor));
    editor.innerHTML = '<div class="rt-block">Updated</div>';
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(state.commitElementUpdates).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'A', payload: expect.objectContaining({ text: 'Updated' }) }),
    ]));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Slide text' })).toBeNull());
  });

  it('selects the right-clicked node and reorders the selection to front', async () => {
    await openMenu('A');
    expect(state.selectElement).toHaveBeenCalledWith('A');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bring to front' }));
    expect(state.reorderElements).toHaveBeenCalledWith(['B', 'C', 'A']);
  });

  it.each([
    ['Bring forward', ['A', 'C', 'B']],
    ['Send backward', ['B', 'A', 'C']],
    ['Send to back', ['B', 'A', 'C']],
  ])('reorders selected elements with %s', async (label, order) => {
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(state.reorderElements).toHaveBeenCalledWith(order);
  });

  it('offers grouping, alignment and distribution for a multi-selection', async () => {
    state.selected = ['A', 'B', 'C'];
    await openMenu('A');
    expect(state.selectElement).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitem', { name: 'Group' }).getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Group' }));
    expect(state.groupSelection).toHaveBeenCalledOnce();
  });

  it.each([
    ['Copy', 'copySelection'], ['Cut', 'cutSelection'], ['Paste', 'pasteSelection'],
    ['Duplicate', 'duplicateSelection'], ['Delete', 'deleteSelected'],
  ] as const)('runs %s from the context menu', async (label, action) => {
    state.canPaste = true;
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(state[action]).toHaveBeenCalledOnce();
  });

  it.each([
    ['Bring forward', ['B', 'A', 'C']],
    ['Send backward', ['A', 'C', 'B']],
  ] as const)('moves disjoint selected elements one step with %s', async (label, order) => {
    state.selected = ['A', 'C'];
    await openMenu('A');
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(state.reorderElements).toHaveBeenCalledWith(order);
  });

  it('aligns a single selection to the slide and distributes a multiple selection', async () => {
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Align' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Left' }));
    expect(state.alignSelection).toHaveBeenCalledWith('left', 'slide');
    cleanup();
    state.selected = ['A', 'B', 'C'];
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Distribute' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Vertically' }));
    expect(state.distributeSelection).toHaveBeenCalledWith('vertical');
  }, 30000);

  it.each([
    ['Center', 'centerX'], ['Right', 'right'], ['Top', 'top'], ['Middle', 'centerY'], ['Bottom', 'bottom'],
  ] as const)('aligns multiple selected elements using %s', async (label, alignment) => {
    state.selected = ['A', 'B'];
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Align' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: label }));
    expect(state.alignSelection).toHaveBeenCalledWith(alignment, 'selection');
  }, 30000);

  it('distributes horizontally and recovers from a failed reorder', async () => {
    state.selected = ['A', 'B', 'C'];
    state.reorderElements.mockRejectedValueOnce(new Error('reorder failed'));
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bring to front' }));
    expect(state.reorderElements).toHaveBeenCalledOnce();
    cleanup();
    await openMenu('B');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Distribute' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Horizontally' }));
    expect(state.distributeSelection).toHaveBeenCalledWith('horizontal');
  }, 30000);

  it('ungroups a selected group', async () => {
    state.elements = [{ ...item('Group', 0), type: 'group', payload: { children: [] } }];
    state.selected = ['Group'];
    await openMenu('Group');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ungroup' }));
    expect(state.ungroupSelection).toHaveBeenCalledOnce();
  });

  it('disables selection actions on empty canvas and dismisses the menu', async () => {
    state.selected = [];
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'Copy' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('menuitem', { name: 'Delete' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bring to front' }));
    expect(state.reorderElements).not.toHaveBeenCalled();
    cleanup();
    await openMenu();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});
