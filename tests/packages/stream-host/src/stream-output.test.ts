// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessByStdio } from 'node:child_process';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamOutputSettings, StreamRuntimeStatus } from '@lumacast/stream-model';

vi.mock('../../../../packages/stream-host/src/media-engine-path', () => ({ bundledMediaEnginePath: () => 'ffmpeg' }));

import { StreamOutput, validateDestination } from '../../../../packages/stream-host/src/stream-output';

const settings: StreamOutputSettings = {
  width: 1920,
  height: 1080,
  frameRate: 30,
  videoBitrateKbps: 6000,
  audioBitrateKbps: 160,
  rateControl: 'cbr',
  encoder: 'h264_mf',
  encoderQuality: 60,
  hardwareEncoding: false,
  keyframeIntervalSeconds: 2,
};

class FakeOutputProcess extends EventEmitter {
  readonly writtenChunks: Buffer[] = [];
  failNextWrite = false;
  holdNextWrite = false;
  releaseWrite: (() => void) | null = null;
  stallFinal = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stderr = new PassThrough();
  readonly stdin = new Writable({
    write: (chunk, _encoding, callback) => {
      if (this.failNextWrite) {
        this.failNextWrite = false;
        const error = Object.assign(new Error('write EOF'), { code: 'EPIPE' });
        queueMicrotask(() => callback(error));
        return;
      }
      this.writtenChunks.push(Buffer.from(chunk));
      if (this.holdNextWrite) {
        this.holdNextWrite = false;
        this.releaseWrite = () => callback();
        return;
      }
      callback();
    },
    final: (callback) => {
      if (this.stallFinal) return;
      this.exitCode = 0;
      queueMicrotask(() => this.emit('close', 0, null));
      callback();
    },
  });

  kill = vi.fn(() => {
    this.signalCode = 'SIGTERM';
    queueMicrotask(() => this.emit('close', null, 'SIGTERM'));
    return true;
  });

  fail(code = 1): void {
    this.exitCode = code;
    this.emit('close', code, null);
  }
}

function harness(
  maxRetries = 2,
  retryDelayMs = 0,
  destination = 'rtmps://example.com/live/key',
  outputSettings = settings,
  startupTimeoutMs = 30_000,
  outputId = 'primary',
  statusMode: 'transport' | 'external' = 'transport',
  extraRetryOptions: Partial<ConstructorParameters<typeof StreamOutput>[2]> = {},
) {
  const children: FakeOutputProcess[] = [];
  const argumentsList: string[][] = [];
  const statuses: StreamRuntimeStatus[] = [];
  const contents = { isDestroyed: () => false, send: (_channel: string, status: StreamRuntimeStatus) => statuses.push(status) };
  const spawnProcess = vi.fn((_executable: string, args: string[]) => {
    argumentsList.push(args);
    const child = new FakeOutputProcess();
    children.push(child);
    return child as unknown as ChildProcessByStdio<Writable, null, PassThrough>;
  });
  const output = new StreamOutput(
    () => contents as unknown as WebContents,
    spawnProcess as unknown as typeof import('node:child_process').spawn,
    { maxRetries, retryDelayMs, startupTimeoutMs, retryJitter: 0, ...extraRetryOptions },
  );
  const id = output.start(destination, outputSettings, outputId, statusMode);
  return { output, id, children, statuses, spawnProcess, argumentsList };
}

afterEach(() => vi.useRealTimers());

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('Timed out waiting for the stream output state.');
}

function chunk(value: string): ArrayBuffer {
  return Uint8Array.from(Buffer.from(value)).buffer;
}

