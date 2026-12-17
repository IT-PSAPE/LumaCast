import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregateSceneAudioLevel, SceneThumbnail } from '../../../../packages/stream-studio/src/docks/scene-thumbnail';
import type { StreamProject, StreamScene, StreamSource } from '@lumacast/stream-model';

vi.mock('../../../../packages/stream-studio/src/canvas/canvas-composition', () => ({
  CanvasComposition: () => <span data-testid="composition-mounted" />,
}));

function source(id: string, overrides: Partial<StreamSource> = {}): StreamSource {
  return {
    id,
    name: id,
    kind: 'microphone',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 10, height: 10 },
    ...overrides,
  };
}

function scene(id: string, sources: StreamSource[]): StreamScene {
  return { id, name: id, sources };
}

function project(scenes: StreamScene[]): StreamProject {
  return { scenes } as StreamProject;
}

afterEach(() => vi.unstubAllGlobals());

describe('aggregateSceneAudioLevel', () => {
  it('combines visible source activity across groups and referenced scenes', () => {
    const target = scene('target', [source('nested-mic')]);
    const owner = scene('owner', [
      source('group', { kind: 'group', children: [source('mic-a'), source('hidden-mic', { visible: false })] }),
      source('reference', { kind: 'scene', referencedSceneId: target.id }),
    ]);

    expect(aggregateSceneAudioLevel(project([owner, target]), owner, {
      'mic-a': { left: 0.4, right: 0.1 },
      'nested-mic': { left: 0, right: 0.3 },
      'hidden-mic': { left: 1, right: 1 },
      unrelated: { left: 1, right: 1 },
    })).toBeCloseTo(0.5);
  });

  it('caps combined activity at full scale', () => {
    const sceneWithTwoSources = scene('scene', [source('mic-a'), source('mic-b')]);
    expect(aggregateSceneAudioLevel(project([sceneWithTwoSources]), sceneWithTwoSources, { 'mic-a': { left: 0.9, right: 0.9 }, 'mic-b': { left: 0.9, right: 0.9 } })).toBe(1);
  });
});

describe('SceneThumbnail', () => {
  it('reports visibility without recreating its observer for same-scene project or meter updates', () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    let observerCount = 0;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
        observerCount += 1;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return []; }
    });
    const target = scene('scene', [source('mic')]);
    const onVisibilityChange = vi.fn();
    const nextVisibilityChange = vi.fn();

    const view = render(<SceneThumbnail
      project={project([target])}
      scene={target}
      videoElements={new Map()}
      imageElements={new Map()}
      meterLevels={{}}
      onVisibilityChange={onVisibilityChange}
    />);

    expect(screen.getByText('Preview')).toBeInTheDocument();
    expect(screen.queryByTestId('composition-mounted')).toBeNull();

    const updatedScene = scene('scene', [source('mic')]);
    view.rerender(<SceneThumbnail
      project={project([updatedScene])}
      scene={updatedScene}
      videoElements={new Map()}
      imageElements={new Map()}
      meterLevels={{ mic: { left: 0.5, right: 0.5 } }}
      onVisibilityChange={nextVisibilityChange}
    />);
    expect(observerCount).toBe(1);

    act(() => observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(nextVisibilityChange).toHaveBeenCalledWith('scene', true);
    expect(onVisibilityChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('composition-mounted')).toBeInTheDocument();
    expect(screen.queryByText('Preview')).toBeNull();

    view.unmount();
    expect(nextVisibilityChange).toHaveBeenLastCalledWith('scene', false);
  });

  it('reports only changes, so an off-screen copy of a scene never takes back what a visible one reported', () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { observerCallback = callback; }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() { return []; }
    });
    const target = scene('scene', [source('camera', { kind: 'camera' })]);
    const onVisibilityChange = vi.fn();
    const view = render(<SceneThumbnail project={project([target])} scene={target} videoElements={new Map()} imageElements={new Map()} onVisibilityChange={onVisibilityChange} />);

    act(() => observerCallback?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver));
    view.unmount();
    expect(onVisibilityChange).not.toHaveBeenCalled();
  });
});
