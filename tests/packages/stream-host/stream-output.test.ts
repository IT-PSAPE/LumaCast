import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { STREAM_SOUND_FILTER, StreamOutput } from '../../../packages/stream-host/src/stream-output';
import { flvSetup, pictures, seen } from './flv';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

function engine(args: string[]) {
  const events = new EventEmitter();
  const child = Object.assign(events, {
    args, stdin: new PassThrough({ highWaterMark: 1 << 24 }), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill() { this.signalCode = 'SIGKILL'; events.emit('close', null, 'SIGKILL'); return true; },
    /** Ends by itself, after a last word. */
    ends(code = 1, reason = '') { this.stderr.write(reason); this.exitCode = code; events.emit('close', code, null); },
    argument: (name: string) => args[args.indexOf(name) + 1],
  });
  return child;
}
type Engine = ReturnType<typeof engine>;

const SETTINGS = {
  width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr' as const, encoder: 'libopenh264' as const, encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

let log: ReturnType<typeof vi.spyOn>;
let output: StreamOutput;
beforeEach(() => {
  vi.useFakeTimers();
  configureMediaEngine({ vendorDirectory: '/unused' });
  log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  output.killAll();
  log.mockRestore();
  vi.useRealTimers();
});

/** An output whose service decides when it is live, as for YouTube, unless told otherwise. */
function run(destination = 'rtmps://a.rtmps.youtube.com:443/live2/abcd-efgh-secret', mode = 'external') {
  const encoders: Engine[] = [];
  const senders: Engine[] = [];
  const blocked = { spawns: 0 };
  const spawnEngine = vi.fn((_engine: string, args: string[]) => {
    if (blocked.spawns > 0) { blocked.spawns -= 1; throw new Error('spawn UNKNOWN'); }
    const child = engine(args);
    (args.includes('webm') ? encoders : senders).push(child);
    return child;
  });
  const send = vi.fn();
  const onConnection = vi.fn();
  output = new StreamOutput(() => ({ isDestroyed: () => false, send }) as never, spawnEngine as unknown as typeof spawn, { retryDelayMs: 1000, retryJitter: 0 });
  const id = output.start(destination, SETTINGS, 'youtube', mode, onConnection);
  /** When each encoder's own clock is, and how much of the current sender's has been sent. */
  const made = new Map<Engine, number>();
  const clock = { sentMs: 0, bytes: 0, sender: undefined as Engine | undefined };
  const self = {
    id, encoders, senders, onConnection, send, blocked,
    last: () => send.mock.lastCall![1] as Record<string, unknown>,
    encoder: () => encoders.at(-1)!,
    sender: () => senders.at(-1)!,
    encodes: async (ms: number) => {
      const encoder = encoders.at(-1)!;
      const from = made.get(encoder) ?? 0;
      encoder.stdout.write(Buffer.concat([...(from === 0 ? [flvSetup()] : []), pictures(from, from + ms)]));
      made.set(encoder, from + ms);
      await vi.advanceTimersByTimeAsync(0);
    },
    /** The sender reports what it has sent. */
    sends: async (ms: number, kbps: number) => {
      if (clock.sender !== senders.at(-1)) Object.assign(clock, { sender: senders.at(-1), sentMs: 0, bytes: 0 });
      clock.sentMs += ms;
      clock.bytes += kbps / 8 * 500;
      senders.at(-1)!.stderr.write(`total_size=${clock.bytes}\nout_time_us=${clock.sentMs * 1000}\nprogress=continue\n`);
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Time passes: the encoder makes it all, and the connection carries `share` of it. */
    streams: async (seconds: number, kbps = 6000, share = 1) => {
      for (let step = 0; step < seconds * 2; step += 1) {
        await self.encodes(500);
        await self.sends(500 * share, kbps);
        await vi.advanceTimersByTimeAsync(500);
      }
    },
  };
  return self;
}

it('encodes and sends separately, so that the encoder never waits for the network', async () => {
  const stream = run('rtmp://example.com/live/key', 'transport');
  const { args } = stream.encoder();
  expect(args.slice(0, args.indexOf('-i'))).toEqual(expect.arrayContaining(['-filter_threads', '2', '-probesize', '1048576', '-analyzeduration', '100000']));
  // Without this, sound crackles.
  expect(stream.encoder().argument('-af')).toBe(STREAM_SOUND_FILTER);
  expect(args.at(-1)).toBe('pipe:1');
  expect(stream.senders).toHaveLength(0);
  await stream.encodes(500);
  expect(stream.sender().argument('-c')).toBe('copy');
  // Without this, a dead connection goes unnoticed for minutes.
  expect(stream.sender().argument('-rw_timeout')).toBe('8000000');
  expect(stream.sender().args.at(-1)).toBe('rtmp://example.com/live/key');
  await stream.encodes(500);
  expect(seen(stream.sender().stdin.read())).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  stream.encoder().stderr.write('dup_fr');
  stream.encoder().stderr.write('ames=14\ndrop_frames=3\nprogress=continue\n');
  await stream.sends(500, 6000);
  expect(stream.last()).toMatchObject({ state: 'live', droppedFrames: 3, repeatedFrames: 14 });
});

it('sends what an outage held up, from just before the break, without a new capture', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  await stream.streams(3);
  stream.sender().ends(1, 'Error writing trailer of rtmps://a.rtmps.youtube.com:443/live2/abcd-efgh-secret: Broken pipe\n');
  expect(stream.last()).toMatchObject({ state: 'connecting', reconnectAttempt: 1 });
  await stream.encodes(8_000);
  expect(stream.senders).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(stream.senders).toHaveLength(2);
  await stream.encodes(1_000);
  const arrived = seen(stream.sender().stdin.read());
  // Fifteen seconds were sent; the last two of them may not have arrived.
  expect(arrived[0]).toBe(12_000);
  expect(arrived).toEqual(Array.from({ length: 120 }, (_, index) => 12_000 + index * 100));
  await stream.sends(4_000, 9000);
  expect(stream.last()).toMatchObject({ state: 'live', behindMs: 7_900 });
  await stream.sends(8_000, 9000);
  expect(stream.last().behindMs).toBeUndefined();
  expect(stream.last().dataLoss).toBeUndefined();
  expect(stream.encoders).toHaveLength(1);
  expect(stream.send.mock.calls.some(([, status]) => 'captureGeneration' in status)).toBe(false);
  const lines = log.mock.calls.flat().join('\n');
  expect(lines).toContain('connection ended (1): Error writing trailer');
  expect(lines).not.toContain('secret');
});

it('replaces an encoder that fails while the sender goes on, and gives the new one a connection of its own', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  await stream.encodes(500);
  const first = stream.sender();
  stream.encoder().ends(1, 'Error submitting video frame to the encoder\n');
  await output.write(stream.id, Buffer.from('lost'), 0);
  await vi.advanceTimersByTimeAsync(0);
  expect(stream.encoders).toHaveLength(2);
  // To viewers it is live all along.
  expect(stream.last()).toMatchObject({ state: 'live', captureGeneration: 1, dataLoss: true });
  await output.write(stream.id, Buffer.from('stale'), 0);
  await output.write(stream.id, Buffer.from('fresh'), 1);
  expect(stream.encoder().stdin.read()?.toString()).toBe('fresh');
  expect(first.stdin.writableEnded).toBe(true);
  await stream.encodes(500);
  expect(stream.senders).toHaveLength(1);
  first.ends(0);
  expect(stream.senders).toHaveLength(2);
  expect(seen(stream.sender().stdin.read())).toEqual([0, 100, 200, 300, 400]);
  await stream.sends(400, 6000);
  expect(stream.last()).toMatchObject({ state: 'live' });
  expect(stream.onConnection.mock.calls).toEqual([[true]]);
});