describe('Stream output destination and reconnect', () => {
  it.each([1, 59.94, 240])('accepts %s FPS and passes the configured frame rate to FFmpeg', (frameRate) => {
    const { argumentsList } = harness(2, 0, 'rtmps://example.com/live/key', { ...settings, frameRate });
    expect(argumentsList[0]?.slice(argumentsList[0]!.indexOf('-r'), argumentsList[0]!.indexOf('-r') + 2)).toEqual(['-r', String(frameRate)]);
  });

  it.each([0, 0.99, 240.01, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid stream frame rates (%s)', (frameRate) => {
    expect(() => harness(2, 0, 'rtmps://example.com/live/key', { ...settings, frameRate })).toThrow(/outside the supported range/);
  });

  it('keeps RTMP output on FLV', () => {
    const { argumentsList } = harness();

    expect(argumentsList[0]?.slice(-2)).toEqual(['flv', 'rtmps://example.com/live/key']);
  });

  it('accepts SRT host and port with FFmpeg query options and selects MPEG-TS', () => {
    const { argumentsList } = harness(2, 0, 'srt://stream.example:9000?mode=caller&latency=120000');

    expect(argumentsList[0]?.slice(-2)).toEqual(['mpegts', 'srt://stream.example:9000?mode=caller&latency=120000']);
  });

  it('accepts RIST host and port with FFmpeg query options and selects MPEG-TS', () => {
    const { argumentsList } = harness(2, 0, 'rist://stream.example:9001?buffer_size=2000&fifo_size=1024');

    expect(argumentsList[0]?.slice(-2)).toEqual(['mpegts', 'rist://stream.example:9001?buffer_size=2000&fifo_size=1024']);
  });

  it.each([
    ['missing a port', 'srt://stream.example'],
    ['missing a host', 'srt://:9000'],
    ['using an out-of-range port', 'srt://stream.example:65536'],
    ['containing a path', 'srt://stream.example:9000/channel'],
    ['containing user information', 'srt://user:secret@stream.example:9000'],
    ['containing a fragment', 'srt://stream.example:9000#channel'],
  ])('rejects SRT URLs %s', (_reason, destination) => {
    expect(() => harness(2, 0, destination)).toThrow();
  });

  it.each([
    ['missing a port', 'rist://stream.example'],
    ['missing a host', 'rist://:9001'],
    ['using an out-of-range port', 'rist://stream.example:65536'],
    ['containing a path', 'rist://stream.example:9001/channel'],
    ['containing user information', 'rist://user:secret@stream.example:9001'],
    ['containing a fragment', 'rist://stream.example:9001#channel'],
  ])('rejects RIST URLs %s', (_reason, destination) => {
    expect(() => harness(2, 0, destination)).toThrow();
  });

  it('continues to reject query options and fragments on RTMP destinations', () => {
    expect(() => harness(2, 0, 'rtmp://stream.example/live/key?token=secret')).toThrow();
    expect(() => harness(2, 0, 'rtmp://stream.example/live/key#channel')).toThrow();
    expect(() => harness(2, 0, 'rtmp://user:secret@stream.example/live/key')).toThrow();
  });

  it('requires a fresh recorder stream after a transient exit and ignores late chunks', async () => {
    const { output, id, children, statuses } = harness();
    await output.write(id, chunk('webm-header'));
    await output.write(id, chunk('media-before-drop'));
    children[0]!.fail();
    await output.write(id, chunk('media-during-reconnect'));
    await waitFor(() => children.length === 2);
    expect(statuses.at(-1)).toMatchObject({ state: 'connecting', captureGeneration: 1 });
    await output.write(id, chunk('late-old-media'), 0);
    await output.write(id, chunk('fresh-header'), 1);
    await output.write(id, chunk('fresh-media'), 1);
    expect(children[1]!.writtenChunks.map((part) => part.toString())).toEqual(['fresh-header', 'fresh-media']);
    await output.stop(id);
  });

  it('ignores progress from an encoder while it is being replaced', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 1_000);
    await output.write(id, chunk('header'));
    children[0]!.emit('error', new Error('encoder failed'));
    const statusCount = statuses.length;
    children[0]!.stderr.write('progress=continue\n');
    expect(statuses).toHaveLength(statusCount);
    await output.stop(id);
  });

  it('handles an asynchronous stdin EPIPE event and reconnects without an uncaught error', async () => {
    const { output, id, children } = harness();
    children[0]!.failNextWrite = true;

    await expect(output.write(id, chunk('webm-header'))).resolves.toBeUndefined();
    await waitFor(() => children.length === 2);
    await output.write(id, chunk('fresh-header'), 1);
    expect(children[1]!.writtenChunks[0]?.toString()).toBe('fresh-header');
    await output.stop(id);
  });

  it('surfaces an error after the bounded retry budget is exhausted', async () => {
    const { output, id, children, statuses } = harness(2);
    await output.write(id, chunk('webm-header'));
    children[0]!.fail();
    await waitFor(() => children.length === 2);
    children[1]!.fail();
    await waitFor(() => children.length === 3);
    children[2]!.fail();
    await waitFor(() => statuses.some((status) => status.state === 'error'));

    expect(children).toHaveLength(3);
    expect(statuses.at(-1)).toMatchObject({ state: 'error' });
    await expect(output.write(id, chunk('late media'))).rejects.toThrow('could not reconnect');
    await output.stop(id);
  });

  it('stops cleanly without retrying after a user-requested stop', async () => {
    const { output, id, children, statuses, spawnProcess } = harness();
    await output.write(id, chunk('webm-header'));
    await output.stop(id);

    expect(spawnProcess).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toMatchObject({ state: 'stopped' });
    expect(statuses.some((status) => status.state === 'error')).toBe(false);
    expect(children).toHaveLength(1);
  });

  it('bounds a blocked write after progress and permits reconnecting', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness();
    await output.write(id, chunk('header'));
    children[0]!.stderr.write('progress=continue\n');
    children[0]!.holdNextWrite = true;
    const writing = output.write(id, chunk('blocked'));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await writing;
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
    expect(statuses.some((status) => status.state === 'connecting' && status.reconnectAttempt === 1)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);
    await output.stop(id);
  });

  it('allows a healthy pending write to flush on stop', async () => {
    vi.useFakeTimers();
    const { output, id, children } = harness();
    await output.write(id, chunk('header'));
    children[0]!.holdNextWrite = true;
    const writing = output.write(id, chunk('tail'));
    const stopping = output.stop(id);
    await vi.advanceTimersByTimeAsync(1_000);
    children[0]!.releaseWrite?.();

    await Promise.all([writing, stopping]);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    expect(children[0]!.writtenChunks.map((part) => part.toString())).toEqual(['header', 'tail']);
    expect(output.activeCount).toBe(0);
  });

  it('cancels a blocked pipe on stop and allows the output to restart', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness();
    await output.write(id, chunk('header'));
    children[0]!.stderr.write('progress=continue\n');
    children[0]!.holdNextWrite = true;
    const writing = output.write(id, chunk('blocked'));
    const stopping = output.stop(id);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([writing, stopping]);
    expect(children[0]!.stdin.destroyed).toBe(true);
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
    expect(statuses.at(-1)).toMatchObject({ state: 'stopped' });
    expect(output.activeCount).toBe(0);
    const restarted = output.start('rtmp://example.com/live/key', settings);
    await output.stop(restarted);
  });

  it('kills a running encoder even if its stdin was already destroyed', async () => {
    const { output, id, children } = harness();
    children[0]!.stdin.destroy();
    await output.stop(id);
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
    expect(output.activeCount).toBe(0);
  });

  it('releases the session when the encoder never exits after being killed', async () => {
    vi.useFakeTimers();
    const { output, id, children } = harness();
    children[0]!.stallFinal = true;
    children[0]!.kill.mockImplementation(() => true);
    const stopping = output.stop(id);
    await vi.advanceTimersByTimeAsync(14_000);
    await stopping;
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
    expect(output.activeCount).toBe(0);
  });

  it('fails startup after the deadline when no media reaches the encoder', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 0, undefined, settings, 100);

    await vi.advanceTimersByTimeAsync(100);

    expect(children[0]!.kill).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toMatchObject({
      state: 'error',
      message: 'No media reached the streaming encoder. Check the program output and try again.',
    });
    await output.stop(id);
  });

  it('reports a separate startup error when media arrives but FFmpeg never reports progress', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 0, undefined, settings, 100);
    await output.write(id, chunk('webm-header'));

    await vi.advanceTimersByTimeAsync(100);

    expect(children[0]!.kill).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toMatchObject({
      state: 'error',
      message: 'The streaming encoder did not start sending data. Check the server and output settings, then try again.',
    });
    await output.stop(id);
  });

  it('ignores late FFmpeg progress after the startup deadline has failed the session', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 0, undefined, settings, 100);
    await output.write(id, chunk('webm-header'));

    await vi.advanceTimersByTimeAsync(100);
    const statusCountAfterFailure = statuses.length;
    children[0]!.stderr.write('bitrate=1000kbits/s\nprogress=continue\n');

    expect(statuses).toHaveLength(statusCountAfterFailure);
    expect(statuses.at(-1)).toMatchObject({ state: 'error' });
    expect(statuses.some((status) => status.state === 'live')).toBe(false);
    await output.stop(id);
  });

  it('clears the startup deadline on the first FFmpeg progress record', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 0, undefined, settings, 100);
    await output.write(id, chunk('webm-header'));
    children[0]!.stderr.write('bitrate=1000kbits/s\nprogress=continue\n');

    await vi.advanceTimersByTimeAsync(100);

    expect(statuses.some((status) => status.state === 'error')).toBe(false);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    await output.stop(id);
  });

  it('reports dropped frames from progress and accumulates them across reconnects', async () => {
    const { output, id, children, statuses } = harness(2, 0);
    await output.write(id, chunk('webm-header'));
    children[0]!.stderr.write('bitrate=1000kbits/s\ndrop_frames=5\nprogress=continue\n');
    expect(statuses.at(-1)).toMatchObject({ state: 'live', droppedFrames: 5 });

    children[0]!.fail();
    await waitFor(() => children.length === 2);
    await output.write(id, chunk('fresh-header'), 1);
    children[1]!.stderr.write('drop_frames=3\nprogress=continue\n');
    expect(statuses.at(-1)).toMatchObject({ state: 'live', droppedFrames: 8 });
    await output.stop(id);
  });

  it('clears startup timeout on progress in external mode without bypassing provider status gating', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(2, 0, undefined, settings, 100, 'youtube', 'external');
    await output.write(id, chunk('webm-header'));
    children[0]!.stderr.write('progress=continue\n');

    await vi.advanceTimersByTimeAsync(100);

    expect(statuses.some((status) => status.state === 'error')).toBe(false);
    expect(statuses.some((status) => status.state === 'live')).toBe(false);
    output.reportStatus(id, { state: 'live' });
    expect(statuses.at(-1)).toMatchObject({ outputId: 'youtube', state: 'live' });
    await output.stop(id);
  });

  it('does not reset the startup deadline when reconnect retries start new children', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(5, 30, undefined, settings, 50);
    await output.write(id, chunk('webm-header'));
    children[0]!.fail();

    await vi.advanceTimersByTimeAsync(30);
    expect(children).toHaveLength(2);
    await output.write(id, chunk('fresh-header'), 1);
    // A late progress record from the failed child must not cancel this session's deadline.
    children[0]!.stderr.write('progress=continue\n');
    await vi.advanceTimersByTimeAsync(20);

    expect(children).toHaveLength(2);
    expect(children[1]!.kill).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toMatchObject({
      state: 'error',
      message: 'The streaming encoder did not start sending data. Check the server and output settings, then try again.',
    });
    await output.stop(id);
  });

  it('retries a replacement that never reports progress after a live stream', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(3, 10, undefined, settings, 100);
    await output.write(id, chunk('header'));
    children[0]!.stderr.write('progress=continue\n');
    children[0]!.fail();
    await vi.advanceTimersByTimeAsync(10);
    expect(children).toHaveLength(2);
    await output.write(id, chunk('fresh-header'), 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(children[1]!.kill).toHaveBeenCalledWith('SIGKILL');
    expect(statuses.at(-1)).toMatchObject({ state: 'connecting', reconnectAttempt: 2 });
    await vi.advanceTimersByTimeAsync(20);
    expect(children).toHaveLength(3);
    await output.write(id, chunk('second-fresh-header'), 2);
    children[2]!.stderr.write('progress=continue\n');
    expect(statuses.at(-1)).toMatchObject({ state: 'live' });
    await output.stop(id);
  });

  it('clears startup deadlines on stop, stopAll, and provider-reported failure', async () => {
    vi.useFakeTimers();
    const stopped = harness(2, 0, undefined, settings, 100);
    await stopped.output.stop(stopped.id);
    const allStopped = harness(2, 0, undefined, settings, 100, 'zoom');
    await allStopped.output.stopAll();
    const providerFailed = harness(2, 0, undefined, settings, 100, 'youtube', 'external');
    providerFailed.output.reportStatus(providerFailed.id, { state: 'error', message: 'YouTube did not detect an incoming video stream.' });

    await vi.advanceTimersByTimeAsync(100);

    expect(stopped.statuses.some((status) => status.state === 'error')).toBe(false);
    expect(allStopped.statuses.some((status) => status.state === 'error')).toBe(false);
    expect(providerFailed.statuses.filter((status) => status.state === 'error')).toHaveLength(1);
    await providerFailed.output.stop(providerFailed.id);
  });

  it('keeps destination sessions independent and includes their output IDs in status', async () => {
    const { output, id: youtubeId, children, statuses } = harness();
    const zoomId = output.start('rtmps://example.com/zoom/key', settings, 'zoom');

    expect(children).toHaveLength(2);
    expect(statuses[0]).toMatchObject({ outputId: 'primary', state: 'connecting' });
    expect(statuses[1]).toMatchObject({ outputId: 'zoom', state: 'connecting' });
    await output.write(youtubeId, chunk('youtube-header'));
    await output.write(zoomId, chunk('zoom-header'));

    await output.stop(youtubeId);
    await output.write(zoomId, chunk('zoom-still-live'));
    expect(children[0]!.writtenChunks.map((part) => part.toString())).toEqual(['youtube-header']);
    expect(children[1]!.writtenChunks.map((part) => part.toString())).toEqual(['zoom-header', 'zoom-still-live']);
    expect(statuses.at(-1)).toMatchObject({ outputId: 'primary', state: 'stopped' });

    await output.stopAll();
    expect(statuses.at(-1)).toMatchObject({ outputId: 'zoom', state: 'stopped' });
  });

  it('rejects duplicate active output identifiers and malformed output identifiers', () => {
    const { output } = harness();
    expect(() => output.start('rtmps://example.com/another/key', settings, 'primary')).toThrow(/already active/);
    expect(() => output.start('rtmps://example.com/another/key', settings, '../zoom')).toThrow(/identifier is invalid/);
  });

  it('retains a provider-reported error when its output is stopped', async () => {
    const { output, statuses } = harness();
    const id = output.start('rtmps://example.com/provider/key', settings, 'youtube', 'external');

    output.reportStatus(id, { state: 'error', message: 'YouTube did not detect an incoming video stream.' });
    await output.stop(id);

    expect(statuses.at(-2)).toMatchObject({ outputId: 'youtube', state: 'error' });
    expect(statuses.at(-1)).toMatchObject({ outputId: 'youtube', state: 'error', message: 'YouTube did not detect an incoming video stream.' });
  });

  it('waits for provider confirmation before first live status, then restores live after reconnect', async () => {
    const { output, children, statuses } = harness(2, 0);
    const id = output.start('rtmps://example.com/provider/key', settings, 'youtube', 'external');
    await output.write(id, chunk('webm-header'));
    children[1]!.stderr.write('bitrate=1000kbits/s\nprogress=continue\n');
    expect(statuses.filter((status) => status.outputId === 'youtube' && status.state === 'live')).toHaveLength(0);

    output.reportStatus(id, { state: 'live' });
    children[1]!.fail();
    await output.write(id, chunk('media-during-reconnect'));
    await waitFor(() => children.length === 3);
    await output.write(id, chunk('fresh-header'), 1);
    children[2]!.stderr.write('bitrate=1000kbits/s\nprogress=continue\n');

    expect(statuses.filter((status) => status.outputId === 'youtube' && status.state === 'live')).toHaveLength(2);
    await output.stop(id);
  });

  it('flags discarded outage media once and keeps the flag after a fresh capture starts', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(Number.POSITIVE_INFINITY, 10_000);
    await output.write(id, chunk('h'));
    children[0]!.emit('error', new Error('transient encoder error'));
    await output.write(id, chunk('aaa'));
    await output.write(id, chunk('bbb'));
    await output.write(id, chunk('ccc'));

    const flagged = statuses.filter((status) => status.dataLoss);
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({ state: 'connecting', message: 'Video sent during reconnection was discarded.' });
    await vi.advanceTimersByTimeAsync(10_000);
    await output.write(id, chunk('fresh-header'), 1);
    children[1]!.stderr.write('progress=continue\n');
    expect(statuses.at(-1)).toMatchObject({ state: 'live', dataLoss: true });
    await output.stop(id);
    expect(statuses.at(-1)).toMatchObject({ state: 'stopped' });
    expect(statuses.at(-1)?.dataLoss).toBeUndefined();
  });

  it('rejects invalid or future capture generations', async () => {
    const { output, id } = harness();
    for (const generation of [-1, 1, 0.5, '0', null]) {
      await expect(output.write(id, chunk('media'), generation)).rejects.toThrow('capture generation');
    }
    await output.stop(id);
  });

  it('keeps retrying indefinitely with capped, jittered backoff and reports each attempt', async () => {
    vi.useFakeTimers();
    const { output, id, children, statuses } = harness(
      Number.POSITIVE_INFINITY, 1000, undefined, settings, 10_000_000, 'primary', 'transport',
      { maxRetryDelayMs: 4000, retryJitter: 0.25, random: () => 1 },
    );
    await output.write(id, chunk('webm-header'));
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      children.at(-1)!.fail();
      await vi.advanceTimersByTimeAsync(5001);
      expect(children).toHaveLength(attempt + 1);
    }
    const attempts = statuses.filter((status) => status.nextRetryMs !== undefined);
    expect(attempts.map((status) => status.reconnectAttempt)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    expect(attempts.map((status) => status.nextRetryMs).slice(0, 5)).toEqual([1250, 2500, 5000, 5000, 5000]);
    expect(statuses.some((status) => status.state === 'error')).toBe(false);
    await output.stop(id);
  });

  it('killAll terminates every encoder synchronously and clears retry timers', async () => {
    vi.useFakeTimers();
    const { output, id, children } = harness(Number.POSITIVE_INFINITY, 1000);
    await output.write(id, chunk('webm-header'));
    children[0]!.fail();
    output.killAll();
    expect(output.activeCount).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(1);
    const second = harness();
    second.output.killAll();
    expect(second.children[0]!.kill).toHaveBeenCalledOnce();
  });
});

