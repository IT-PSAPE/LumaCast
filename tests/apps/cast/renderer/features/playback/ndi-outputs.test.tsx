import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { NdiChannel } from '../../../../../../apps/cast/renderer/features/playback/ndi-outputs';
import { NdiOutputs } from '../../../../../../apps/cast/renderer/features/playback/ndi-outputs';

const mocks = vi.hoisted(() => ({
  programScene: { slide: { id: 'slide', background: null }, nodes: [{ id: 'title' }, { id: 'overlay::1::logo' }] },
  previewScene: { slide: { id: 'next' }, nodes: [] },
  stageScene: { slide: { id: 'stage' }, nodes: [] },
  programBindingValue: { currentSlideText: 'program' },
  stageBindingValue: { currentSlideText: 'stage' },
  publish: vi.fn(),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentOutputPlaylistEntryId: 'playlist-entry-1', currentOutputItemRef: { type: 'presentation', id: 'item-1' } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({ useShowScene: () => mocks.previewScene }));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({ useNdi: vi.fn(), useNdiOutputStatus: vi.fn() }));
vi.mock('../../../../../../apps/cast/renderer/features/playback/ndi-gpu-scene-publisher', () => ({
  useNdiGpuScenePublisher: mocks.publish,
}));
vi.mock('../../../../../../apps/cast/renderer/features/playback/use-stage-scene', () => ({
  useStageScene: () => mocks.stageScene,
  useProgramBindingValue: () => mocks.programBindingValue,
  useStageBindingValue: () => mocks.stageBindingValue,
}));
vi.mock('../../../../../../apps/cast/renderer/features/playback/use-program-output', () => ({
  useProgramOutput: () => ({ scene: mocks.programScene }),
}));
beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

function channel(sender: NdiChannel['destination']['sender'], input: NdiChannel['input'], hiddenLayers: NdiChannel['hiddenLayers'] = []): NdiChannel {
  return { id: sender, name: sender, input, hiddenLayers, destination: { kind: 'ndi', sender }, autoStart: false };
}

describe('NdiOutputs', () => {
  it('publishes each channel with its own feed and binding, and only Program with the take scope', () => {
    render(<NdiOutputs channels={[channel('audience', 'show-program'), channel('stage', 'show-stage'), channel('aux-1', 'show-preview')]} />);
    expect(mocks.publish.mock.calls).toEqual([
      ['audience', 'program', true, mocks.programScene, mocks.programBindingValue, 'entry:playlist-entry-1'],
      ['stage', 'stage', true, mocks.stageScene, mocks.stageBindingValue, null],
      ['aux-1', 'stage', true, mocks.previewScene, mocks.programBindingValue, null],
    ]);
  });

  it('leaves out the layers a channel hides, for that channel only', () => {
    render(<NdiOutputs channels={[channel('audience', 'show-program'), channel('aux-1', 'show-program', ['overlays'])]} />);
    const nodesSentTo = Object.fromEntries(mocks.publish.mock.calls.map(([name, , , scene]) => [name, scene.nodes.map(({ id }: { id: string }) => id)]));
    expect(nodesSentTo).toEqual({ audience: ['title', 'overlay::1::logo'], 'aux-1': ['title'] });
  });

  it('can send Program over the Stage sender', () => {
    render(<NdiOutputs channels={[channel('stage', 'show-program')]} />);
    expect(mocks.publish).toHaveBeenCalledWith('stage', 'program', true, mocks.programScene, mocks.programBindingValue, 'entry:playlist-entry-1');
  });
});