it('replaces an encoder that is stuck, at the same quality', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  // Nothing to encode is no reason.
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stream.encoders).toHaveLength(1);
  await output.write(stream.id, Buffer.from('media'), 0);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(stream.encoders).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(stream.encoders).toHaveLength(2);
  expect(stream.encoder().argument('-b:v')).toBe('6000k');
  expect(stream.last()).toMatchObject({ state: 'live', captureGeneration: 1 });
});

it('makes a smaller picture for a computer that cannot keep up, and full quality once it has been fine', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  output.restart(stream.id, 0, true);
  // The renderer asks once more before it has heard of the new encoder.
  output.restart(stream.id, 0, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(stream.encoders).toHaveLength(2);
  expect(stream.encoder().argument('-b:v')).toBe('4200k');
  expect(stream.encoder().argument('-s:v')).toBe('1280x720');
  expect(stream.last()).toMatchObject({ state: 'live', reducedBitrateKbps: 4200, reducedFor: 'computer' });
  await stream.encodes(500);
  stream.senders[0]!.ends(0);
  await stream.streams(301, 4200);
  output.restart(stream.id, 1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(stream.encoder().argument('-b:v')).toBe('6000k');
  expect(stream.encoder().argument('-s:v')).toBe('1920x1080');
  expect(stream.last()).not.toHaveProperty('reducedBitrateKbps');
});

it('asks for what the connection carries only when it stays behind', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  // Half of it gets through. It takes a while to be sure.
  await stream.streams(20, 3000, 0.5);
  expect(stream.encoders).toHaveLength(1);
  expect(stream.last()).toMatchObject({ state: 'live', behindMs: expect.any(Number) as number });
  await stream.streams(20, 3000, 0.5);
  expect(stream.encoders).toHaveLength(2);
  expect(stream.encoder().argument('-b:v')).toBe('2400k');
  expect(stream.encoder().argument('-s:v')).toBe('1920x1080');
  expect(stream.last()).toMatchObject({ reducedBitrateKbps: 2400, reducedFor: 'connection' });
  expect(log.mock.calls.flat().join('\n')).toContain('the connection could not keep up (6000 kbps asked, 3000 kbps sent');
  // What the first encoder made still has to go, which is no reason to ask for less again.
  await stream.streams(30, 3000, 0.5);
  expect(stream.encoders).toHaveLength(2);
});

