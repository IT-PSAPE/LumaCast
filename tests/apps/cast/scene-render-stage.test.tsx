// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderNode } from '@lumacast/composition';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { SceneNode, type SceneNodeInteractions } from '../../../apps/cast/renderer/rendering/scene-node';
import { SceneRenderStage, pinFixedViewportStagePixelRatio, publishCaptureSurface, viewportStyle } from '../../../apps/cast/renderer/rendering/scene-render-stage';
import { getCaptureSurface } from '../../../apps/cast/renderer/rendering/capture-surface-registry';
import { layerCanvas, mockLayer, nativeCanvas, resetKonva, stageControl } from './fixtures/rendering-konva';
import { renderingElement, renderingSlide } from './fixtures/rendering-scenes';

vi.mock('react-konva', async () => import('./fixtures/rendering-konva'));
vi.mock('@lumacast/canvas', async () => {
  const { createElement } = await import('react');
  return {
    ...await import('../../../packages/canvas/src/use-scene-stage-viewport'),
    SceneStageRoot: (await import('./fixtures/rendering-konva')).Stage,
    SceneSlideBackground: ({ ownerId }: { ownerId: string }) => createElement('span', null, 'background ' + ownerId),
    renderSceneNodeContent: (node: RenderNode, _surface: string, options: { hideText?: boolean }) =>
      createElement('span', null, node.id + (options.hideText ? ' editing' : '')),
  };
});

