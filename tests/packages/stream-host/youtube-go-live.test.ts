import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamOutputSettings } from '@lumacast/stream-model';
import { YouTubeLiveService } from '../../../packages/stream-host/src/youtube-live';
import { providerErrorMessage } from '../../../packages/stream-studio/src/shared/provider-error';

vi.mock('electron', () => ({ app: { isPackaged: false }, safeStorage: {} }));

const settings: StreamOutputSettings = {
  width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

const refusal = (status: number, reason: string, message = reason) =>
  Response.json({ error: { message, errors: [{ reason }] } }, { status });

interface Setup {
  address?: string;
  contentDetails?: Record<string, unknown>;
  scheduledStartTime?: string;
  /** What YouTube answers to each transition, in order. Afterwards every one succeeds. */
  transitions?: Array<() => Response>;
  streamExists?: boolean;
}

function setup({ address = 'rtmps://a.rtmps.youtube.com/live2', contentDetails = {}, scheduledStartTime, transitions = [], streamExists = true }: Setup = {}) {
  const calls: string[] = [];
  let state = 'ready';
  const stream = { id: 'stream', cdn: { frameRate: '30fps', ingestionInfo: { rtmpsIngestionAddress: address, streamName: 'key' } }, status: { streamStatus: 'active' } };
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const resource = url.pathname.split('/v3/')[1]!;
    if (resource === 'liveBroadcasts/transition') {
      const target = url.searchParams.get('broadcastStatus')!;
      calls.push(target);
      const answer = transitions.shift();
      if (answer) return answer();
      state = target;
      return Response.json({});
    }
    if (resource === 'liveBroadcasts/bind') { calls.push(`bind ${url.searchParams.get('streamId')}`); return Response.json({}); }
    if (resource === 'liveBroadcasts') {
      const wanted = url.searchParams.get('broadcastStatus');
      if (wanted === 'active' ? state !== 'live' : wanted === 'upcoming' && state !== 'ready') return Response.json({ items: [] });
      if (state === 'deleted') return Response.json({ items: [] });
      return Response.json({ items: [{
        id: 'broadcast', snippet: { title: 'Sunday', scheduledStartTime }, status: { lifeCycleStatus: state },
        contentDetails: { boundStreamId: 'stream', monitorStream: { enableMonitorStream: false }, ...contentDetails },
      }] });
    }
    if (init?.method === 'POST') return Response.json({ ...stream, id: 'new-stream' });
    return Response.json({ items: streamExists || url.searchParams.get('id') !== 'stream' ? [stream] : [] });
  });
  const output = { start: vi.fn((..._start: unknown[]) => 'output'), stop: vi.fn(async () => undefined), reportStatus: vi.fn() };
  const service = new YouTubeLiveService('/unused', output as never, 'client', vi.fn(), fetcher as never);
  vi.spyOn(service as unknown as { getUsableAuth: () => Promise<unknown> }, 'getUsableAuth')
    .mockResolvedValue({ tokens: { accessToken: 'a', refreshToken: 'r', expiresAt: Infinity }, account: { channelId: 'c', channelTitle: 'C' } });
  const shown = () => {
    const last = output.reportStatus.mock.lastCall?.[1] as { state: string; message?: string } | undefined;
    return last?.state === 'error' ? providerErrorMessage('YouTube', last.message, 'fallback') : last?.state;
  };
  /** What the output tells about its connection. */
  const connection = (connected: boolean) => (output.start.mock.lastCall![4] as (connected: boolean) => void)(connected);
  const goLive = async () => {
    await service.startBroadcast('broadcast', settings);
    connection(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(shown()).toBe('live');
  };
  return { service, output, fetcher, calls, shown, connection, goLive, setState: (next: string) => { state = next; }, setStreamStatus: (next: string) => { stream.status.streamStatus = next; } };
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => providerErrorMessage('YouTube', error, 'fallback'));

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-03T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('starting a YouTube stream', () => {
  // YouTube's documentation only says to connect on port 443, not that the address names it.
  it.each(['rtmps://a.rtmps.youtube.com/live2', 'rtmps://a.rtmps.youtube.com:443/live2'])('streams to %s', async (address) => {
    const { service, output } = setup({ address });
    await service.startBroadcast('broadcast', settings);
    expect(output.start.mock.calls[0]![0]).toBe('rtmps://a.rtmps.youtube.com:443/live2/key');
  });

  it.each(['rtmp://a.rtmp.youtube.com/live2', 'rtmps://example.com/live2', 'rtmps://a.rtmps.youtube.com:1935/live2'])('refuses %s and says so', async (address) => {
    const { service, output } = setup({ address });
    expect(await failure(service.startBroadcast('broadcast', settings))).toBe(`LumaCast cannot stream to the address YouTube gave: ${address}`);
    expect(output.start).not.toHaveBeenCalled();
  });

  it('gives the broadcast a new stream when its stream key was deleted', async () => {
    const { service, output, calls } = setup({ streamExists: false });
    await service.startBroadcast('broadcast', settings);
    expect(calls).toContain('bind new-stream');
    expect(output.start).toHaveBeenCalledOnce();
  });

  it('shows what YouTube says when it refuses', async () => {
    const { service, fetcher } = setup();
    fetcher.mockResolvedValueOnce(refusal(400, 'invalidValue', 'Invalid <a href="https://example.com">value</a>'));
    expect(await failure(service.startBroadcast('broadcast', settings))).toBe('YouTube refused the request: Invalid value');
  });
});

