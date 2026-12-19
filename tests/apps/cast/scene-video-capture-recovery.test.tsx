// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RenderScene, ResolvedMediaState } from '@lumacast/composition';
import { ProgramVideoBoundary } from '../../../apps/cast/renderer/features/playback/program-video-boundary';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { renderingElement, renderingSlide } from './fixtures/rendering-scenes';

const fixture = vi.hoisted(() => ({
  media: null as ResolvedMediaState | null,
  scene: null as RenderScene | null,
  workbench: { workbenchMode: 'item-editor', programMode: 'all', programSingleSurface: 'program' },
  leases: [] as {
    connected: () => void;
    disconnected: () => void;
    setMonitorEnabled: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock('@lumacast/canvas', async () => ({
  ...await import('../../../packages/canvas/src/scene-video-options'),
  ...await import('../../../packages/canvas/src/video-claim-keys'),
  ...await import('../../../packages/canvas/src/scene-video-resources'),
  useKVideo: () => fixture.media,
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useProgramScene: () => fixture.scene,
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: fixture.workbench }),
}));
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  retainNdiAudioElement: (_video: HTMLVideoElement, callbacks: {
    onCaptureConnected: () => void; onCaptureDisconnected: () => void;
  }) => {
    const lease = {
      connected: callbacks.onCaptureConnected,
      disconnected: callbacks.onCaptureDisconnected,
      setMonitorEnabled: vi.fn(),
      isCaptureConnected: () => false,
      release: vi.fn(() => callbacks.onCaptureDisconnected()),
    };
    fixture.leases.push(lease);
    return lease;
  },
}));

function decoder() {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    play: { value: vi.fn(async () => {}) },
    pause: { value: vi.fn() },
    readyState: { value: 1 },
  });
  return video;
}

afterEach(() => {
  cleanup();
  fixture.leases.length = 0;
  fixture.media = null;
  fixture.scene = null;
  fixture.workbench.workbenchMode = 'item-editor';
});

it('restores native muting on capture loss and ignores callbacks from released leases', () => {
  const first = decoder();
  const second = decoder();
  fixture.scene = buildRenderScene(renderingSlide('slide'), [
    renderingElement('video', 'video', { src: 'clip', autoplay: false, loop: false, muted: false, playbackRate: 1 }),
  ]);
  fixture.media = { status: 'loaded', resource: first };
  const view = render(<ProgramVideoBoundary><span>Program</span></ProgramVideoBoundary>);
  const original = fixture.leases[0];
  expect(first.muted).toBe(true);
  expect(original.setMonitorEnabled).toHaveBeenCalledWith(false);
  act(() => original.connected());
  expect(first.muted).toBe(false);
  act(() => original.disconnected());
  expect(first.muted).toBe(true);
  act(() => original.connected());
  expect(first.muted).toBe(false);

  fixture.media = { status: 'loaded', resource: second };
  view.rerender(<ProgramVideoBoundary><span>Program</span></ProgramVideoBoundary>);
  expect(original.release).toHaveBeenCalledOnce();
  expect(second.muted).toBe(true);
  const replacement = fixture.leases[1];
  act(() => replacement.connected());
  expect(second.muted).toBe(false);
  act(() => {
    original.connected();
    original.disconnected();
  });
  expect(second.muted).toBe(false);

  fixture.workbench.workbenchMode = 'show';
  view.rerender(<ProgramVideoBoundary><span>Program</span></ProgramVideoBoundary>);
  expect(replacement.setMonitorEnabled).toHaveBeenLastCalledWith(true);
  act(() => replacement.disconnected());
  expect(second.muted).toBe(false);
  view.unmount();
  expect(replacement.release).toHaveBeenCalledOnce();
});
