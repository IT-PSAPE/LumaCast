// @vitest-environment node
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamOutputSettings } from '@lumacast/stream-model';
import type { StreamOutput } from '../../../../packages/stream-host/src/stream-output';
import { YouTubeLiveService } from '../../../../packages/stream-host/src/youtube-live';

vi.mock('node:http', () => ({ createServer: vi.fn() }));
const files = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async (name: string) => {
    const value = files.get(name);
    if (value === undefined) throw new Error('File not found');
    return value;
  }),
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async (name: string, value: string) => { files.set(name, value); }),
  rename: vi.fn(async (from: string, to: string) => {
    const value = files.get(from);
    if (value === undefined) throw new Error('File not found');
    files.set(to, value);
    files.delete(from);
  }),
  rm: vi.fn(async (name: string) => { files.delete(name); }),
}));
vi.mock('../../../../packages/stream-host/src/secure-storage', () => ({ electronSecureStorage: {} }));

const settings: StreamOutputSettings = {
  width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 23, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value),
  decryptString: (value: Buffer) => value.toString(),
};

function storeAccount(channel = 'channel', expiresAt = Date.now() + 3_600_000): void {
  const auth = { tokens: { accessToken: `access-${channel}`, refreshToken: `refresh-${channel}`, expiresAt }, account: { channelId: channel, channelTitle: 'Channel' } };
  files.set(path.join('/unused', 'youtube-auth.json'), JSON.stringify({ version: 1, encrypted: Buffer.from(JSON.stringify(auth)).toString('base64') }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function createService(fetcher: typeof fetch, openExternal = vi.fn(async (_url: string): Promise<void> => undefined)) {
  const output = { start: vi.fn(() => 'output'), stop: vi.fn(async () => undefined), reportStatus: vi.fn() };
  const service = new YouTubeLiveService('/unused', output as unknown as StreamOutput, 'client', openExternal, fetcher, storage);
  return { service, output, openExternal };
}

class SimulatedServer extends EventEmitter {
  close = vi.fn();
  listen = vi.fn((_port: number, _host: string, callback: () => void) => { callback(); return this; });
  address = () => ({ port: 4321 });

  constructor(private readonly handler: (request: IncomingMessage, response: ServerResponse) => void) { super(); }

  request(url: string): number {
    let status = 0;
    const response = {
      writeHead: (value: number) => { status = value; },
      end: () => undefined,
    };
    const request = { method: 'GET', url, headers: { host: '127.0.0.1:4321' }, socket: { localAddress: '127.0.0.1', localPort: 4321 } };
    this.handler(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return status;
  }
}

let servers: SimulatedServer[];
beforeEach(() => {
  servers = [];
  files.clear();
  storeAccount();
  vi.mocked(createServer).mockImplementation(((handler: (request: IncomingMessage, response: ServerResponse) => void) => {
    const server = new SimulatedServer(handler);
    servers.push(server);
    return server;
  }) as unknown as typeof createServer);
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('YouTube lifecycle', () => {
  it('does not let a refresh for a disconnected account overwrite a new sign-in', async () => {
    storeAccount('account-a', 0);
    const refreshRequested = deferred<void>();
    const refreshResponse = deferred<Response>();
    const revokeRequested = deferred<void>();
    const revokeResponse = deferred<Response>();
    const browserOpened = deferred<void>();
    const openExternal = vi.fn(async (_url: string): Promise<void> => { browserOpened.resolve(); });
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/revoke')) { revokeRequested.resolve(); return revokeResponse.promise; }
      if (url.includes('/token')) {
        if (new URLSearchParams(String(init?.body)).get('grant_type') === 'refresh_token') {
          refreshRequested.resolve();
          return refreshResponse.promise;
        }
        return json({ access_token: 'access-b', refresh_token: 'refresh-b' });
      }
      if (url.includes('/channels?')) return json({ items: [{ id: 'account-b', snippet: { title: 'B' } }] });
      throw new Error(`Unexpected request ${url}`);
    }) as typeof fetch;
    const { service } = createService(fetcher, openExternal);
    const stale = expect(service.listBroadcasts()).rejects.toThrow('account changed');
    await refreshRequested.promise;
    const disconnecting = service.disconnect();
    await revokeRequested.promise;
    expect(await service.getAccount()).toBeNull();
    const connecting = service.connect();
    expect(servers).toHaveLength(0);
    revokeResponse.resolve(json({}));
    await disconnecting;
    await browserOpened.promise;
    const authUrl = new URL(openExternal.mock.calls[0]![0]);
    servers[0]!.request(`/oauth2callback?${new URLSearchParams({ state: authUrl.searchParams.get('state')!, code: 'code' })}`);
    await expect(connecting).resolves.toEqual({ channelId: 'account-b', channelTitle: 'B' });
    refreshResponse.resolve(json({ access_token: 'stale-a', refresh_token: 'rotated-a' }));
    await stale;
    expect(await service.getAccount()).toEqual({ channelId: 'account-b', channelTitle: 'B' });
  });

  it('rejects a refresh if the stored channel changed independently', async () => {
    storeAccount('account-a', 0);
    const requested = deferred<void>();
    const response = deferred<Response>();
    const fetcher = vi.fn(async () => { requested.resolve(); return response.promise; }) as typeof fetch;
    const { service } = createService(fetcher);
    const stale = expect(service.listBroadcasts()).rejects.toThrow('account changed');
    await requested.promise;
    storeAccount('account-b');
    response.resolve(json({ access_token: 'stale-a' }));
    await stale;
    expect(await service.getAccount()).toEqual({ channelId: 'account-b', channelTitle: 'Channel' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('removes credentials when disconnect races a pending refresh write', async () => {
    storeAccount('account-a', 0);
    const writing = deferred<void>();
    const writeDone = deferred<void>();
    vi.mocked(writeFile).mockImplementationOnce((async () => { writing.resolve(); await writeDone.promise; }) as typeof writeFile);
    const fetcher = vi.fn(async () => json({ access_token: 'new-a' })) as typeof fetch;
    const { service } = createService(fetcher);
    const stale = expect(service.listBroadcasts()).rejects.toThrow('account changed');
    await writing.promise;
    const disconnecting = service.disconnect();
    writeDone.resolve();
    await Promise.all([stale, disconnecting]);
    expect(await service.getAccount()).toBeNull();
    expect(files.size).toBe(0);
  });

  it('keeps the OAuth listener open after unrelated requests and completes a valid callback', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => String(input).includes('/token')
      ? json({ access_token: 'access', refresh_token: 'refresh' })
      : json({ items: [{ id: 'channel', snippet: { title: 'Channel' } }] })) as typeof fetch;
    const { service, openExternal } = createService(fetcher);
    const connecting = service.connect();
    const server = servers[0]!;
    const authUrl = new URL(openExternal.mock.calls[0]![0]);
    expect(server.request('/favicon.ico')).toBe(404);
    expect(server.close).not.toHaveBeenCalled();
    expect(service.connect()).toBe(connecting);
    expect(server.request(`/oauth2callback?${new URLSearchParams({ state: authUrl.searchParams.get('state')!, code: 'code' })}`)).toBe(200);
    await expect(connecting).resolves.toEqual({ channelId: 'channel', channelTitle: 'Channel' });
    expect(server.close).toHaveBeenCalledOnce();
  });

  it('settles invalid callbacks, permits retry, and closes sign-in on shutdown', async () => {
    const { service } = createService(vi.fn() as typeof fetch);
    const connecting = service.connect();
    const rejected = expect(connecting).rejects.toThrow('could not be verified');
    expect(servers[0]!.request('/oauth2callback?state=wrong&code=code')).toBe(400);
    await rejected;
    expect(servers[0]!.close).toHaveBeenCalledOnce();
    const retry = service.connect();
    const cancelled = expect(retry).rejects.toThrow('cancelled');
    await service.stopAll();
    await cancelled;
    expect(servers[1]!.close).toHaveBeenCalledOnce();
  });

  it('settles a browser failure and the sign-in deadline', async () => {
    vi.useFakeTimers();
    const openExternal = vi.fn(async (_url: string): Promise<void> => { throw new Error('browser unavailable'); });
    const { service } = createService(vi.fn() as typeof fetch, openExternal);
    await expect(service.connect()).rejects.toThrow('browser unavailable');
    expect(servers[0]!.close).toHaveBeenCalledOnce();
    openExternal.mockResolvedValue(undefined);
    const timedOut = expect(service.connect()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(300_000);
    await timedOut;
    expect(servers[1]!.close).toHaveBeenCalledOnce();
  });

  it('cancels a delayed start at shutdown and ignores a late provider response', async () => {
    const requested = deferred<void>();
    const response = deferred<Response>();
    const fetcher = vi.fn(async () => { requested.resolve(); return response.promise; }) as typeof fetch;
    const { service, output } = createService(fetcher);
    const starting = service.startBroadcast('broadcast-1', settings);
    const cancelled = expect(starting).rejects.toThrow('cancelled');
    await requested.promise;
    await service.stopAll();
    await cancelled;
    response.resolve(json({ items: [{ id: 'broadcast-1', status: { lifeCycleStatus: 'ready' }, contentDetails: { boundStreamId: 'stream-1' } }] }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(output.start).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.mocked(fetcher).mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('bounds a start even if the provider ignores cancellation', async () => {
    vi.useFakeTimers();
    const requested = deferred<void>();
    const fetcher = vi.fn(async () => { requested.resolve(); return new Promise<Response>(() => undefined); }) as typeof fetch;
    const { service, output } = createService(fetcher);
    const timedOut = expect(service.startBroadcast('broadcast-1', settings)).rejects.toThrow('timed out');
    await requested.promise;
    await vi.advanceTimersByTimeAsync(30_000);
    await timedOut;
    expect(output.start).not.toHaveBeenCalled();
  });

  it('awaits completion on shutdown and cannot transition after a delayed monitor response', async () => {
    const monitorRequested = deferred<void>();
    const monitorResponse = deferred<Response>();
    const completionRequested = deferred<void>();
    const completionResponse = deferred<Response>();
    const calls: string[] = [];
    let stateReads = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url.toString());
      if (url.pathname.endsWith('/liveStreams') && url.searchParams.get('part') === 'id,cdn,status') {
        return json({ items: [{ id: 'stream-1', cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com:443/live2', streamName: 'key' } } }] });
      }
      if (url.pathname.endsWith('/liveStreams')) return json({ items: [{ status: { streamStatus: 'active' } }] });
      if (url.pathname.endsWith('/liveBroadcasts') && url.searchParams.get('part') === 'id,snippet,status,contentDetails') {
        return json({ items: [{ id: 'broadcast-1', status: { lifeCycleStatus: 'ready' }, contentDetails: { boundStreamId: 'stream-1' } }] });
      }
      if (url.pathname.endsWith('/liveBroadcasts')) {
        stateReads += 1;
        if (stateReads === 1) { monitorRequested.resolve(); return monitorResponse.promise; }
        return json({ items: [{ id: 'broadcast-1', status: { lifeCycleStatus: 'live' } }] });
      }
      if (url.pathname.endsWith('/liveBroadcasts/transition') && init?.method === 'POST') {
        completionRequested.resolve();
        return completionResponse.promise;
      }
      throw new Error(`Unexpected request ${url}`);
    }) as typeof fetch;
    const { service, output } = createService(fetcher);
    await expect(service.startBroadcast('broadcast-1', settings)).resolves.toBe('output');
    await monitorRequested.promise;
    let stopped = false;
    const stopping = service.stopAll().then(() => { stopped = true; });
    await completionRequested.promise;
    expect(stopped).toBe(false);
    const repeatedStop = service.stopStreaming('output');
    completionResponse.resolve(json({ status: { lifeCycleStatus: 'complete' } }));
    await Promise.all([stopping, repeatedStop]);
    monitorResponse.resolve(json({ items: [{ status: { lifeCycleStatus: 'ready' } }] }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(output.stop).toHaveBeenCalledOnce();
    expect(output.reportStatus).not.toHaveBeenCalled();
    expect(calls.filter((url) => url.includes('/transition?'))).toHaveLength(1);
    expect(calls.some((url) => url.includes('broadcastStatus=complete'))).toBe(true);
  });

  it('bounds remote completion and retries it before starting another stream', async () => {
    vi.useFakeTimers();
    const monitorRequested = deferred<void>();
    const completionRequested = deferred<void>();
    let completionReads = 0;
    let starts = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/liveBroadcasts') && url.searchParams.get('part') === 'id,snippet,status,contentDetails') {
        starts += 1;
        return json({ items: [{ id: 'broadcast-1', contentDetails: { boundStreamId: 'stream-1' } }] });
      }
      if (url.pathname.endsWith('/liveStreams') && url.searchParams.get('part') === 'id,cdn,status') {
        return json({ items: [{ id: 'stream-1', cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com:443/live2', streamName: 'key' } } }] });
      }
      if (url.pathname.endsWith('/liveStreams')) { monitorRequested.resolve(); return new Promise<Response>(() => undefined); }
      if (url.pathname.endsWith('/liveBroadcasts')) {
        completionReads += 1;
        if (completionReads === 1) { completionRequested.resolve(); return new Promise<Response>(() => undefined); }
        return json({ items: [{ id: 'broadcast-1', status: { lifeCycleStatus: 'live' } }] });
      }
      if (url.pathname.endsWith('/liveBroadcasts/transition') && init?.method === 'POST') return json({ status: { lifeCycleStatus: 'complete' } });
      throw new Error(`Unexpected request ${url}`);
    }) as typeof fetch;
    const { service, output } = createService(fetcher);
    await service.startBroadcast('broadcast-1', settings);
    await monitorRequested.promise;
    const timedOut = expect(service.stopAll()).rejects.toThrow('Check YouTube Studio');
    await completionRequested.promise;
    await vi.advanceTimersByTimeAsync(8000);
    await timedOut;
    expect(starts).toBe(1);
    await expect(service.startBroadcast('broadcast-1', settings)).resolves.toBe('output');
    expect(completionReads).toBe(2);
    expect(starts).toBe(2);
    expect(output.stop).toHaveBeenCalledTimes(2);
    await service.stopAll();
  });

  it('waits for an already submitted transition before completing the broadcast', async () => {
    vi.useFakeTimers();
    const transitionRequested = deferred<void>();
    const transitionResponse = deferred<Response>();
    const statuses = ['ready', 'ready', 'liveStarting', 'live'];
    const transitions: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/liveBroadcasts') && url.searchParams.get('part') === 'id,snippet,status,contentDetails') {
        return json({ items: [{ id: 'broadcast-1', contentDetails: { boundStreamId: 'stream-1', monitorStream: { enableMonitorStream: false } } }] });
      }
      if (url.pathname.endsWith('/liveStreams') && url.searchParams.get('part') === 'id,cdn,status') {
        return json({ items: [{ id: 'stream-1', cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com:443/live2', streamName: 'key' } } }] });
      }
      if (url.pathname.endsWith('/liveStreams')) return json({ items: [{ status: { streamStatus: 'active' } }] });
      if (url.pathname.endsWith('/liveBroadcasts')) return json({ items: [{ status: { lifeCycleStatus: statuses.shift() } }] });
      if (url.pathname.endsWith('/liveBroadcasts/transition') && init?.method === 'POST') {
        const target = url.searchParams.get('broadcastStatus')!;
        transitions.push(target);
        if (target === 'live') { transitionRequested.resolve(); return transitionResponse.promise; }
        return json({ status: { lifeCycleStatus: 'complete' } });
      }
      throw new Error(`Unexpected request ${url}`);
    }) as typeof fetch;
    const { service, output } = createService(fetcher);
    await service.startBroadcast('broadcast-1', settings);
    await transitionRequested.promise;
    const stopping = service.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    await stopping;
    transitionResponse.resolve(json({ status: { lifeCycleStatus: 'liveStarting' } }));
    await Promise.resolve();
    expect(transitions).toEqual(['live', 'complete']);
    expect(output.reportStatus).not.toHaveBeenCalled();
  });
});