describe('going live on YouTube', () => {
  it('keeps trying when YouTube is not ready, busy or out of reach', async () => {
    const { service, calls, shown } = setup({ transitions: [
      () => refusal(403, 'errorStreamInactive'),
      () => new Response('<html>busy</html>', { status: 503 }),
      () => { throw new TypeError('fetch failed'); },
      () => refusal(403, 'invalidTransition'),
    ] });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toEqual(['live', 'live', 'live', 'live', 'live']);
    expect(shown()).toBe('live');
  });

  it('survives an outage of the sign-in service', async () => {
    const { service, shown } = setup({ transitions: [() => new Response('{}', { status: 401 })] });
    const tokens = vi.spyOn(service as unknown as { requestTokens: () => Promise<unknown> }, 'requestTokens');
    const outage = (service as unknown as { fetcher: unknown; requestTokens: (phase: string, form: object) => Promise<unknown> });
    const { fetcher } = outage;
    outage.fetcher = async () => new Response('busy', { status: 502 });
    const error: unknown = await outage.requestTokens('refresh', {}).catch((reason: unknown) => reason);
    outage.fetcher = fetcher;
    tokens.mockRejectedValueOnce(error);
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown()).toBe('live');
  });

  it('accepts that the stream is already on its way', async () => {
    const { service, shown, setState } = setup({ transitions: [() => { setState('liveStarting'); return refusal(403, 'redundantTransition'); }] });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(3000);
    setState('live');
    await vi.advanceTimersByTimeAsync(3000);
    expect(shown()).toBe('live');
  });

  it.each([
    ['concurrentBroadcastsExceedLimit', 'This channel already has as many live streams as YouTube allows. End one in YouTube Studio, then try again.'],
    ['quotaExceeded', 'LumaCast has reached its daily YouTube limit. Try again tomorrow, or stream with a stream key.'],
    ['insufficientLivePermissions', 'YouTube denied access. Reconnect your account or check that the channel is eligible for live streaming.'],
    ['modificationNotAllowed', 'YouTube refused the request: modificationNotAllowed'],
  ])('stops at once for %s and names the reason', async (reason, message) => {
    const { service, output, calls, shown } = setup({ transitions: [() => refusal(403, reason)] });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(100);
    expect(shown()).toBe(message);
    expect(calls.filter((call) => call === 'live')).toHaveLength(1);
    expect(output.stop).toHaveBeenCalledWith('output');
  });

  it('can start again after YouTube refused', async () => {
    const { service, output, shown } = setup({ transitions: [() => refusal(403, 'liveStreamingNotEnabled')] });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(100);
    expect(shown()).not.toBe('live');
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(5000);
    expect(output.start).toHaveBeenCalledTimes(2);
    expect(shown()).toBe('live');
  });

  it('survives an answer that is cut off, and does not blame it later', async () => {
    const { service, fetcher, calls, shown, setStreamStatus } = setup();
    setStreamStatus('inactive');
    await service.startBroadcast('broadcast', settings);
    fetcher.mockResolvedValueOnce({ ok: true, status: 200, text: async () => { throw new TypeError('terminated'); } } as never);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(calls).toEqual([]);
    expect(shown()).toBe('YouTube has not received video yet. Check the encoder connection, then try again.');
  });

  it('gives up with the last refusal, having asked sparingly', async () => {
    const { service, calls, shown } = setup({ transitions: Array.from({ length: 200 }, () => () => refusal(403, 'errorStreamInactive')) });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(shown()).toBe('YouTube has not received video yet. Check the encoder connection, then try again.');
    // Each one costs as much of the daily limit as fifty other requests.
    expect(calls.length).toBeLessThan(40);
  });

  it('goes through the preview when the stream has one', async () => {
    const { service, calls, shown } = setup({ contentDetails: { monitorStream: { enableMonitorStream: true } } });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(['testing', 'live']);
    expect(shown()).toBe('live');
  });

  it('leaves a stream that starts itself alone, then starts it when it does not', async () => {
    const { service, calls, shown } = setup({ contentDetails: { enableAutoStart: true } });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(['live']);
    expect(shown()).toBe('live');
  });

  it('says it is ready while it waits for the scheduled time', async () => {
    const { service, output, calls, shown } = setup({ scheduledStartTime: '2027-01-03T10:05:00Z' });
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([]);
    expect(output.reportStatus).toHaveBeenLastCalledWith('output', { state: 'connecting', startsAt: Date.parse('2027-01-03T10:05:00Z') });
    await vi.advanceTimersByTimeAsync(250_000);
    expect(shown()).toBe('live');
  });

  it('goes live before the scheduled time when asked to, and only then', async () => {
    const { service, output, calls, shown, connection } = setup({ scheduledStartTime: '2027-01-03T18:00:00Z' });
    const id = await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(60_000);
    service.goLiveNow('another');
    // An outage meanwhile is not covered up, and it says so again once video arrives.
    connection(false);
    output.reportStatus.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(output.reportStatus).not.toHaveBeenCalled();
    connection(true);
    expect(output.reportStatus).toHaveBeenLastCalledWith(id, { state: 'connecting', startsAt: Date.parse('2027-01-03T18:00:00Z') });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([]);
    service.goLiveNow(id);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(shown()).toBe('live');
    service.goLiveNow(id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual(['live']);
  });
});

