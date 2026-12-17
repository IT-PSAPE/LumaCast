import { describe, expect, it } from 'vitest';
import { channelRoute, toggleChannelMonitor, toggleChannelOutput } from '../../../../packages/stream-studio/src/audio/channel-route';

describe('channel route', () => {
  it('reads output and monitor from mute and monitoring', () => {
    expect(channelRoute({ muted: false })).toEqual({ output: true, monitor: false });
    expect(channelRoute({ muted: false, audioMonitoring: 'monitor-only' })).toEqual({ output: false, monitor: true });
    expect(channelRoute({ muted: false, audioMonitoring: 'monitor-and-output' })).toEqual({ output: true, monitor: true });
    expect(channelRoute({ muted: true, audioMonitoring: 'monitor-and-output' })).toEqual({ output: false, monitor: false });
  });

  it('takes a channel off Program without taking it out of the headphones', () => {
    expect(toggleChannelOutput({ muted: false, audioMonitoring: 'monitor-and-output' })).toEqual({ muted: false, audioMonitoring: 'monitor-only' });
    expect(toggleChannelOutput({ muted: false, audioMonitoring: 'monitor-only' })).toEqual({ muted: false, audioMonitoring: 'monitor-and-output' });
  });

  it('mutes a channel that goes nowhere, and restores what another mute control had silenced', () => {
    expect(toggleChannelOutput({ muted: false })).toEqual({ muted: true, audioMonitoring: 'off' });
    expect(toggleChannelOutput({ muted: true, audioMonitoring: 'monitor-and-output' })).toEqual({ muted: false, audioMonitoring: 'monitor-and-output' });
    expect(toggleChannelMonitor({ muted: false, audioMonitoring: 'monitor-only' })).toEqual({ muted: true, audioMonitoring: 'off' });
  });

  it('starts and stops monitoring without touching Program', () => {
    expect(toggleChannelMonitor({ muted: false })).toEqual({ muted: false, audioMonitoring: 'monitor-and-output' });
    expect(toggleChannelMonitor({ muted: false, audioMonitoring: 'monitor-and-output' })).toEqual({ muted: false, audioMonitoring: 'off' });
    expect(toggleChannelMonitor({ muted: true })).toEqual({ muted: false, audioMonitoring: 'monitor-only' });
  });
});