it('keeps its quality while it catches up after an outage, or while next to nothing gets through', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  stream.sender().ends();
  await stream.encodes(60_000);
  await vi.advanceTimersByTimeAsync(1_000);
  await stream.streams(40, 7500, 1.25);
  expect(stream.encoders).toHaveLength(1);
  await stream.streams(30, 200, 0.05);
  expect(stream.encoders).toHaveLength(1);
});

it('starts with what is new when nobody could have seen what came before', async () => {
  const stream = run();
  await stream.encodes(500);
  stream.sender().ends(1, 'Error opening output files: Connection refused\n');
  expect(stream.last()).toMatchObject({ state: 'connecting' });
  // It is still connecting for the first time.
  expect(stream.last()).not.toHaveProperty('reconnectAttempt');
  await stream.encodes(5_000);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen(stream.sender().stdin.read())[0]).toBe(5_000);
});

it('asks for another kind of capture when it cannot read one', async () => {
  const stream = run();
  stream.encoder().ends(1, 'Error opening input: Invalid data found when processing input\n');
  await vi.advanceTimersByTimeAsync(1000);
  expect(stream.last()).toMatchObject({ state: 'connecting', captureGeneration: 1, captureUnreadable: true });
  await stream.encodes(500);
  stream.encoder().ends(1, 'Error while encoding\n');
  await vi.advanceTimersByTimeAsync(2000);
  expect(stream.last()).toMatchObject({ captureGeneration: 2 });
  expect(stream.last()).not.toHaveProperty('captureUnreadable');
});

