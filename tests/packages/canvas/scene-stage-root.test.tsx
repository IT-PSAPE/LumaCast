// @vitest-environment jsdom
import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type Konva from 'konva';
import { Layer, Text } from 'react-konva';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BindingProvider, SceneStageRoot, SceneVideoResourcesContext, useBinding, type BindingValue } from '@lumacast/canvas';

const binding = (currentSlideText: string): BindingValue => ({
  currentSlideText, nextSlideText: null, slideNotes: null, stageMessage: null, timerReadings: {},
});
const Unrelated = createContext(0);
const resources = (surface: 'show' | 'list') => ({ surface, getVideo: () => undefined });

beforeEach(() => {
  const context: unknown = new Proxy({}, {
    get: (_target, key) => (key === 'canvas' ? document.createElement('canvas') : () => ({ width: 0, data: [0, 0, 0, 0] })),
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

let draws = 0;
let stage: Konva.Stage | null = null;
function Bound() {
  draws += 1;
  useContext(SceneVideoResourcesContext);
  return <Text text={useBinding().currentSlideText ?? ''} />;
}
const content = <Layer><Bound /></Layer>;
const root = <SceneStageRoot ref={(next) => { stage = next; }} surface="list" width={160} height={90}>{content}</SceneStageRoot>;
const texts = () => stage!.find('Text').map((node) => (node as Konva.Text).text());

it('passes the contexts scene nodes read, and draws nothing again for any other', () => {
  draws = 0;
  const view = (text: BindingValue, unrelated: number, surface: 'show' | 'list' = 'show') => (
    <Unrelated.Provider value={unrelated}>
      <SceneVideoResourcesContext.Provider value={resources(surface)}>
        <BindingProvider value={text}>{root}</BindingProvider>
      </SceneVideoResourcesContext.Provider>
    </Unrelated.Provider>
  );
  const first = binding('Verse');
  const { rerender } = render(view(first, 0));
  expect(texts()).toEqual(['Verse']);
  const drawn = draws;
  // Another context, and the videos of another surface.
  rerender(view(first, 1));
  rerender(view(first, 2));
  expect(draws).toBe(drawn);
  rerender(view(binding('Chorus'), 2));
  expect(texts()).toEqual(['Chorus']);
  const beforeOwn = draws;
  rerender(view(binding('Chorus'), 2, 'list'));
  expect(draws).toBeGreaterThan(beforeOwn);
});

it('has its layers ready for the parent, follows its size, and lets go of the stage', () => {
  const layers: number[] = [];
  function Parent({ width }: { width: number }) {
    const ref = useRef<Konva.Stage | null>(null);
    useLayoutEffect(() => { layers.push(ref.current?.getLayers().length ?? -1); });
    stage = ref.current;
    return <SceneStageRoot ref={(next) => { ref.current = next; stage = next ?? stage; }} surface="show" width={width} height={90}>{content}</SceneStageRoot>;
  }
  const { rerender, unmount } = render(<Parent width={160} />);
  rerender(<Parent width={320} />);
  expect(layers).toEqual([1, 1]);
  const shown = stage!;
  expect(shown.width()).toBe(320);
  const destroy = vi.spyOn(shown, 'destroy');
  act(() => unmount());
  expect(destroy).toHaveBeenCalledOnce();
  expect(shown.getLayers()).toHaveLength(0);
});

it('forwards every context the canvas package has', () => {
  const files = import.meta.glob('../../../packages/canvas/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });
  const contexts = Object.values(files as Record<string, string>).flatMap((source) => source.match(/const \w+(?= = createContext)/g) ?? []);
  // A scene node that reads one missing from SceneStageRoot would get its default value without any error.
  expect(contexts.sort()).toEqual(['const BindingContext', 'const SceneVideoResourcesContext', 'const SceneVideoSilenceContext']);
});
