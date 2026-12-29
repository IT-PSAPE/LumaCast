import { expect, it, vi } from 'vitest';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { STREAM_SOUND_FILTER, StreamOutput } from '../../../packages/stream-host/src/stream-output';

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
      '-filter_threads', '2', '-probesize', '1048576', '-analyzeduration', '100000', '-threads',
    ]));
    expect(args.slice(input, input + 2)).toEqual(['-i', 'pipe:0']);
    // Without the first, sound crackles; without the second, a dead connection goes unnoticed for minutes.
    expect(args[args.indexOf('-af') + 1]).toBe(STREAM_SOUND_FILTER);
    expect(args[args.indexOf('-rw_timeout') + 1]).toBe('8000000');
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

const SETTINGS = {
  width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr' as const, encoder: 'libopenh264' as const, encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

/** An output whose service decides when it is live, as for YouTube, with a new encoder for each start. */
function external(options = {}) {
  vi.useFakeTimers();
  configureMediaEngine({ vendorDirectory: '/unused' });
  const encoders: ReturnType<typeof encoder>[] = [];
  const spawnEncoder = vi.fn((_engine: string, _args: string[]) => { encoders.push(encoder()); return encoders.at(-1)!; });
  const send = vi.fn();
  const onConnection = vi.fn();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const output = new StreamOutput(() => ({ isDestroyed: () => false, send }) as never,
    spawnEncoder as unknown as typeof spawn, { retryDelayMs: 1000, retryJitter: 0, ...options });
  const id = output.start('rtmps://a.rtmps.youtube.com:443/live2/abcd-efgh-secret', SETTINGS, 'youtube', 'external', onConnection);
  let bytes = 0;
  return {
    output, id, encoders, onConnection, log,
    last: () => send.mock.lastCall![1] as Record<string, unknown>,
    argument: (name: string) => { const args = spawnEncoder.mock.lastCall![1]; return args[args.indexOf(name) + 1]; },
    /** Sends for a while at a rate, reporting twice a second. */
    sending: async (seconds: number, kbps: number) => {
      for (let step = 0; step < seconds * 2; step += 1) {
        bytes += kbps * 1000 / 8 / 2;
        encoders.at(-1)!.stderr.write(`total_size=${bytes}\nprogress=continue\n`);
        await vi.advanceTimersByTimeAsync(500);
      }
    },
    breaks: (reason = '') => { const child = encoders.at(-1)!; child.stderr.write(reason); child.exitCode = 1; child.emit('close', 1, null); },
    done: () => { output.killAll(); log.mockRestore(); vi.useRealTimers(); },
  };
}

it('starts again with what the connection can carry, then smaller, and at full quality once it has been fine', async () => {
  const run = external();
  try {
    await run.sending(12, 3000);
    run.output.reportStatus(run.id, { state: 'live' });
    run.output.restart(run.id, 0, true);
    expect(run.last()).toMatchObject({ state: 'connecting', reconnectAttempt: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(run.encoders).toHaveLength(2);
    // The renderer asks once more before it has heard of the new encoder.
    run.output.restart(run.id, 0, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.encoders).toHaveLength(2);
    expect(run.argument('-b:v')).toBe('2400k');
    expect(run.argument('-s:v')).toBe('1920x1080');
    await run.sending(1, 2400);
    expect(run.last()).toMatchObject({ state: 'live', reducedBitrateKbps: 2400 });

    await run.sending(9, 2400);
    run.output.restart(run.id, 1, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.argument('-b:v')).toBe('1700k');
    expect(run.argument('-s:v')).toBe('1280x720');

    await run.sending(301, 1700);
    run.output.restart(run.id, 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.argument('-b:v')).toBe('6000k');
    expect(run.argument('-s:v')).toBe('1920x1080');
    await run.sending(1, 6000);
    expect(run.last()).not.toHaveProperty('reducedBitrateKbps');
  } finally { run.done(); }
});

it('keeps its quality through interruptions, however long the server takes to answer', async () => {
  const run = external();
  try {
    await run.sending(12, 6000);
    run.output.reportStatus(run.id, { state: 'live' });
    await run.sending(9, 0);
    run.output.restart(run.id, 0, true);
    // The server accepts each connection and says nothing, so media piles up again before anything is sent.
    for (let generation = 1; generation < 8; generation += 1) {
      await vi.advanceTimersByTimeAsync(5000);
      expect(run.encoders).toHaveLength(generation + 1);
      run.output.restart(run.id, generation, true);
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(run.argument('-b:v')).toBe('6000k');
    await run.sending(1, 6000);
    expect(run.last()).toMatchObject({ state: 'live' });
    expect(run.last()).not.toHaveProperty('reducedBitrateKbps');
  } finally { run.done(); }
});

it('does not take a still picture for a connection that carries next to nothing', async () => {
  const run = external();
  try {
    await run.sending(12, 400);
    run.output.restart(run.id, 0, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.argument('-b:v')).toBe('2000k');
  } finally { run.done(); }
});

it('is still connecting, not reconnecting, until it has been live, and asks for another kind of capture when it cannot read one', async () => {
  const run = external();
  try {
    run.breaks('Error opening input: Invalid data found when processing input\n');
    expect(run.last()).toMatchObject({ state: 'connecting' });
    expect(run.last()).not.toHaveProperty('reconnectAttempt');
    await run.output.write(run.id, Buffer.from('lost'), 0);
    expect(run.last()).toMatchObject({ message: 'Video sent during reconnection was discarded.' });
    expect(run.last()).not.toHaveProperty('reconnectAttempt');
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.last()).toMatchObject({ captureGeneration: 1, captureUnreadable: true });
    run.breaks('Error opening output files: Connection refused\n');
    await vi.advanceTimersByTimeAsync(2000);
    expect(run.last()).toMatchObject({ captureGeneration: 2 });
    expect(run.last()).not.toHaveProperty('captureUnreadable');
    await run.sending(1, 6000);
    run.breaks();
    for (let second = 0; second < 310; second += 5) { await vi.advanceTimersByTimeAsync(5000); run.breaks(); }
    // It can be tried again, so it has not ended.
    expect(run.last()).toMatchObject({ state: 'error', message: 'The streaming server could not be reached. Check your internet connection and try again.' });
  } finally { run.done(); }
});

it('says when the connection comes and goes, and ends after five minutes without one', async () => {
  const run = external();
  try {
    expect(run.onConnection).not.toHaveBeenCalled();
    await run.sending(1, 6000);
    run.output.reportStatus(run.id, { state: 'live' });
    expect(run.onConnection.mock.calls).toEqual([[true]]);
    run.breaks('Error opening output rtmps://a.rtmps.youtube.com:443/live2/abcd-efgh-secret: Broken pipe\n');
    expect(run.onConnection.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(1000);
    await run.sending(12, 6000);
    expect(run.onConnection.mock.calls).toEqual([[true], [false], [true]]);

    run.breaks();
    // Every attempt fails at once.
    for (let second = 0; second < 280; second += 5) { await vi.advanceTimersByTimeAsync(5000); run.breaks(); }
    expect(run.last()).toMatchObject({ state: 'connecting' });
    for (let second = 0; second < 30; second += 5) { await vi.advanceTimersByTimeAsync(5000); run.breaks(); }
    expect(run.last()).toMatchObject({ state: 'error', message: 'The stream has ended. The connection was lost for 5 minutes.' });
    const lines = run.log.mock.calls.flat().join('\n');
    expect(lines).toContain('encoder ended by itself (1): Error opening output');
    expect(lines).not.toContain('secret');
  } finally { run.done(); }
});

it('counts only what was sent while the output was live, and not the time without a connection', async () => {
  const { output, id, encoders, last, breaks, done } = external();
  const sent = (seconds: number) => encoders.at(-1)!.stderr.write(`total_size=${seconds * 1_000_000}\nout_time_us=${seconds * 1_000_000}\nprogress=continue\n`);
  try {
    // Hours can pass before the start time, and connections with them. None of it is time on air.
    sent(2400);
    breaks();
    await vi.advanceTimersByTimeAsync(20_000);
    sent(12);
    output.reportStatus(id, { state: 'live' });
    expect(last()).toMatchObject({ state: 'live', liveMs: 0 });
    sent(30);
    expect(last()).toMatchObject({ state: 'live', liveMs: 18_000 });
    breaks();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(last()).toMatchObject({ state: 'connecting' });
    sent(5);
    expect(last()).toMatchObject({ state: 'live', liveMs: 23_000 });
  } finally { done(); }
});

it('says within seconds that nothing gets through any more, and when it does again', async () => {
  const { output, id, encoders, last, done } = external();
  const sent = (seconds: number) => encoders.at(-1)!.stderr.write(`total_size=${seconds * 1_000_000}\nout_time_us=${seconds * 1_000_000}\nprogress=continue\n`);
  try {
    sent(1);
    await vi.advanceTimersByTimeAsync(10_000);
    // Before it is live there is nothing to take back.
    expect(last().notSending).toBeUndefined();
    output.reportStatus(id, { state: 'live' });
    sent(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(last().notSending).toBeUndefined();
    // Progress without a byte more is no progress.
    sent(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(last()).toMatchObject({ state: 'live', notSending: true, bitrateKbps: 0 });
    sent(2);
    expect(last().notSending).toBe(true);
    sent(3);
    expect(last()).toMatchObject({ state: 'live' });
    expect(last().notSending).toBeUndefined();
  } finally { done(); }
});
