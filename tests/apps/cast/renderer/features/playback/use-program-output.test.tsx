import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderScene } from '@lumacast/composition';
import { useProgramOutput } from '../../../../../../apps/cast/renderer/features/playback/use-program-output';

function buildOverlayRenderNodeId(overlayId: string, stackOrder: number, elementId: string): string {
  return `${overlayId}::${stackOrder}::${elementId}`;
}

const mocks = vi.hoisted(() => {
  // Every shape node in this scene has the same payload flags, visual flags and timestamps; only the values below vary.
  const shapeNode = (renderId: string, element: {
    id: string;
    slideId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    zIndex: number;
    fillColor: string;
  }) => ({
    id: renderId,
    element: {
      id: element.id,
      slideId: element.slideId,
      type: 'shape',
      x: element.x,
      y: element.y,
      width: element.width,
      height: element.height,
      rotation: 0,
      opacity: element.opacity,
      zIndex: element.zIndex,
      layer: 'content',
      payload: {
        fillEnabled: true,
        fillColor: element.fillColor,
        strokeEnabled: false,
        locked: false,
        visible: true,
        flipX: false,
        flipY: false,
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never,
    visual: { visible: true, locked: false, flipX: false, flipY: false } as never,
    isVideo: false,
  });

  const programScene: RenderScene = {
    slide: { background: null } as never,
    width: 1920,
    height: 1080,
    nodes: [
      shapeNode(buildOverlayRenderNodeId('overlay-1', 0, 'overlay-node-1'), {
        id: 'overlay-node-1',
        slideId: 'overlay-slide',
        x: 0,
        y: 0,
        width: 300,
        height: 180,
        opacity: 0.8,
        zIndex: 10,
        fillColor: '#FFFFFF',
      }),
      shapeNode(buildOverlayRenderNodeId('overlay-2', 1, 'overlay-node-1'), {
        id: 'overlay-node-1',
        slideId: 'overlay-slide',
        x: 10,
        y: 10,
        width: 300,
        height: 180,
        opacity: 0.6,
        zIndex: 11,
        fillColor: '#FF0000',
      }),
      shapeNode('content-node-1', {
        id: 'overlay-node-1',
        slideId: 'slide-1',
        x: 20,
        y: 30,
        width: 400,
        height: 200,
        opacity: 0.9,
        zIndex: 0,
        fillColor: '#00FF00',
      }),
    ],
  };

  const overlayRecord = (id: string, name: string, order: number) => ({
    id,
    slideId: 'overlay-slide',
    name,
    enabled: true,
    order,
    elements: [{ id: 'overlay-node-1' } as never],
    animation: { kind: 'dissolve', durationMs: 400, autoClearDurationMs: null },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  function buildActiveOverlays() {
    return [
      {
        overlayId: 'overlay-1',
        overlay: overlayRecord('overlay-1', 'Overlay 1', 0) as never,
        opacityMultiplier: 0.5,
        name: 'Overlay 1',
        state: 'entering',
        startedAt: 0,
        remainingAutoClearMs: null,
        stackOrder: 0,
      },
      {
        overlayId: 'overlay-2',
        overlay: overlayRecord('overlay-2', 'Overlay 2', 1) as never,
        opacityMultiplier: 0.25,
        name: 'Overlay 2',
        state: 'exiting',
        startedAt: 50,
        remainingAutoClearMs: null,
        stackOrder: 1,
      },
    ];
  }

  return {
    outputConfigs: { audience: { withAlpha: false } },
    currentOutputItemRef: { id: 'item-1', type: 'presentation' },
    liveSlide: { id: 'slide-1' },
    programScene,
    activeOverlays: buildActiveOverlays(),
    buildActiveOverlays,
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({
    state: {
      outputConfigs: mocks.outputConfigs,
    },
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentOutputItemRef: mocks.currentOutputItemRef,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({
    liveSlide: mocks.liveSlide,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useProgramScene: () => mocks.programScene,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useProgramOverlayPlayback: () => ({
    activeOverlays: mocks.activeOverlays,
  }),
}));

describe('useProgramOutput overlay opacity', () => {
  beforeEach(() => {
    mocks.activeOverlays = mocks.buildActiveOverlays();
  });

  afterEach(() => {
    cleanup();
  });

  it('applies the overlay opacity multiplier on the program output path without touching unrelated nodes', () => {
    const { result } = renderHook(() => useProgramOutput());

    expect(result.current.scene.nodes[0]?.element.opacity).toBeCloseTo(0.4);
    expect(result.current.scene.nodes[1]?.element.opacity).toBeCloseTo(0.15);
    expect(result.current.scene.nodes[2]?.element.opacity).toBe(0.9);
  });

  it('keeps stacked overlay instances isolated even when they reuse the same bare element id', () => {
    const { result } = renderHook(() => useProgramOutput());

    expect(result.current.scene.nodes.slice(0, 2).map((node) => node.element.opacity)).toEqual([0.4, 0.15]);
  });

  it('applies exiting overlay opacity only to the exiting overlay-scoped node', () => {
    const { result } = renderHook(() => useProgramOutput());

    expect(
      result.current.scene.nodes.find(
        (node) => node.id === buildOverlayRenderNodeId('overlay-2', 1, 'overlay-node-1'),
      )?.element.opacity,
    ).toBeCloseTo(0.15);
  });

  it('recomputes the program scene when timed overlay opacity changes without changing the base program scene', () => {
    const { result, rerender } = renderHook(() => useProgramOutput());
    const initialScene = result.current.scene;

    mocks.activeOverlays = [
      {
        ...mocks.activeOverlays[0]!,
        opacityMultiplier: 0.25,
      },
      mocks.activeOverlays[1]!,
    ];

    rerender();

    expect(result.current.scene).not.toBe(initialScene);
    expect(result.current.scene.nodes[0]?.element.opacity).toBeCloseTo(0.2);
    expect(mocks.programScene.nodes[0]?.element.opacity).toBe(0.8);
  });
});
