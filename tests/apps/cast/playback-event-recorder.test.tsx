// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  video: {} as Record<string, unknown>, audio: {} as Record<string, unknown>, record: vi.fn(), skipped: null as ((src: string) => void) | null,
}));
vi.mock('@lumacast/canvas', () => ({ subscribeToSkippedVideos: (listener: (src: string) => void) => { state.skipped = listener; return () => { state.skipped = null; }; } }));
vi.mock('../../../apps/cast/renderer/contexts/observability-port', () => ({ useObservabilityPort: () => ({ record: state.record }) }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ useVideo: () => state.video, useAudio: () => state.audio }));

import { PlaybackEventRecorder } from '../../../apps/cast/renderer/features/playback/playback-event-recorder';

const clip = { src: 'clip.mp4', name: 'Clip' };
beforeEach(() => {
  state.record.mockClear();
  state.video = { currentVideoAsset: null, videoAssets: [clip], requestedPlay: false, failed: false };
  state.audio = { currentAudioAsset: null, isPlaying: false, failed: false };
});
afterEach(cleanup);

it('records what starts, stops, fails and plays again', () => {
  const view = render(<PlaybackEventRecorder />);
  const told = (kind: 'video' | 'audio', change: Record<string, unknown>) => {
    state.record.mockClear();
    Object.assign(state[kind], change);
    view.rerender(<PlaybackEventRecorder />);
    return state.record.mock.calls.map(([category, message, details]) => `${category}: ${message}, ${details.name}`);
  };
  expect(state.record).not.toHaveBeenCalled();
  expect(told('video', { currentVideoAsset: clip, requestedPlay: true })).toEqual(['playback: Video started, Clip']);
  expect(told('video', { currentVideoAsset: { name: 'Next' } })).toEqual(['playback: Video started, Next']);
  expect(told('video', { requestedPlay: false, failed: true })).toEqual(['playback: Video stopped, Next', 'playback: Video could not be played, Next']);
  expect(told('video', { failed: false })).toEqual(['playback: Video plays again, Next']);
  told('video', { failed: true });
  // Another file in its place says nothing about the broken one.
  expect(told('video', { failed: false, currentVideoAsset: clip })).toEqual([]);
  expect(told('audio', { currentAudioAsset: { name: 'Song' }, isPlaying: true })).toEqual(['playback: Audio started, Song']);
  act(() => state.skipped?.('clip.mp4'));
  expect(state.record).toHaveBeenLastCalledWith('playback', 'Video skipped a damaged part', { name: 'Clip' }, 'warn');
});