describe('SRT and RIST destination options', () => {
  it.each([
    'srt://h.example:9000?mode=caller&latency=120&passphrase=abc123_X-y',
    'srt://h.example:9000?streamid=live.stream-1',
    'rist://h.example:9001?buffer_size=2000&fifo_size=1024',
    'srt://h.example:9000',
  ])('accepts %s', (destination) => {
    expect(validateDestination(destination)).toContain(destination.split('?')[0]);
  });

  it.each([
    ['unknown key', 'srt://h.example:9000?protocol_whitelist=file'],
    ['file injection', 'srt://h.example:9000?filename=/etc/passwd'],
    ['repeated key', 'srt://h.example:9000?mode=caller&mode=listener'],
    ['encoded separator in value', 'srt://h.example:9000?mode=caller%26latency%3D1'],
    ['shell metacharacters', 'srt://h.example:9000?streamid=a;rm'],
    ['quote in value', 'srt://h.example:9000?streamid=%22x'],
    ['space in value', 'srt://h.example:9000?streamid=a%20b'],
    ['rist unknown key', 'rist://h.example:9001?foo=1'],
    ['srt key on rist', 'rist://h.example:9001?latency=1'],
  ])('rejects %s', (_reason, destination) => {
    expect(() => validateDestination(destination)).toThrow();
  });
});
