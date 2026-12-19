// @vitest-environment jsdom
import { cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_VIDEO_NODE_ID, type BindingValue, type RenderScene } from '@lumacast/composition';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { NdiOutputs, type NdiChannel } from '../../../apps/cast/renderer/features/playback/ndi-outputs';
import { useProgramOutput } from '../../../apps/cast/renderer/features/playback/use-program-output';

const bridge = vi.hoisted(() => ({
  publish: vi.fn(), current: true, overlays: [] as Array<{ overlayId: string; stackOrder: number; opacityMultiplier: number; overlay: { elements: Array<{ id: string }> } }>,
  program: null as RenderScene | null, preview: null as RenderScene | null, stage: null as RenderScene | null,
  config: null as ReturnType<typeof createDefaultNdiOutputConfigs> | null,
}));
const binding = { currentSlideText: 'program' } as unknown as BindingValue;
const previewBinding = { currentSlideText: 'preview' } as unknown as BindingValue;
const stageBinding = { currentSlideText: 'stage' } as unknown as BindingValue;
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdi: () => ({ state: { outputConfigs: bridge.config } }) }));
vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentOutputItemRef: bridge.current ? { type: 'presentation', id: 'deck' } : null, currentOutputPlaylistEntryId: 'entry' }),
}));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ liveSlide: bridge.current ? { id: 'slide' } : null }) }));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({ useProgramScene: () => bridge.program, useShowScene: () => bridge.preview }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ useProgramOverlayPlayback: () => ({ activeOverlays: bridge.overlays }) }));
vi.mock('../../../apps/cast/renderer/features/playback/use-stage-scene', () => ({
  useStageScene: () => bridge.stage, useProgramBindingValue: () => binding, useLiveBindingValue: () => previewBinding, useStageBindingValue: () => stageBinding,
}));
vi.mock('../../../apps/cast/renderer/features/playback/ndi-gpu-scene-publisher', () => ({ useNdiGpuScenePublisher: bridge.publish }));

function scene(id: string): RenderScene {
  return { slide: { id, background: { type: 'solid' } }, nodes: [
    { id: LAYER_VIDEO_NODE_ID, element: { opacity: 1 } },
    { id: 'overlay::2::text', element: { opacity: 0.8 } },
    { id: 'slide-text', element: { opacity: 1 } },
  ] } as unknown as RenderScene;
}
function channel(input: NdiChannel['input'], sender: NdiChannel['destination']['sender']): NdiChannel {
  return { id: sender, name: sender, input, destination: { kind: 'ndi', sender }, hiddenLayers: [], autoStart: false };
}
beforeEach(() => {
  vi.clearAllMocks();
  bridge.current = true;
  bridge.overlays = [];
  bridge.program = scene('program');
  bridge.preview = scene('preview');
  bridge.stage = scene('stage');
  bridge.config = createDefaultNdiOutputConfigs();
});
afterEach(cleanup);

describe('NDI scene routing', () => {
  it('applies overlay playback opacity without mutating the Program scene', () => {
    bridge.overlays = [{ overlayId: 'overlay', stackOrder: 2, opacityMultiplier: 0.5, overlay: { elements: [{ id: 'text' }] } }];
    bridge.config!.audience.withAlpha = true;
    const { result, rerender } = renderHook(useProgramOutput);
    expect(result.current.status).toBe('live');
    expect(result.current.background).toBe('transparent');
    expect(result.current.scene.nodes[1]?.element.opacity).toBeCloseTo(0.4);
    expect(bridge.program?.nodes[1]?.element.opacity).toBe(0.8);
    bridge.current = false;
    bridge.overlays = [];
    rerender();
    expect(result.current.status).toBe('idle');
    expect(result.current.scene).toBe(bridge.program);
  });

  it('publishes Program with selected layers removed and routes Preview and Stage separately', () => {
    const program = { ...channel('show-program', 'audience'), hiddenLayers: ['video', 'slide'] as const };
    render(<NdiOutputs channels={[program, channel('show-preview', 'aux-1'), channel('show-stage', 'stage')]} />);
    const calls = bridge.publish.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0]?.[0]).toBe('audience');
    expect(calls[0]?.[1]).toBe('program');
    expect((calls[0]?.[3] as RenderScene).nodes.map(({ id }) => id)).toEqual(['overlay::2::text']);
    expect((calls[0]?.[3] as RenderScene).slide.background).toBeNull();
    expect(calls[0]?.[4]).toBe(binding);
    expect(calls[0]?.[5]).toBe('entry:entry');
    expect(calls[1]).toEqual(['aux-1', 'stage', true, bridge.preview, previewBinding, null]);
    expect(calls[2]).toEqual(['stage', 'stage', true, bridge.stage, stageBinding, null]);
  });
});
