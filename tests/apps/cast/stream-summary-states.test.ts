import { describe, expect, it } from 'vitest';
import { summarizeStreamActivity, type StreamActivity } from '../../../apps/cast/renderer/application/stream/stream-summary';

const idle: StreamActivity = {
  streamStatus: { state: 'stopped' }, streamUnhealthy: false,
  recording: { startedAt: null, pausedAt: null, finalizing: false }, replayBufferStartedAt: null,
};

describe('Stream status summary', () => {
  it('distinguishes initial connection, reconnect, healthy and unstable output', () => {
    expect(summarizeStreamActivity(idle)).toBeNull();
    expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'connecting' } }))
      .toEqual({ text: 'Connecting', tone: 'warning' });
    expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'connecting', reconnectAttempt: 1 } }))
      .toEqual({ text: 'Reconnecting', tone: 'warning' });
    expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'live' } }))
      .toEqual({ text: 'Live · stream healthy', tone: 'success' });
    for (const history of [{ droppedFrames: 1 }, { repeatedFrames: 1 }]) {
      expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'live', ...history } }))
        .toEqual({ text: 'Live', tone: 'success' });
    }
    expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'live' }, streamUnhealthy: true }))
      .toEqual({ text: 'Live · stream unstable', tone: 'warning' });
  });

  it('shows recording finalization and prioritizes failures alongside replay', () => {
    expect(summarizeStreamActivity({ ...idle, recording: { startedAt: 1, pausedAt: 2, finalizing: false } }))
      .toEqual({ text: 'Recording paused', tone: 'warning' });
    expect(summarizeStreamActivity({ ...idle, streamStatus: { state: 'error' },
      recording: { startedAt: 1, pausedAt: null, finalizing: true }, replayBufferStartedAt: 0 }))
      .toEqual({ text: 'Stream failed · Saving recording · Replay buffer on', tone: 'error' });
  });
});
