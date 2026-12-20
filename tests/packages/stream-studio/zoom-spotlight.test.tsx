// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { useStreaming } from '../../../packages/stream-studio/src/features/streaming/use-streaming';
import { ZoomDock } from '../../../packages/stream-studio/src/docks/zoom-dock';
import { ZoomChannelCard } from '../../../packages/stream-studio/src/features/channels/zoom-channel-card';

afterEach(cleanup);

it('updates and clears the warning without losing frame counts or reporting an output failure', async () => {
  let send!: (status: StreamRuntimeStatus) => void;
  const api = {
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    onStreamStatus(listener: typeof send) { send = listener; return () => undefined; },
  } as unknown as StreamAPI;
  const project = createDefaultProject('darwin');
  const setActionError = vi.fn();
  const { result } = renderHook(() => useStreaming({
    api, project, programCanvasRef: { current: null }, ensureMixer: vi.fn(), setActionError,
  }));
  const live = { state: 'live', outputId: 'zoom' } as const;
  await act(async () => { send({ ...live, droppedFrames: 7 }); });
  act(() => send({ ...live, zoomSpotlightWarning: 'Waiting for more participants.' }));
  expect(result.current.outputStatuses.zoom).toMatchObject({ ...live, droppedFrames: 7, zoomSpotlightWarning: 'Waiting for more participants.' });
  act(() => send(live));
  expect(result.current.outputStatuses.zoom).toMatchObject({ ...live, droppedFrames: 7 });
  expect(result.current.outputStatuses.zoom?.zoomSpotlightWarning).toBeUndefined();
  expect(setActionError).not.toHaveBeenCalled();
});

it('shows non-fatal spotlight feedback in the Cast channel and standalone Zoom dock while Stop stays available', async () => {
  const settings = createDefaultStreamServiceSettings();
  settings.zoom = { ...settings.zoom, selectedMeetingId: '123456789', topic: 'Test meeting' };
  const api = { platform: 'darwin', getZoomAccount: async () => null } as unknown as StreamAPI;
  const onStop = vi.fn();
  const warning = 'Waiting for more participants with video on to spotlight the program feed.';
  function surfaces(status: StreamRuntimeStatus) {
    const props = { api, settings, status, onChange: vi.fn() };
    return <>
      <ZoomChannelCard {...props} startedAt={null} now={0} outputActive onStop={onStop} onGoLive={vi.fn()} onOpenSettings={vi.fn()} />
      <ZoomDock {...props} onHide={vi.fn()} />
    </>;
  }
  const view = render(surfaces({ state: 'live', zoomSpotlightWarning: warning }));
  expect(await screen.findAllByText(warning)).toHaveLength(2);
  expect(screen.getAllByText('Live')).toHaveLength(2);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop Zoom' }));
  expect(onStop).toHaveBeenCalledOnce();
  view.rerender(surfaces({ state: 'live' }));
  expect(screen.queryByText(warning)).toBeNull();
  expect(screen.getByRole('button', { name: 'Stop Zoom' })).toBeTruthy();
});
