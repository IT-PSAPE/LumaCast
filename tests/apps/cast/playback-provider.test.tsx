// @vitest-environment jsdom
import { type ReactNode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import {
  PlaybackProvider, useAudio, usePlayback, usePlaybackCommands, usePresentationLayers,
  usePresentationMediaLayer, usePresentationOverlayLayer, usePresentationRenderLayer,
  useProgramOverlayPlayback, usePresentationLayerActions, useStagePlayback, useVideo,
} from '../../../apps/cast/renderer/contexts/playback/playback-context';

const fixture = vi.hoisted(() => ({
  status: vi.fn(), record: vi.fn(), clearOutput: vi.fn(),
  mediaAssets: [] as MediaAsset[],
  mediaAssetsById: new Map<string, MediaAsset>(),
  overlaysById: new Map<string, Overlay>(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: fixture.status }),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentOutputItemRef: null, clearOutputItem: fixture.clearOutput }),
  useOutputArmVersion: () => 0,
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => fixture,
}));
vi.mock('../../../apps/cast/renderer/contexts/observability-port', () => ({
  useObservabilityPort: () => ({ record: fixture.record }),
}));
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: vi.fn(), removeNdiAudioElement: vi.fn(),
}));
vi.mock('@lumacast/canvas', () => ({
  getLayerVideoElement: () => null, subscribeToVideoPool: () => () => {}, retainVideoSource: vi.fn(),
  isLayerVideoBroken: () => false, retryLayerVideo: vi.fn(),
  areImagesSettled: () => true, whenImagesSettle: () => () => {},
}));

const image: MediaAsset = {
  id: 'image', name: 'Image', type: 'image', src: '/image', width: null, height: null,
  duration: null, codec: null, order: 0, createdAt: '', updatedAt: '',
};
const overlay: Overlay = {
  id: 'overlay', name: 'Overlay', slideId: 'slide', enabled: true, order: 0, elements: [],
  animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '',
};

beforeEach(() => {
  fixture.status.mockClear();
  fixture.record.mockClear();
  fixture.clearOutput.mockClear();
  fixture.mediaAssets = [image];
  fixture.mediaAssetsById = new Map([[image.id, image]]);
  fixture.overlaysById = new Map([[overlay.id, overlay]]);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Wrapper({ children }: { children: ReactNode }) {
  return <PlaybackProvider>{children}</PlaybackProvider>;
}

const hooks = {
  usePlayback, usePlaybackCommands, usePresentationLayers, usePresentationMediaLayer,
  usePresentationOverlayLayer, usePresentationRenderLayer, useProgramOverlayPlayback,
  usePresentationLayerActions, useAudio, useVideo, useStagePlayback,
};

describe('playback contexts', () => {
  it('publishes commands and narrow values for layers, stage and transports', () => {
    const { result } = renderHook(() => ({
      playback: usePlayback(), commands: usePlaybackCommands(), layers: usePresentationLayers(),
      media: usePresentationMediaLayer(), overlay: usePresentationOverlayLayer(),
      render: usePresentationRenderLayer(), program: useProgramOverlayPlayback(),
      actions: usePresentationLayerActions(), audio: useAudio(), video: useVideo(), stage: useStagePlayback(),
    }), { wrapper: Wrapper });
    expect(result.current.playback.audio).toBe(result.current.audio);
    expect(result.current.playback.video).toBe(result.current.video);
    expect(result.current.playback.layers).toBe(result.current.layers);
    expect(result.current.playback.stage).toBe(result.current.stage);
    const commands = result.current.commands;
    act(() => {
      commands.setMediaLayerAsset(image.id);
      commands.activateOverlay(overlay.id);
      commands.setCurrentStageId('stage');
    });
    expect(result.current.media.mediaLayerAsset).toBe(image);
    expect(result.current.render.mediaLayerAsset).toBe(image);
    expect(result.current.overlay.activeOverlayIds).toEqual(['overlay']);
    expect(result.current.program.activeOverlays[0].overlay).toBe(overlay);
    expect(result.current.stage.currentStageId).toBe('stage');
    expect(result.current.commands).toBe(commands);
    act(() => {
      commands.clearOverlay(overlay.id);
      commands.clearAllLayers();
      commands.setCurrentStageId(null);
    });
    expect(result.current.render.contentLayerVisible).toBe(false);
    expect(result.current.program.activeOverlays).toEqual([]);
    expect(result.current.stage.currentStageId).toBeNull();
    expect(fixture.clearOutput).toHaveBeenCalledOnce();
    act(() => result.current.actions.showContentLayer());
    expect(result.current.render.contentLayerVisible).toBe(true);
  });

  it.each(Object.entries(hooks))('%s requires the provider', (name, hook) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => hook())).toThrow(`${name} must be used within PlaybackProvider`);
  });
});