it.each([
  [false, 'The streaming server could not be reached. Check your internet connection and try again.'],
  [true, 'The stream has ended. The connection was lost for 5 minutes.'],
])('says when the connection comes and goes, and ends after five minutes without one (live: %s)', async (live, message) => {
  const stream = run();
  expect(stream.onConnection).not.toHaveBeenCalled();
  await stream.streams(1);
  if (live) output.reportStatus(stream.id, { state: 'live' });
  expect(stream.onConnection.mock.calls).toEqual([[true]]);
  stream.sender().ends();
  expect(stream.onConnection.mock.calls).toEqual([[true], [false]]);
  await vi.advanceTimersByTimeAsync(1000);
  await stream.streams(12);
  expect(stream.onConnection.mock.calls).toEqual([[true], [false], [true]]);

  // Every attempt fails at once.
  const failFor = async (seconds: number) => {
    for (let second = 0; second < seconds; second += 5) { stream.sender().ends(); await vi.advanceTimersByTimeAsync(5000); }
  };
  await failFor(285);
  expect(stream.last()).toMatchObject({ state: 'connecting' });
  await failFor(30);
  // One that never went live can be tried again, so it has not ended.
  expect(stream.last()).toMatchObject({ state: 'error', message });
});

it('ends an output whose encoder never comes back', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  for (let second = 0; second < 320; second += 5) { stream.encoder().ends(); await vi.advanceTimersByTimeAsync(5000); }
  expect(stream.last()).toMatchObject({ state: 'error', message: 'The stream has ended. The encoder kept failing for 5 minutes.' });
  // Viewers had nothing to see, so it did not say that it was live.
  expect(stream.send.mock.calls.slice(-5, -1).every(([, status]) => (status as { state: string }).state === 'connecting')).toBe(true);
});

it('says that a live stream reconnects while its encoder keeps failing, and forgets the failures once one runs well', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  for (let failure = 0; failure < 3; failure += 1) { stream.encoder().ends(); await vi.advanceTimersByTimeAsync(5_000); }
  // Without an attempt it would read as one that has never been live.
  expect(stream.last()).toMatchObject({ state: 'connecting', reconnectAttempt: 2 });
  stream.sender().ends(0);
  await stream.streams(15);
  for (let second = 0; second < 320; second += 5) { stream.sender().ends(); await vi.advanceTimersByTimeAsync(5_000); }
  expect(stream.last()).toMatchObject({ message: 'The stream has ended. The connection was lost for 5 minutes.' });
});

it('goes on reconnecting when the encoder also starts again before the first connection', async () => {
  const stream = run('rtmp://example.com/live/key', 'transport');
  await stream.encodes(500);
  stream.sender().ends();
  expect(stream.last()).toMatchObject({ state: 'connecting', reconnectAttempt: 1 });
  output.restart(stream.id, 0);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(stream.send.mock.calls.at(-1)![1]).toMatchObject({ state: 'connecting', captureGeneration: 1, reconnectAttempt: expect.any(Number) as number });
});

it('gives a new connection its time after a while without an encoder', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  stream.blocked.spawns = 4;
  stream.encoder().ends();
  stream.sender().ends(0);
  await vi.advanceTimersByTimeAsync(20_000);
  await stream.encodes(6_000);
  expect(stream.senders).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(stream.senders).toHaveLength(2);
  expect(stream.onConnection.mock.calls).toEqual([[true]]);
});

it('tries again when the system refuses to start a process', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  stream.blocked.spawns = 2;
  stream.encoder().ends();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stream.encoders).toHaveLength(2);
  await stream.encodes(500);
  stream.blocked.spawns = 2;
  stream.sender().ends(0);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stream.senders).toHaveLength(2);
  await stream.sends(500, 6000);
  expect(stream.last()).toMatchObject({ state: 'live' });
});

it('replaces an encoder that takes media and never makes anything', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  output.restart(stream.id, 0);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stream.encoders).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stream.encoders).toHaveLength(3);
});

it('connects again when the server has taken nothing for ten seconds', async () => {
  const stream = run();
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });
  await stream.encodes(12_000);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(stream.senders).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(stream.senders).toHaveLength(2);
  expect(seen(stream.sender().stdin.read())[0]).toBe(9_000);
});

