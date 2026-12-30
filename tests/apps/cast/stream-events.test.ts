import { describe, expect, it, vi } from 'vitest';
import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import { createOutputWatcher, createSourceWatcher, recordRecordingEvent } from '../../../apps/cast/renderer/application/stream/stream-events';

function watchYouTube() {
  const record = vi.fn();
  const watch = createOutputWatcher(record);
  return { watch, told: (status: Omit<StreamRuntimeStatus, 'outputId'>) => {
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
    expect(told({ state: 'live', dataLoss: true, captureGeneration: 1 })).toEqual(['Stream reconnected', 'warn: Video encoder restarted']);
    expect(told({ state: 'error', message: 'Refused' })).toEqual(['error: Stream failed']);
    // The operator already knows.
    expect(told({ state: 'stopped' })).toEqual([]);
    expect(told({ state: 'live', unconfirmed: true })).toEqual(['Stream is sending']);
    expect(told({ state: 'stopped' })).toEqual(['Stream stopped']);
  });

  it('tells when the quality goes down and comes back', () => {
    const { told } = watchYouTube();
    told({ state: 'live' });
    expect(told({ state: 'live', reducedBitrateKbps: 3000 })).toEqual(['warn: Stream quality lowered']);
    expect(told({ state: 'live', reducedBitrateKbps: 3000 })).toEqual([]);
    expect(told({ state: 'live', reducedBitrateKbps: 2000 })).toEqual(['warn: Stream quality lowered']);
    expect(told({ state: 'live', reducedBitrateKbps: 2500 })).toEqual(['Stream quality raised']);
    expect(told({ state: 'live' })).toEqual(['Stream quality raised']);
    told({ state: 'live', reducedBitrateKbps: 3000 });
    expect(told({ state: 'stopped' })).toEqual(['Stream stopped']);
  });

  it('keeps outputs apart', () => {
    const record = vi.fn();
    const watch = createOutputWatcher(record);
    const youtube: StreamRuntimeStatus = { state: 'live', outputId: 'youtube' };
    watch({ youtube });
    watch({ youtube, zoom: { state: 'connecting' } });
    expect(record.mock.calls.map(([, message, details]) => [message, details.output])).toEqual([['Stream is live', 'YouTube'], ['Stream is connecting', 'Zoom']]);
  });

  it('tells when a source loses its picture and when it is back, but not that one has nothing to show', () => {
    const record = vi.fn();
    const watch = createSourceWatcher(record);
    const name = (id: string) => ({ cam: 'Camera' })[id];
    watch({ cam: { state: 'starting' }, empty: { state: 'unavailable', message: 'No media asset is configured.' } }, name);
    watch({ cam: { state: 'ready' } }, name);
    expect(record).not.toHaveBeenCalled();
    watch({ cam: { state: 'unavailable', message: 'No live video signal is available.' } }, name);
    expect(record).toHaveBeenLastCalledWith('stream', 'Source stopped working', { source: 'Camera', reason: 'No live video signal is available.' }, 'warn');
    watch({ cam: { state: 'starting' } }, name);
    watch({ cam: { state: 'unavailable' } }, name);
    watch({ cam: { state: 'ready' } }, name);
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenLastCalledWith('stream', 'Source works again', { source: 'Camera' });
  });

  it('files recordings and replays under Recording', () => {
    const record = vi.fn();
    recordRecordingEvent(record, { output: 'recording', type: 'paused' });
    recordRecordingEvent(record, { output: 'recording', type: 'saved', file: 'a.mkv' });
    recordRecordingEvent(record, { output: 'replay', type: 'saved', file: 'b.mkv' });
    recordRecordingEvent(record, { output: 'replay', type: 'failed', error: 'Disk full' });
    expect(record.mock.calls).toEqual([
      ['recording', 'Recording paused'], ['recording', 'Recording saved', { file: 'a.mkv' }],
      ['recording', 'Replay saved', { file: 'b.mkv' }], ['recording', 'Replay buffer failed', { reason: 'Disk full' }, 'error'],
    ]);
  });
});
