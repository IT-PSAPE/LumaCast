import { expect, it, vi } from 'vitest';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { StreamOutput } from '../../../packages/stream-host/src/stream-output';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

function encoder() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill() { this.signalCode = 'SIGKILL'; return true; },
  });
}

it('restarts the encoder after a disconnect and discards chunks from the previous capture', async () => {
  vi.useFakeTimers();
  configureMediaEngine({ vendorDirectory: '/unused' });
  const first = encoder(), second = encoder();
  const spawnEncoder = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const send = vi.fn();
  const output = new StreamOutput(() => ({ isDestroyed: () => false, send }) as never,
    spawnEncoder as unknown as typeof spawn, { retryDelayMs: 10, retryJitter: 0 });
  try {
    const id = output.start('rtmp://example.com/live/key', {
      width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
      rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
    });
    const args = spawnEncoder.mock.calls[0]![1] as string[];
    const input = args.indexOf('-i');
    expect(args.slice(0, input)).toEqual(expect.arrayContaining([
      '-filter_threads', '2', '-probesize', '1048576', '-analyzeduration', '1000000', '-threads',
    ]));
    expect(args.slice(input, input + 2)).toEqual(['-i', 'pipe:0']);
    first.stderr.write('dup_fr');
    first.stderr.write('ames=14\ndrop_frames=3\nprogress=continue\n');
    expect(send).toHaveBeenCalledWith('stream:output-status', expect.objectContaining({ droppedFrames: 3, repeatedFrames: 14 }));
    first.exitCode = 1;
    first.emit('close');
    await vi.advanceTimersByTimeAsync(10);
    expect(spawnEncoder).toHaveBeenCalledTimes(2);
    await output.write(id, Buffer.from('stale'), 0);
    await output.write(id, Buffer.from('fresh'), 1);
    expect(second.stdin.read()?.toString()).toBe('fresh');
    second.stderr.write('dup_frames=4\ndup_frames=bogus\ndrop_frames=1\nprogress=continue\n');
    expect(send).toHaveBeenCalledWith('stream:output-status', expect.objectContaining({
      state: 'live', dataLoss: true, droppedFrames: 4, repeatedFrames: 18,
    }));
    expect(send).toHaveBeenCalledWith('stream:output-status', expect.objectContaining({
      state: 'connecting', captureGeneration: 1,
    }));
  } finally {
    output.killAll();
    vi.useRealTimers();
  }
});