class Observer {
  static instances: Observer[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(public callback: ResizeObserverCallback) { Observer.instances.push(this); }
}
const callbacks = new Map<number, FrameRequestCallback>();
let frameId = 0;
beforeEach(() => {
  resetKonva();
  Observer.instances = [];
  callbacks.clear();
  frameId = 0;
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++frameId; callbacks.set(id, callback); return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON() {},
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('scene rendering surfaces', () => {
  it('renders visible nodes, reports viewport changes, and publishes and clears the capture canvas', () => {
    const scene = buildRenderScene(renderingSlide(), [
      renderingElement('visible', 'image', { src: 'photo', flipX: true }),
      renderingElement('hidden', 'image', { src: 'other', visible: false }),
    ]);
    const viewport = vi.fn();
    const drop = vi.fn();
    const dragOver = vi.fn();
    const props = { scene, onViewportChange: viewport, onDrop: drop, onDragOver: dragOver, ndiCaptureSource: 'audience' as const };
    const view = render(<SceneRenderStage {...props} fixedViewport={{ width: 800, height: 450 }} />);
    expect(view.getByText('background slide')).toBeTruthy();
    expect(view.getByText('visible')).toBeTruthy();
    expect(view.queryByText('hidden')).toBeNull();
    expect(view.getByText('visible').parentElement?.getAttribute('data-scale-x')).toBe('-1');
    expect(viewport).toHaveBeenLastCalledWith({
      viewportWidth: 800, viewportHeight: 450, sceneScale: 1, sceneOffsetX: 0, sceneOffsetY: 0, sceneWidth: 800, sceneHeight: 450,
    });
    expect(getCaptureSurface('audience')).toBe(nativeCanvas);
    expect(layerCanvas.setPixelRatio).toHaveBeenCalledOnce();
    expect(stageControl.batchDraw).toHaveBeenCalledOnce();
    expect(view.getByTestId('konva-stage').parentElement?.style.transform).toBe('scale(0.5)');
    fireEvent.drop(view.container.firstElementChild!);
    fireEvent.dragOver(view.container.firstElementChild!);
    expect(drop).toHaveBeenCalledOnce();
    expect(dragOver).toHaveBeenCalledOnce();
    const count = viewport.mock.calls.length;
    view.rerender(<SceneRenderStage {...props} fixedViewport={{ width: 800, height: 450 }} />);
    expect(viewport).toHaveBeenCalledTimes(count);
    act(() => { callbacks.forEach((callback) => callback(0)); });
    expect(stageControl.batchDraw).toHaveBeenCalledOnce();
    view.rerender(<SceneRenderStage {...props} fixedViewport={null} />);
    expect(viewport).toHaveBeenLastCalledWith(expect.objectContaining({
      viewportWidth: 400, viewportHeight: 300, sceneScale: 0.5, sceneOffsetY: 37.5,
    }));
    expect(view.getByTestId('konva-stage').parentElement?.style.transform).toBe('');
    view.unmount();
    expect(getCaptureSurface('audience')).toBeNull();
    expect(Observer.instances.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(true);
  });

  it('pins every layer only when needed and clears a missing capture surface', () => {
    const stage = stageControl as unknown as NonNullable<Parameters<typeof pinFixedViewportStagePixelRatio>[0]>;
    const secondCanvas = { getPixelRatio: () => 3, setPixelRatio: vi.fn() };
    stageControl.layers.push({ ...mockLayer, getCanvas: () => secondCanvas as unknown as typeof layerCanvas });
    pinFixedViewportStagePixelRatio(stage, null);
    expect(stageControl.batchDraw).not.toHaveBeenCalled();
    pinFixedViewportStagePixelRatio(stage, { width: 1920, height: 1080 });
    expect(secondCanvas.setPixelRatio).toHaveBeenCalledWith(1);
    expect(stageControl.batchDraw).toHaveBeenCalledOnce();
    publishCaptureSurface(null, null, 'stage');
    expect(getCaptureSurface('stage')).toBeNull();
    expect(viewportStyle(1, 20, 10)).toBeUndefined();
    expect(viewportStyle(0.25, 20, 10)).toEqual({ transform: 'scale(0.25)', transformOrigin: 'top left', width: 20, height: 10 });
  });

  it('routes selection, editing, drag and context-menu interactions to the node owner', () => {
    const scene = buildRenderScene(renderingSlide(), [
      renderingElement('editable', 'image', { src: 'a' }),
      renderingElement('locked', 'image', { src: 'b', locked: true }),
      renderingElement('hidden', 'image', { src: 'c', visible: false }),
    ]);
    const interactions: SceneNodeInteractions = {
      onSelect: vi.fn(), onDoubleClick: vi.fn(), onDragStart: vi.fn(), onDragMove: vi.fn(), onDragEnd: vi.fn(),
      onTransform: vi.fn(), onTransformEnd: vi.fn(), onContextMenu: vi.fn(), setNodeRef: vi.fn(),
    };
    const view = render(<>
      {scene.nodes.map((node) => <SceneNode key={node.id} node={node} surface="deck-editor" interactions={interactions} isBeingEdited={node.id === 'editable'} />)}
    </>);
    expect(view.queryByText('hidden editing')).toBeNull();
    const editable = view.getByText('editable editing').parentElement!;
    expect(editable.getAttribute('data-draggable')).toBe('false');
    expect(view.getByText('locked').parentElement?.getAttribute('data-listening')).toBe('false');
    fireEvent.click(editable, { button: 2 });
    expect(interactions.onSelect).not.toHaveBeenCalled();
    fireEvent.click(editable, { button: 0, ctrlKey: true });
    expect(interactions.onSelect).toHaveBeenCalledWith('editable', true);
    fireEvent.doubleClick(editable);
    expect(interactions.onDoubleClick).toHaveBeenCalledWith('editable');
    fireEvent.dragStart(editable);
    fireEvent.drag(editable);
    fireEvent.dragEnd(editable);
    expect(interactions.onDragStart).toHaveBeenCalledWith('editable', expect.any(Event));
    expect(interactions.onDragMove).toHaveBeenCalledWith('editable');
    expect(interactions.onDragEnd).toHaveBeenCalledOnce();
    expect(fireEvent.contextMenu(editable, { clientX: 42, clientY: 12 })).toBe(false);
    expect(interactions.onContextMenu).toHaveBeenCalledWith('editable', 42, 12);
    view.unmount();
    expect(interactions.setNodeRef).toHaveBeenCalledWith('editable', null);
  });
});
