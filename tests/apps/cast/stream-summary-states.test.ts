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
      .toEqual({ text: 'Not live yet · connecting', tone: 'warning' });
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

it('says on every page that a stream is not live yet, or no longer gets through, and whose it is when there are more', () => {
  const summary = (streamStatus: StreamActivity['streamStatus'], alsoLive?: StreamActivity['alsoLive']) => summarizeStreamActivity({ ...idle, streamStatus, alsoLive, named: alsoLive !== undefined });
  const waiting = { state: 'connecting', outputId: 'youtube', message: 'Sending video to YouTube' } as const;
  expect(summary(waiting)).toEqual({ text: 'Not live yet · connecting', tone: 'warning' });
  expect(summary(waiting, { state: 'live', outputId: 'zoom' })).toEqual({ text: 'YouTube: not live yet · connecting · Zoom live', tone: 'warning' });
  expect(summary({ state: 'connecting', outputId: 'zoom' }, { state: 'live', outputId: 'youtube', unconfirmed: true })?.text).toBe('Zoom: not live yet · connecting · YouTube sending');
  expect(summary({ state: 'live', unconfirmed: true })?.text).toBe('Sending · stream healthy');
  expect(summary({ state: 'live', behindMs: 12_000 })).toEqual({ text: 'Live · catching up', tone: 'warning' });
  expect(summary({ state: 'live', notSending: true })).toEqual({ text: 'Live · not sending', tone: 'error' });
});