describe('keeping and ending a YouTube stream', () => {
  const offered = async (service: YouTubeLiveService) => (await service.listBroadcasts()).map(({ id }) => id);

  it('leaves the stream open while the connection is lost, and never offers it once it is over', async () => {
    const { service, output, calls, connection, goLive, shown } = setup();
    expect(await offered(service)).toEqual(['broadcast']);
    await goLive();
    connection(false);
    await vi.advanceTimersByTimeAsync(60_000);
    connection(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(['live']);
    expect(shown()).toBe('live');
    expect(output.stop).not.toHaveBeenCalled();
    // It can be taken up again after a crash, too.
    expect(await offered(service)).toEqual(['broadcast']);

    expect(await service.stopStreaming('output')).toBe(true);
    expect(calls).toEqual(['live', 'complete']);
    expect(await offered(service)).toEqual([]);
    // The renderer may ask to stop what the host has already ended.
    expect(await service.stopStreaming('output')).toBe(true);
  });

  it('keeps an ended stream off the list while YouTube still shows it', async () => {
    const { service, goLive, setState } = setup();
    await goLive();
    await service.stopStreaming('output');
    setState('live');
    expect(await offered(service)).toEqual([]);
  });

  it('can start a stream again that was cancelled before it went live', async () => {
    const { service, output, setStreamStatus } = setup();
    setStreamStatus('inactive');
    await service.startBroadcast('broadcast', settings);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await service.stopStreaming('output')).toBe(false);
    expect(await offered(service)).toEqual(['broadcast']);
    await service.startBroadcast('broadcast', settings);
    expect(output.start).toHaveBeenCalledTimes(2);
  });

  it.each(['complete', 'revoked', 'deleted'])('stops sending when the stream is %s on YouTube during an outage', async (state) => {
    const { service, output, connection, goLive, shown, setState } = setup();
    await goLive();
    setState(state);
    connection(false);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(shown()).toBe('The stream has ended. It was ended on YouTube.');
    expect(output.stop).toHaveBeenCalledWith('output');
    expect(await service.stopStreaming('output')).toBe(true);
    expect(await offered(service)).toEqual([]);
  });

  it('notices while it looks up the viewers that the stream was ended on YouTube', async () => {
    const { service, goLive, shown, setState } = setup();
    await goLive();
    await service.getLiveDetails('broadcast');
    expect(shown()).toBe('live');
    setState('complete');
    await service.getLiveDetails('broadcast');
    expect(shown()).toBe('The stream has ended. It was ended on YouTube.');
  });

  it('is not misled by a single answer without the stream', async () => {
    const { service, fetcher, goLive, calls, shown } = setup();
    await goLive();
    fetcher.mockResolvedValueOnce(Response.json({ items: [] }));
    await service.getLiveDetails('broadcast');
    fetcher.mockResolvedValueOnce(Response.json({ items: [] }));
    await service.getLiveDetails('broadcast');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(shown()).toBe('live');
    expect(calls).toEqual(['live']);
  });

  it('ends the stream even when YouTube first answers without it', async () => {
    const { service, fetcher, goLive, calls } = setup();
    await goLive();
    fetcher.mockResolvedValueOnce(Response.json({ items: [] }));
    const stopping = service.stopStreaming('output');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await stopping).toBe(true);
    expect(calls).toEqual(['live', 'complete']);
  });

  it('leaves a stream that was live already alone until it is live from here', async () => {
    const { service, calls, goLive, setState, setStreamStatus, shown } = setup();
    setState('live');
    // Active: another encoder sends to it, or YouTube has not noticed yet that the last one is gone.
    for (const status of ['inactive', 'active']) {
      setStreamStatus(status);
      await service.startBroadcast('broadcast', settings);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(shown()).not.toBe('live');
      expect(await service.stopStreaming('output')).toBe(false);
      expect(calls).toEqual([]);
      expect(await offered(service)).toEqual(['broadcast']);
    }
    await goLive();
    expect(await service.stopStreaming('output')).toBe(true);
    expect(calls).toEqual(['complete']);
  });

  it('can take a live stream up again after its page crashed', async () => {
    const { service, calls, goLive } = setup();
    await goLive();
    service.leaveOpen();
    await service.stopAll();
    expect(calls).toEqual(['live']);
    expect(await offered(service)).toEqual(['broadcast']);
    await goLive();
  });

  it('still ends the one the operator ended when the page crashes', async () => {
    const { service, calls, goLive, fetcher } = setup();
    await goLive();
    fetcher.mockResolvedValueOnce(refusal(400, 'invalidValue'));
    await expect(service.stopStreaming('output')).rejects.toThrow();
    service.leaveOpen();
    await service.stopAll();
    expect(calls).toEqual(['live', 'complete']);
  });

  it('refuses one that is already over and takes it off the list', async () => {
    const { service, setState } = setup();
    setState('complete');
    expect(await failure(service.startBroadcast('broadcast', settings))).toBe('This YouTube stream has ended. Choose another stream.');
    setState('ready');
    expect(await offered(service)).toEqual([]);
  });

  it('says what it is waiting for', async () => {
    const { service, output, connection, setStreamStatus } = setup();
    setStreamStatus('inactive');
    await service.startBroadcast('broadcast', settings);
    connection(true);
    expect(output.reportStatus).toHaveBeenLastCalledWith('output', { state: 'connecting', message: 'Sending video to YouTube' });
    setStreamStatus('active');
    await vi.advanceTimersByTimeAsync(500);
    expect(output.reportStatus).toHaveBeenCalledWith('output', { state: 'connecting', message: 'YouTube is starting the stream' });
  });
});
