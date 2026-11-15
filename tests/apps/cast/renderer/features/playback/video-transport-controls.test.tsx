import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  videoState: {
    currentVideoAsset: { id: 'video-1', name: 'Intro.mp4' } as { id: string; name: string } | null,
    currentTime: 12,
    duration: 60,
    isPlaying: false,
    loopEnabled: false,
    muted: false,
    volume: 1,
  },
  playNext: vi.fn(),
  playPrevious: vi.fn(),
  seekTo: vi.fn(),
  setVolume: vi.fn(),
  toggleLoop: vi.fn(),
  toggleMuted: vi.fn(),
  togglePlayback: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useVideo: () => ({
    ...mocks.videoState,
    playNext: mocks.playNext,
    playPrevious: mocks.playPrevious,
    seekTo: mocks.seekTo,
    setVolume: mocks.setVolume,
    toggleLoop: mocks.toggleLoop,
    toggleMuted: mocks.toggleMuted,
    togglePlayback: mocks.togglePlayback,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/features/playback/video-filmstrip-track', () => ({
  VideoFilmstripTrack: () => null,
}));

import { VideoTransportControls } from '../../../../../../apps/cast/renderer/features/playback/video-transport-controls';

beforeEach(() => {
  mocks.videoState.currentVideoAsset = { id: 'video-1', name: 'Intro.mp4' };
  mocks.videoState.currentTime = 12;
  mocks.videoState.duration = 60;
  mocks.videoState.isPlaying = false;
  mocks.videoState.loopEnabled = false;
  mocks.videoState.muted = false;
  mocks.videoState.volume = 1;
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('VideoTransportControls loop toggle', () => {
  it('keeps a stable accessible name and exposes the pressed state', () => {
    const { rerender } = render(<VideoTransportControls />);
    let loop = screen.getByRole('button', { name: 'Loop video' });
    expect(loop).toHaveAttribute('aria-pressed', 'false');
    expect(loop).toHaveAttribute('title', 'Loop off — click to repeat');

    mocks.videoState.loopEnabled = true;
    rerender(<VideoTransportControls />);

    loop = screen.getByRole('button', { name: 'Loop video' });
    expect(loop).toHaveAttribute('aria-pressed', 'true');
    expect(loop).toHaveAttribute('title', 'Loop on — click to stop at end');
  });
});
