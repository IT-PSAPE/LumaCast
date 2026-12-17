import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { createDefaultStreamServiceSettings, type StreamAPI } from '@lumacast/stream-model';
import { useZoomChannel } from '../../../../packages/stream-studio/src/features/channels/use-zoom-channel';
import { ZoomChannelCard } from '../../../../packages/stream-studio/src/features/channels/zoom-channel-card';
import { ZoomDock } from '../../../../packages/stream-studio/src/docks/zoom-dock';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function setup() {
  const api = {
    platform: 'linux',
    getZoomAccount: vi.fn(), connectZoomAccount: vi.fn(), listZoomMeetings: vi.fn(),
  } as unknown as StreamAPI;
  const props = {
    api, settings: createDefaultStreamServiceSettings(), onChange: vi.fn(),
    status: { state: 'stopped' as const },
  };
  return { api, props };
}

describe('Zoom on Linux', () => {
  it('explains the limitation and prevents account and meeting actions', async () => {
    const { api, props } = setup();
    const { result } = renderHook(() => useZoomChannel(props));
    expect(result.current.unavailableReason).toBe('Zoom output is supported on Windows and macOS only.');
    expect(result.current.accountError).toBe(result.current.unavailableReason);
    expect(result.current.accountLoading).toBe(false);
    expect(result.current.meetingChangesLocked).toBe(true);
    expect(result.current.canManageMeetings).toBe(false);
    await act(async () => { await result.current.connectAccount(); await result.current.refreshMeetings(); });
    expect(api.getZoomAccount).not.toHaveBeenCalled();
    expect(api.connectZoomAccount).not.toHaveBeenCalled();
    expect(api.listZoomMeetings).not.toHaveBeenCalled();
  });

  it('shows the limitation in the channel card without a start or connect action', () => {
    const { props } = setup();
    render(<ZoomChannelCard {...props} outputActive={false} startedAt={null} now={0}
      onGoLive={vi.fn()} onStop={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('Zoom output is supported on Windows and macOS only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start Zoom' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });

  it('shows the same limitation in the Zoom dock', () => {
    const { props } = setup();
    render(<ZoomDock {...props} onHide={vi.fn()} />);
    expect(screen.getByText('Zoom unavailable')).toBeInTheDocument();
    expect(screen.getByText('Zoom output is supported on Windows and macOS only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Zoom' })).not.toBeInTheDocument();
  });
});
