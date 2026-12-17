import { describe, expect, it } from 'vitest';
import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import { summarizeStreamActivity, type StreamActivity } from '../../../../../../apps/cast/renderer/application/stream/stream-summary';

const idle: StreamActivity = {
  streamStatus: { state: 'stopped' } as StreamRuntimeStatus,
  streamUnhealthy: false,
  recording: { startedAt: null, pausedAt: null, finalizing: false },
  replayBufferStartedAt: null,
};

function summary(overrides: Partial<StreamActivity>) {
  return summarizeStreamActivity({ ...idle, ...overrides });
}

describe('summarizeStreamActivity', () => {
  it('says nothing while nothing runs', () => {
    expect(summary({})).toBeNull();
  });

  it('reports a healthy live stream and an unstable one', () => {
    expect(summary({ streamStatus: { state: 'live' } as StreamRuntimeStatus })).toEqual({ text: 'Live · stream healthy', tone: 'success' });
    expect(summary({ streamStatus: { state: 'live' } as StreamRuntimeStatus, streamUnhealthy: true })).toEqual({ text: 'Live · stream unstable', tone: 'warning' });
  });

  it('tells connecting from reconnecting, and reports failure', () => {
    expect(summary({ streamStatus: { state: 'connecting' } as StreamRuntimeStatus })).toEqual({ text: 'Connecting', tone: 'warning' });
    expect(summary({ streamStatus: { state: 'connecting', reconnectAttempt: 2 } as StreamRuntimeStatus })).toEqual({ text: 'Reconnecting', tone: 'warning' });
    expect(summary({ streamStatus: { state: 'error' } as StreamRuntimeStatus })).toEqual({ text: 'Stream failed', tone: 'error' });
  });

  it('reports recording, paused recording and saving', () => {
    expect(summary({ recording: { startedAt: 1, pausedAt: null, finalizing: false } })).toEqual({ text: 'Recording', tone: 'success' });
    expect(summary({ recording: { startedAt: 1, pausedAt: 2, finalizing: false } })).toEqual({ text: 'Recording paused', tone: 'warning' });
    expect(summary({ recording: { startedAt: 1, pausedAt: null, finalizing: true } })).toEqual({ text: 'Saving recording', tone: 'warning' });
  });

  it('reports the replay buffer', () => {
    expect(summary({ replayBufferStartedAt: 5 })).toEqual({ text: 'Replay buffer on', tone: 'success' });
  });

  it('joins what runs and lets the worst tone win, so a healthy recording never hides a failing stream', () => {
    expect(summary({
      streamStatus: { state: 'error' } as StreamRuntimeStatus,
      recording: { startedAt: 1, pausedAt: null, finalizing: false },
    })).toEqual({ text: 'Stream failed · Recording', tone: 'error' });
    expect(summary({
      streamStatus: { state: 'live' } as StreamRuntimeStatus,
      recording: { startedAt: 1, pausedAt: 2, finalizing: false },
    })).toEqual({ text: 'Live · stream healthy · Recording paused', tone: 'warning' });
  });
});
