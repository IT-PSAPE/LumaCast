import { describe, expect, it, vi } from 'vitest';
import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import type { SourceReport } from '@lumacast/stream-studio';
import { createOutputWatcher, createSourceWatcher, recordRecordingEvent } from '../../../apps/cast/renderer/application/stream/stream-events';

function watchYouTube() {
  const record = vi.fn();
  const watch = createOutputWatcher(record);
  return { record, told: (status: Omit<StreamRuntimeStatus, 'outputId'>) => {
    record.mockClear();
    watch({ youtube: { outputId: 'youtube', ...status } });
    return record.mock.calls.map(([category, message, details, level]) => {
      expect(category).toBe('stream');
      expect(details).toMatchObject({ output: 'YouTube' });
      return level ? `${level}: ${message}` : message;
    });
  } };
}

describe('stream events', () => {
  it('does not blame the connection when the encoder keeps failing', () => {
    const { told } = watchYouTube();
    told({ state: 'connecting' });
    told({ state: 'live' });
    expect(told({ state: 'connecting', reconnectAttempt: 2, captureGeneration: 1 })).toEqual([
      'warn: Stream was interrupted because its video encoder failed', 'warn: Video encoder restarted',
    ]);
    expect(told({ state: 'live' })).toEqual(['Stream reconnected']);
  });

  it('follows an output from its start over a lost connection to its end', () => {
    const { told } = watchYouTube();
    expect(told({ state: 'stopped' })).toEqual([]);
    expect(told({ state: 'connecting' })).toEqual(['Stream is connecting']);
    expect(told({ state: 'live' })).toEqual(['Stream is live']);
    expect(told({ state: 'live', bitrateKbps: 4000, droppedFrames: 2 })).toEqual([]);
    expect(told({ state: 'live', notSending: true })).toEqual(['warn: Stream is not sending']);
    expect(told({ state: 'live' })).toEqual(['Stream is sending again']);
    expect(told({ state: 'connecting', reconnectAttempt: 1 })).toEqual(['warn: Stream lost its connection and is reconnecting']);
    expect(told({ state: 'connecting', reconnectAttempt: 2, dataLoss: true })).toEqual(['warn: Part of the stream was lost']);
    expect(told({ state: 'live', dataLoss: true, captureGeneration: 1 })).toEqual(['warn: Video encoder restarted', 'Stream reconnected']);
    expect(told({ state: 'error', message: 'Refused' })).toEqual(['error: Stream failed']);
    // The operator already knows.
    expect(told({ state: 'stopped' })).toEqual([]);
    expect(told({ state: 'live', unconfirmed: true })).toEqual(['Stream is sending']);
    expect(told({ state: 'stopped' })).toEqual(['Stream stopped']);
  });

  it('tells when the quality goes down and comes back, and why', () => {
    const { told, record } = watchYouTube();
    told({ state: 'connecting' });
    told({ state: 'live' });
    expect(told({ state: 'live', reducedBitrateKbps: 3000, reducedFor: 'connection' })).toEqual(['warn: Stream quality lowered']);
    expect(record).toHaveBeenLastCalledWith('stream', 'Stream quality lowered', { output: 'YouTube', kbps: 3000, reason: 'The internet connection could not keep up' }, 'warn');
    expect(told({ state: 'live', reducedBitrateKbps: 3000 })).toEqual([]);
    // While it reconnects, a status says nothing about the quality.
    told({ state: 'connecting', reconnectAttempt: 1 });
    expect(told({ state: 'live', reducedBitrateKbps: 3000 })).toEqual(['Stream reconnected']);
    told({ state: 'connecting', reconnectAttempt: 1 });
    expect(told({ state: 'live', reducedBitrateKbps: 2000, reducedFor: 'computer' })).toEqual(['Stream reconnected', 'warn: Stream quality lowered']);
    expect(told({ state: 'live', reducedBitrateKbps: 2500 })).toEqual(['Stream quality raised']);
    expect(told({ state: 'live' })).toEqual(['Stream quality raised']);
    told({ state: 'live', reducedBitrateKbps: 3000 });
    expect(told({ state: 'stopped' })).toEqual(['Stream stopped']);
    told({ state: 'connecting' });
    expect(told({ state: 'live' })).toEqual(['Stream is live']);
  });

  it('tells once that a stream fell behind and once that it caught up', () => {
    const { told } = watchYouTube();
    told({ state: 'live' });
    expect(told({ state: 'live', behindMs: 5000 })).toEqual(['warn: Stream fell behind and is catching up']);
    expect(told({ state: 'live', behindMs: 9000 })).toEqual([]);
    told({ state: 'connecting', reconnectAttempt: 1 });
    expect(told({ state: 'live', behindMs: 12000 })).toEqual(['Stream reconnected']);
    expect(told({ state: 'live' })).toEqual(['Stream has caught up']);
  });

  it('does not claim a lost connection for an output that never had one', () => {
    const { told } = watchYouTube();
    told({ state: 'connecting' });
    expect(told({ state: 'connecting', reconnectAttempt: 1 })).toEqual(['warn: Stream could not connect and is trying again']);
    expect(told({ state: 'connecting', reconnectAttempt: 2 })).toEqual([]);
    expect(told({ state: 'live' })).toEqual(['Stream is live']);
  });

  it('keeps outputs apart', () => {
    const record = vi.fn();
    const watch = createOutputWatcher(record);
    const youtube: StreamRuntimeStatus = { state: 'live', outputId: 'youtube' };
    watch({ youtube });
    watch({ youtube, zoom: { state: 'connecting' } });
    expect(record.mock.calls.map(([, message, details]) => [message, details.output])).toEqual([['Stream is live', 'YouTube'], ['Stream is connecting', 'Zoom']]);
  });

  function watchCamera() {
    const record = vi.fn();
    const watch = createSourceWatcher(record);
    return (status: SourceReport['status']) => {
      record.mockClear();
      watch([{ id: 'cam', name: 'Camera', status }]);
      return record.mock.calls.map(([, message, details]) => `${message}: ${details.source}${details.reason ? `, ${details.reason}` : ''}`);
    };
  }

  it('tells a source that stops from one that could not start, and says once when it works', () => {
    const told = watchCamera();
    expect(told({ state: 'starting' })).toEqual([]);
    expect(told({ state: 'unavailable', message: 'Permission denied' })).toEqual(['Source could not start: Camera, Permission denied']);
    expect(told({ state: 'starting' })).toEqual([]);
    expect(told({ state: 'unavailable', message: 'Permission denied' })).toEqual([]);
    expect(told({ state: 'ready' })).toEqual(['Source works now: Camera']);
    expect(told({ state: 'unavailable', message: 'Capture ended.' })).toEqual(['Source stopped working: Camera, Capture ended.']);
    // Out of use, nobody knows.
    expect(told(null)).toEqual([]);
    expect(told({ state: 'starting' })).toEqual([]);
    expect(told({ state: 'ready' })).toEqual(['Source works again: Camera']);
    expect(told(null)).toEqual([]);
    expect(told({ state: 'unavailable', message: 'In use' })).toEqual(['Source could not start: Camera, In use']);
  });

  it('tells of a source without its sound, and not of one with nothing to show', () => {
    const told = watchCamera();
    expect(told({ state: 'unavailable', message: 'No media asset is configured.' })).toEqual([]);
    expect(told({ state: 'warning', message: 'No sound' })).toEqual(['Source works only in part: Camera, No sound']);
    expect(told({ state: 'warning', message: 'No sound' })).toEqual([]);
    expect(told({ state: 'ready' })).toEqual([]);
  });

  it('files recordings and replays under Recording', () => {
    const record = vi.fn();
    recordRecordingEvent(record, { output: 'recording', type: 'paused' });
    recordRecordingEvent(record, { output: 'recording', type: 'saved', file: 'a.mkv' });
    recordRecordingEvent(record, { output: 'replay', type: 'saved', file: 'b.mkv' });
    recordRecordingEvent(record, { output: 'recording', type: 'saved', file: 'c.mkv', partial: true });
    recordRecordingEvent(record, { output: 'replay', type: 'failed', error: 'Encoder lost' });
    recordRecordingEvent(record, { output: 'replay', type: 'save-failed', error: 'Disk full' });
    expect(record.mock.calls).toEqual([
      ['recording', 'Recording paused'], ['recording', 'Recording saved', { file: 'a.mkv' }],
      ['recording', 'Replay saved', { file: 'b.mkv' }], ['recording', 'Part of the recording was saved', { file: 'c.mkv' }, 'warn'],
      ['recording', 'Replay buffer failed', { reason: 'Encoder lost' }, 'error'], ['recording', 'Replay could not be saved', { reason: 'Disk full' }, 'error'],
    ]);
  });
});