it('counts only what was sent while the output was live, and not the time without a connection', async () => {
  const stream = run();
  // Minutes can pass before it is live. None of it is time on air.
  await stream.streams(40);
  output.reportStatus(stream.id, { state: 'live' });
  expect(stream.last()).toMatchObject({ state: 'live', liveMs: 0 });
  await stream.streams(18);
  expect(stream.last()).toMatchObject({ state: 'live', liveMs: 18_000 });
  stream.sender().ends();
  await vi.advanceTimersByTimeAsync(20_000);
  await stream.encodes(5_000);
  // The new connection starts at 55 s of the programme, and what viewers see twice counts once.
  await stream.sends(1_000, 6000);
  expect(stream.last()).toMatchObject({ liveMs: 18_000 });
  await stream.sends(5_000, 6000);
  expect(stream.last()).toMatchObject({ state: 'live', liveMs: 21_000 });
});

it('says within seconds that nothing gets through any more, and when it does again', async () => {
  const stream = run();
  await stream.streams(10);
  await vi.advanceTimersByTimeAsync(10_000);
  // Before it is live there is nothing to take back.
  expect(stream.last().notSending).toBeUndefined();
  output.reportStatus(stream.id, { state: 'live' });
  await stream.streams(1);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(stream.last().notSending).toBeUndefined();
  // Progress without a byte more is no progress.
  await stream.sends(0, 0);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(stream.last()).toMatchObject({ state: 'live', notSending: true, bitrateKbps: 0 });
  await stream.sends(0, 0);
  expect(stream.last().notSending).toBe(true);
  await stream.streams(1);
  expect(stream.last()).toMatchObject({ state: 'live' });
  expect(stream.last().notSending).toBeUndefined();
});

it('sends the end before it stops, but waits for no connection to do so', async () => {
  const stream = run();
  await stream.streams(12);
  await stream.encodes(8_000);
  expect(output.isConnected(stream.id)).toBe(true);
  let stopped = false;
  void output.stop(stream.id).then(() => { stopped = true; });
  stream.encoder().ends(0);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(stream.sender().stdin.writableEnded).toBe(true);
  expect(stopped).toBe(false);
  stream.sender().ends(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toBe(true);
  expect(stream.last()).toMatchObject({ state: 'stopped' });
  expect(output.activeCount).toBe(0);

  const lost = run();
  await lost.streams(12);
  lost.sender().ends();
  const stopping = output.stop(lost.id);
  lost.encoder().ends(0);
  await vi.advanceTimersByTimeAsync(0);
  await stopping;
  expect(lost.last()).toMatchObject({ state: 'stopped' });
});

it('only copies video that was already encoded for the service, also after a new start, and encodes again when that changes', async () => {
  const stream = run();
  expect(stream.encoder().argument('-c:v')).toBe('libopenh264');
  await output.write(stream.id, new Uint8Array(8), 0, true);
  expect(stream.encoders).toHaveLength(2);
  expect(stream.encoders[0]!.signalCode).toBe('SIGKILL');
  expect(stream.encoder().argument('-c:v')).toBe('copy');
  expect(stream.encoder().argument('-af')).toBe(STREAM_SOUND_FILTER);
  expect(stream.encoder().stdin.read()).toHaveLength(8);
  await output.write(stream.id, new Uint8Array(8), 0, true);
  expect(stream.encoders).toHaveLength(2);
  expect(stream.send.mock.calls.some(([, status]) => 'captureGeneration' in status)).toBe(false);
  await stream.streams(12);
  output.reportStatus(stream.id, { state: 'live' });

  output.restart(stream.id, 0, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(stream.encoder().argument('-c:v')).toBe('copy');
  // The renderer has to make the smaller picture itself.
  expect(stream.last()).toMatchObject({ captureGeneration: 1, captureSettings: { height: 720, videoBitrateKbps: 4200 } });
  await output.write(stream.id, new Uint8Array(8), 1, false);
  expect(stream.encoder().argument('-c:v')).toBe('libopenh264');
  expect(stream.encoder().argument('-s:v')).toBe('1280x720');
});

it('asks for another kind of capture when copying keeps failing', async () => {
  const stream = run();
  await output.write(stream.id, new Uint8Array(8), 0, true);
  for (const generation of [1, 2]) {
    stream.encoder().ends(1, 'Error writing header\n');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stream.last().captureGeneration).toBe(generation);
    expect(stream.last().captureUnreadable).toBe(generation === 2 ? true : undefined);
    await output.write(stream.id, new Uint8Array(8), generation, true);
  }
});
