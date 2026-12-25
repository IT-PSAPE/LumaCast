import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig, type AgentConfig, type AgentConfigUpdate } from '@lumacast/agent-model';
import { AGENT_ACTION_EVENTS, toolNameForAction, type AgentActionResponse } from '@lumacast/protocol';
import { McpService } from '../../../apps/cast/main/mcp/mcp-service-proxy';
import { AgentActionBroker } from '../../../apps/cast/main/agent/action-broker';
import { hashMcpToken } from '../../../apps/cast/main/agent/permission-policy';
import type { McpCallResult } from '@lumacast/agent-host';
import type { McpCallTarget, McpHostCommand, McpHostEvent } from '../../../apps/cast/main/mcp/mcp-host-protocol';

// How `McpService` drives its host and answers calls, with the host faked. What
// an app sees end to end is covered in `mcp-connected-apps.test.ts`.
const electron = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock('electron', () => ({ utilityProcess: { fork: electron.fork } }));

const KEY_HASH = hashMcpToken('test-only-key');

class Host extends EventEmitter {
  readonly sent: McpHostCommand[] = [];
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = vi.fn();
  postMessage(command: McpHostCommand) { this.sent.push(command); }
  receive(event: McpHostEvent) { this.emit('message', event); }
  open(sessionId = 'session', canAsk = false) {
    this.receive({ type: 'session-opened', sessionId, tokenHash: KEY_HASH, appName: 'Codex', canAsk });
  }
}

function setup(options: { electronFork?: boolean; broker?: AgentActionBroker; window?: unknown } = {}) {
  let config = createDefaultAgentConfig();
  config.mcp = { enabled: true, port: 8787, keyHash: KEY_HASH, apps: [] };
  const configStore = {
    load: () => config,
    update: vi.fn((patch: AgentConfigUpdate) => {
      config = { ...config, ...patch, mcp: { ...config.mcp, ...patch.mcp } } as AgentConfig;
      return config;
    }),
    setPermissions: vi.fn((ruleSet: 'chat' | 'apps', rules: object) => {
      config = { ...config, permissions: { ...config.permissions, [ruleSet]: { ...config.permissions[ruleSet], ...rules } } };
      return config;
    }),
  };
  let key: string | null = 'test-only-key';
  const keyStore = { getKey: vi.fn(() => key), setKey: vi.fn((next: string) => { key = next; }) };
  const hosts: Host[] = [];
  const request = vi.fn(async (_input: unknown, _options: { signal: AbortSignal }): Promise<AgentActionResponse> =>
    ({ requestId: 'action', outcome: 'succeeded', result: { value: 1 } }));
  const beginBatch = vi.fn(() => 'batch');
  const endBatch = vi.fn();
  let window: unknown = options.window ?? { isDestroyed: () => false };
  const fork = vi.fn(() => {
    const host = new Host();
    hosts.push(host);
    return host as never;
  });
  const service = new McpService({
    configStore, keyStore,
    broker: options.broker ?? { request, beginBatch, endBatch },
    getWindow: () => window as never,
    getSnapshot: async () => ({
      playlists: [{ id: 'p1', name: 'Sunday' }],
      mediaAssets: [{ id: 'sky', name: 'Sky' }],
      overlays: [{ id: 'o1', name: 'Lower Third' }],
      lyrics: [{ id: 'l1', title: 'Morning Light' }],
      slides: [{ id: 's1', lyricId: 'l1', order: 2 }],
    }) as never,
    hostModulePath: '/fake/mcp-host.js',
    fork: options.electronFork ? undefined : fork,
  });
  let sequence = 0;
  async function call(target: McpCallTarget, sessionId = 'session'): Promise<McpCallResult> {
    const requestId = String(++sequence);
    const host = hosts.at(-1)!;
    host.receive({ type: 'call', requestId, sessionId, target });
    const find = () => host.sent.find((message) => message.type === 'call-result' && message.requestId === requestId);
    await vi.waitFor(() => expect(find()).toBeDefined(), { interval: 1 });
    return (find() as Extract<McpHostCommand, { type: 'call-result' }>).result;
  }
  async function stop() {
    const stopping = service.stop();
    hosts.at(-1)?.receive({ type: 'stopped' });
    await stopping;
  }
  return {
    service, configStore, keyStore, hosts, request, beginBatch, endBatch, fork, call, stop,
    config: () => config,
    setWindow: (next: unknown) => { window = next; },
  };
}

const tool = (toolName: string, params: unknown = {}): McpCallTarget => ({ kind: 'tool', toolName, params });
const overview = tool(toolNameForAction('project.getOverview'));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('MCP service lifecycle', () => {
  it('starts one host with the key hash only, publishes status and stops cleanly', async () => {
    const { service, hosts, fork, keyStore, stop } = setup();
    const listener = vi.fn();
    const unsubscribe = service.onStatus(listener);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    service.onStatus(() => { throw new Error('view gone'); });
    expect(service.status()).toMatchObject({ running: false, endpoint: 'http://127.0.0.1:8787/mcp' });
    await service.start();
    await service.start();
    expect(fork).toHaveBeenCalledExactlyOnceWith('/fake/mcp-host.js', [], { serviceName: 'mcp-host', stdio: 'pipe' });
    const host = hosts[0]!;
    const start = host.sent[0] as Extract<McpHostCommand, { type: 'start' }>;
    expect(start).toMatchObject({
      type: 'start', port: 8787, credentials: [{ kind: 'apps', tokenHash: KEY_HASH }],
      resources: [{ uri: 'lumacast://project/overview' }, { uri: 'lumacast://playlists' }],
    });
    expect(start.instructions).toContain('These tools show you pictures: slide_render, slide_renderContactSheet, preview_render, output_getLive.');
    // Unlocking the key can put a Keychain prompt over the window.
    expect(keyStore.getKey).not.toHaveBeenCalled();
    expect(start.tools.some((entry) => entry.name === toolNameForAction('project.getOverview'))).toBe(true);
    expect(start.tools.some((entry) => entry.name === toolNameForAction('project.getSnapshot'))).toBe(false);
    host.receive({ type: 'ready', port: 12345 });
    expect(service.status()).toMatchObject({ running: true, endpoint: 'http://127.0.0.1:12345/mcp', lastError: null });
    expect(listener).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    unsubscribe();
    await stop();
    host.receive({ type: 'ready', port: 9999 }); // stale
    expect(host.kill).toHaveBeenCalledOnce();
    expect(service.status()).toMatchObject({ running: false, endpoint: 'http://127.0.0.1:8787/mcp' });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('does not start for outside apps when the setting is off', async () => {
    const { service, configStore, fork } = setup();
    configStore.update({ mcp: { enabled: false } });
    await service.start();
    expect(fork).not.toHaveBeenCalled();
  });

  it('reports fork failures, listen errors and unexpected exits, then permits an explicit restart', async () => {
    const { service, hosts, fork, stop } = setup();
    fork.mockImplementationOnce(() => { throw new Error('fork failed'); });
    await service.start();
    expect(service.status().lastError).toBe('fork failed');
    await service.start();
    hosts[0]!.receive({ type: 'error', message: 'listen failed' });
    expect(service.status()).toMatchObject({ running: false, lastError: 'listen failed' });
    expect(hosts[0]!.kill).toHaveBeenCalledOnce();
    await service.start();
    hosts[0]!.receive({ type: 'ready', port: 1111 }); // stale
    hosts[1]!.receive({ type: 'ready', port: 2222 });
    hosts[1]!.receive({ type: 'error', message: 'one request failed' });
    expect(service.status()).toMatchObject({ running: true, lastError: 'one request failed' });
    hosts[1]!.emit('exit', 3);
    expect(service.status()).toMatchObject({ running: false, lastError: expect.stringContaining('exit code 3') });
    await service.start();
    hosts[2]!.receive({ type: 'ready', port: 3333 });
    expect(service.status()).toMatchObject({ running: true, endpoint: 'http://127.0.0.1:3333/mcp', lastError: null });
    const stopping = service.stop();
    hosts[2]!.emit('exit', 0);
    await stopping;
    expect(service.status().lastError).toBeNull();
    await stop();
  });

  it('gives up on a host that never starts listening', async () => {
    vi.useFakeTimers();
    const { service, hosts } = setup();
    const enabling = service.setEnabled(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await enabling).toMatchObject({ enabled: true, running: false, lastError: expect.stringContaining('did not start') });
    expect(hosts[0]!.kill).toHaveBeenCalledOnce();
  });

  it('uses the Electron utility process by default and permits stopping before startup', async () => {
    const { service } = setup({ electronFork: true });
    const host = new Host();
    electron.fork.mockReset().mockReturnValueOnce(host).mockImplementationOnce(() => { throw 'fork unavailable'; });
    await service.stop();
    await service.start();
    expect(electron.fork).toHaveBeenCalledWith('/fake/mcp-host.js', [], { serviceName: 'mcp-host', stdio: 'pipe' });
    const stopping = service.stop();
    host.receive({ type: 'stopped' });
    await stopping;
    await service.start();
    expect(service.status().lastError).toBe('fork unavailable');
  });

  it('times out an unresponsive host and honors stop during a pending restart', async () => {
    vi.useFakeTimers();
    const { service, hosts } = setup();
    await service.start();
    hosts[0]!.kill.mockImplementation(() => { throw new Error('already gone'); });
    const stopping = service.stop();
    const restarting = service.start();
    const cancelling = service.stop();
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all([stopping, restarting, cancelling]);
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.kill).toHaveBeenCalledOnce();
  });

  it('handles host output and failed control messages without changing status', async () => {
    const { service, hosts, stop } = setup();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await service.start();
    const host = hosts[0]!;
    host.stdout.emit('data', Buffer.from('started'));
    host.stderr.emit('data', 'warning');
    expect(log).toHaveBeenCalledWith('[mcp-host] started');
    expect(error).toHaveBeenCalledWith('[mcp-host] warning');
    host.postMessage = () => { throw new Error('channel closed'); };
    await service.start();
    expect(error).toHaveBeenCalledWith('[McpService] Failed to post to host:', expect.any(Error));
    await stop();
  });
});

describe('MCP service key', () => {
  it('makes a new key when none was copied yet or the stored one was revoked', async () => {
    const { service, configStore, keyStore, config, hosts, stop } = setup();
    await service.start();
    expect(service.connectInstruction('instruction')).toContain('Bearer test-only-key');
    expect(keyStore.setKey).not.toHaveBeenCalled();
    configStore.update({ mcp: { keyHash: null } });
    const text = service.connectInstruction('instruction');
    expect(text).not.toContain('test-only-key');
    expect(config().mcp.keyHash).toBe(hashMcpToken(text.split('Bearer ')[1]!));
    expect(hosts[0]!.sent.at(-1)).toEqual({ type: 'set-credentials', credentials: [{ kind: 'apps', tokenHash: config().mcp.keyHash }] });
    await stop();
  });

  it('says why a key cannot be read, and revokes the old one even if a new one cannot be stored', async () => {
    const { service, keyStore, config, hosts, stop } = setup();
    await service.start();
    keyStore.getKey.mockImplementationOnce(() => { throw new Error('locked'); });
    expect(() => service.connectInstruction('instruction')).toThrow('locked');
    keyStore.setKey.mockImplementationOnce(() => { throw new Error('Secure storage is unavailable on this system'); });
    await expect(service.resetKey()).rejects.toThrow('Secure storage is unavailable');
    expect(config().mcp.keyHash).toBeNull();
    expect(hosts[0]!.sent.at(-1)).toEqual({ type: 'set-credentials', credentials: [] });
    await stop();
  });
});

describe('MCP service calls', () => {
  it('maps listed and parameterized resources through the same broker as tools', async () => {
    const { service, hosts, call, request, beginBatch, endBatch, stop } = setup();
    await service.start();
    hosts[0]!.open();
    const resources = [
      ['lumacast://project/overview', 'project.getOverview', {}],
      ['lumacast://playlists', 'playlist.list', {}],
      ['lumacast://playlist/p1', 'playlist.get', { id: 'p1' }],
      ['lumacast://item/presentation/i1', 'item.get', { ref: { type: 'presentation', id: 'i1' }, includeSlides: true }],
      ['lumacast://item/lyric/i2', 'item.get', { ref: { type: 'lyric', id: 'i2' }, includeSlides: true }],
      ['lumacast://slide/s1', 'slide.get', { slideId: 's1', includeElements: true }],
      ['lumacast://slide/s1/image', 'slide.render', { slideId: 's1' }],
    ] as const;
    for (const [uri, actionId, params] of resources) {
      expect(await call({ kind: 'resource', uri })).toEqual({ ok: true, content: [{ type: 'text', text: '{"value":1}' }] });
      expect(request).toHaveBeenLastCalledWith(
        { principal: { kind: 'mcp', appName: 'Codex' }, actionId, params, decision: 'auto', batchId: 'batch' },
        { signal: expect.any(AbortSignal) },
      );
    }
    expect(await call(overview)).toMatchObject({ ok: true });
    expect(beginBatch).toHaveBeenCalledTimes(8);
    expect(endBatch).toHaveBeenCalledTimes(8);
    await stop();
  });

  it('fails closed for disabled, unknown, malformed, blocked and unavailable calls', async () => {
    const { service, hosts, configStore, request, call, setWindow, stop } = setup();
    await service.start();
    // A session opened with a key that was reset before the host heard about it.
    hosts[0]!.receive({ type: 'session-opened', sessionId: 'stale', tokenHash: hashMcpToken('old'), appName: 'Old', canAsk: true });
    expect(await call(overview, 'stale')).toEqual({ ok: false, error: 'This connection to LumaCast has ended.' });
    expect(service.status().apps).toEqual([]);
    hosts[0]!.open();
    configStore.update({ mcp: { enabled: false } });
    expect(await call(overview)).toEqual({ ok: false, error: 'LumaCast isn’t accepting other apps right now.' });
    configStore.update({ mcp: { enabled: true } });
    expect(await call(tool('no_such_tool'))).toEqual({ ok: false, error: 'Unknown tool: no_such_tool' });
    expect(await call(tool(toolNameForAction('clipboard.read')))).toEqual({
      ok: false, error: `Unknown tool: ${toolNameForAction('clipboard.read')}`,
    });
    expect(await call({ kind: 'resource', uri: 'lumacast://item/video/i1' })).toEqual({
      ok: false, error: 'Unknown resource: lumacast://item/video/i1',
    });
    expect(await call(tool(toolNameForAction('playlist.get')))).toMatchObject({ ok: false, error: expect.any(String) });
    configStore.setPermissions('apps', { 'project.getOverview': 'deny' });
    expect(await call(overview)).toMatchObject({ ok: false, error: expect.stringContaining('blocked this action') });
    configStore.setPermissions('apps', { 'project.getOverview': 'auto' });
    setWindow(null);
    expect(await call(overview)).toEqual({ ok: false, error: 'LumaCast has no open window right now.' });
    setWindow({ isDestroyed: () => true });
    expect(await call(overview)).toEqual({ ok: false, error: 'LumaCast has no open window right now.' });
    expect(request).not.toHaveBeenCalled();
    await stop();
  });

  it('maps images, invalid data URLs and failures while ending every batch', async () => {
    const { service, hosts, request, endBatch, call, stop } = setup();
    await service.start();
    hosts[0]!.open();
    const cases: [AgentActionResponse, McpCallResult][] = [
      [{ requestId: 'a', outcome: 'succeeded', result: { dataUrl: 'data:image/png;base64,YWJj' } }, { ok: true, content: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }] }],
      [{ requestId: 'g', outcome: 'succeeded', result: { slideId: 's1', dataUrl: 'data:image/jpeg;base64,YWJj' } }, { ok: true, content: [{ type: 'text', text: '{"slideId":"s1"}' }, { type: 'image', mimeType: 'image/jpeg', data: 'YWJj' }] }],
      [{ requestId: 'b', outcome: 'succeeded', result: { dataUrl: 'invalid' } }, { ok: true, content: [{ type: 'text', text: '{"dataUrl":"invalid"}' }] }],
      [{ requestId: 'c', outcome: 'succeeded', result: { dataUrl: 123 } }, { ok: true, content: [{ type: 'text', text: '{"dataUrl":123}' }] }],
      [{ requestId: 'd', outcome: 'failed', error: 'cannot read' }, { ok: false, error: 'cannot read' }],
      [{ requestId: 'e', outcome: 'denied', reason: 'invalid-params' }, { ok: false, error: 'LumaCast refused this action (invalid-params)' }],
      [{ requestId: 'f', outcome: 'cancelled' }, { ok: false, error: 'Cancelled' }],
    ];
    for (const [response, expected] of cases) {
      request.mockResolvedValueOnce(response);
      expect(await call(overview)).toEqual(expected);
    }
    request.mockRejectedValueOnce(new Error('broker failed'));
    expect(await call(overview)).toEqual({ ok: false, error: 'broker failed' });
    request.mockRejectedValueOnce('bad');
    expect(await call(overview)).toEqual({ ok: false, error: 'MCP call failed' });
    // A resource of a slide's image is that image, not what is known about it.
    request.mockResolvedValueOnce({ requestId: 'h', outcome: 'succeeded', result: { slideId: 's1', dataUrl: 'data:image/jpeg;base64,YWJj' } });
    expect(await call({ kind: 'resource', uri: 'lumacast://slide/s1/image' })).toEqual({ ok: true, content: [{ type: 'image', mimeType: 'image/jpeg', data: 'YWJj' }] });
    expect(endBatch).toHaveBeenCalledTimes(10);
    await stop();
  });

  it('says what an action acts on, by the names in the project', async () => {
    const { service, configStore, hosts, stop } = setup();
    await service.start();
    hosts[0]!.open('session', true);
    let asked = 0;
    const ask = async (actionId: Parameters<typeof toolNameForAction>[0], params: unknown) => {
      const requestId = `ask-${++asked}`;
      hosts[0]!.receive({ type: 'call', requestId, sessionId: 'session', target: tool(toolNameForAction(actionId), params) });
      return vi.waitFor(() => {
        const sent = hosts[0]!.sent.find((command) => command.type === 'ask' && command.requestId === requestId);
        if (sent?.type !== 'ask') throw new Error('Not asked yet');
        return sent.message;
      }, { interval: 1 });
    };
    expect(await ask('slide.take', {})).toBe('Allow "Take slide" in LumaCast?');
    expect(await ask('playlist.delete', { id: 'p1' })).toBe('Allow "Delete playlist" ("Sunday") in LumaCast?');
    expect(await ask('playlist.delete', { id: 'gone' })).toBe('Allow "Delete playlist" in LumaCast?');
    expect(await ask('slide.delete', { slideId: 's1' })).toBe('Allow "Delete slide" ("Slide 3 in Morning Light") in LumaCast?');
    expect(await ask('playlist.rename', { id: 'p1', name: 'Easter\n"AM"' })).toBe('Allow "Rename playlist" ("Sunday" → "Easter \'AM\'") in LumaCast?');
    expect(await ask('element.deleteMany', { ids: ['a', 'b'] })).toBe('Allow "Delete elements" (2 items) in LumaCast?');
    expect(await ask('media.import', { path: '/Users/me/logo.png' })).toBe('Allow "Import media" (/Users/me/logo.png) in LumaCast?');
    configStore.setPermissions('apps', { 'media.list': 'ask' });
    const looked = (...items: [string, string][]) => ({ items: items.map(([type, id]) => ({ type, id })) });
    expect(await ask('preview.render', looked(['media', 'sky'], ['overlay', 'o1']))).toBe('Allow "Look at designs and media" (overlay "Lower Third", media file "Sky") in LumaCast?');
    expect(await ask('preview.render', looked(['media', 'a'], ['media', 'b'], ['media', 'c'], ['theme', 'd']))).toBe('Allow "Look at designs and media" (1 theme, 3 media files) in LumaCast?');
    await stop();
  });

  it('writes when an app was last used at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, hosts, configStore, call, config, stop } = setup();
    await service.start();
    hosts[0]!.open();
    expect(configStore.update).toHaveBeenCalledOnce();
    await call(overview);
    expect(configStore.update).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 61_000);
    await call(overview);
    await call(overview);
    expect(configStore.update).toHaveBeenCalledTimes(2);
    expect(config().mcp.apps).toEqual([{ name: 'Codex', lastUsedAt: expect.any(String) }]);
    for (let index = 0; index < 30; index++) {
      hosts[0]!.receive({ type: 'session-opened', sessionId: `s${index}`, tokenHash: KEY_HASH, appName: `App ${index}`, canAsk: false });
    }
    expect(config().mcp.apps).toHaveLength(20);
    expect(config().mcp.apps[0]!.name).toBe('App 29');
    await stop();
  });

  it('cancels in-flight work when stopping, without replying to the stopped host', async () => {
    const { service, request, hosts, endBatch } = setup();
    await service.start();
    let finish!: (response: AgentActionResponse) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const host = hosts[0]!;
    host.open();
    host.receive({ type: 'call', requestId: 'pending', sessionId: 'session', target: { kind: 'resource', uri: 'lumacast://playlists' } });
    const signal = request.mock.calls[0]![1].signal;
    const stopping = service.stop();
    expect(signal.aborted).toBe(true);
    finish({ requestId: 'action', outcome: 'succeeded', result: {} });
    host.receive({ type: 'stopped' });
    await stopping;
    await Promise.resolve();
    expect(endBatch).toHaveBeenCalledOnce();
    expect(host.sent.some((message) => message.type === 'call-result')).toBe(false);
  });

  it('cancels only the requested call and lets other actions finish once', async () => {
    const { service, request, hosts, endBatch, stop } = setup();
    await service.start();
    let finishSecond!: (response: AgentActionResponse) => void;
    request.mockImplementationOnce((_input, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ requestId: 'first', outcome: 'cancelled' }), { once: true });
    }));
    request.mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve; }));
    const host = hosts[0]!;
    host.open();
    host.receive({ type: 'call', requestId: 'first', sessionId: 'session', target: overview });
    host.receive({ type: 'call', requestId: 'second', sessionId: 'session', target: { kind: 'resource', uri: 'lumacast://playlists' } });
    host.receive({ type: 'cancel-call', requestId: 'unknown' });
    host.receive({ type: 'cancel-call', requestId: 'first' });
    expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(request.mock.calls[1]![1].signal.aborted).toBe(false);
    finishSecond({ requestId: 'action', outcome: 'succeeded', result: [] });
    await vi.waitFor(() => expect(endBatch).toHaveBeenCalledTimes(2), { interval: 1 });
    expect(request).toHaveBeenCalledTimes(2);
    await stop();
  });

  it('cancels the broker wait without retrying or undoing an already dispatched mutation', async () => {
    const contents = Object.assign(new EventEmitter(), { send: vi.fn<(channel: string, payload: unknown) => void>() });
    const window = { isDestroyed: () => false, webContents: contents };
    const broker = new AgentActionBroker(() => window as never);
    const { service, hosts, configStore, stop } = setup({ broker, window });
    configStore.setPermissions('apps', { 'playlist.rename': 'auto' });
    await service.start();
    const host = hosts[0]!;
    host.open();
    host.receive({
      type: 'call', requestId: 'rename', sessionId: 'session',
      target: tool(toolNameForAction('playlist.rename'), { id: 'p1', name: 'New name' }),
    });
    const request = contents.send.mock.calls.find(([channel]) => channel === AGENT_ACTION_EVENTS.request)?.[1] as { requestId: string };
    expect(request.requestId).toEqual(expect.any(String));
    expect(broker.pendingCount).toBe(1);
    host.receive({ type: 'cancel-call', requestId: 'rename' });
    expect(contents.send).toHaveBeenCalledWith(AGENT_ACTION_EVENTS.cancelled, { requestId: request.requestId });
    expect(broker.pendingCount).toBe(0);
    broker.handleResponse({ requestId: request.requestId, outcome: 'succeeded', result: {} });
    await vi.waitFor(() => expect(contents.send.mock.calls.filter(([channel]) => channel === AGENT_ACTION_EVENTS.batch)).toHaveLength(2));
    expect(contents.send.mock.calls.filter(([channel]) => channel === AGENT_ACTION_EVENTS.request)).toHaveLength(1);
    await stop();
  });
});

describe('MCP service chat sessions', () => {
  it('hands the host only session tokens while outside apps are off, and stops it after the last one', async () => {
    const { service, configStore, hosts } = setup();
    configStore.update({ mcp: { enabled: false } });
    const opening = service.openChatSession(async () => ({ ok: true, content: [] }));
    await vi.waitFor(() => expect(hosts).toHaveLength(1));
    const host = hosts[0]!;
    host.receive({ type: 'ready', port: 4000 });
    const chat = await opening;
    expect(chat.endpoint).toBe('http://127.0.0.1:4000/mcp');
    expect(host.sent[0]).toMatchObject({ credentials: [{ kind: 'chat', tokenHash: hashMcpToken(chat.token) }] });
    chat.close();
    await vi.waitFor(() => expect(host.sent.at(-1)).toEqual({ type: 'stop' }));
    // Opened while the old host is still stopping: it gets a new one.
    const reopening = service.openChatSession(async () => ({ ok: true, content: [] }));
    host.receive({ type: 'stopped' });
    await vi.waitFor(() => expect(hosts).toHaveLength(2));
    hosts[1]!.receive({ type: 'ready', port: 4001 });
    const again = await reopening;
    again.close();
    hosts[1]!.receive({ type: 'stopped' });
  });

  it('rejects when the server cannot start or LumaCast is closing', async () => {
    const { service, configStore, fork, hosts } = setup();
    configStore.update({ mcp: { enabled: false } });
    fork.mockImplementationOnce(() => { throw new Error('fork failed'); });
    await expect(service.openChatSession(async () => ({ ok: true, content: [] }))).rejects.toThrow('fork failed');
    const opening = service.openChatSession(async () => ({ ok: true, content: [] }));
    const refused = expect(opening).rejects.toThrow('couldn’t start');
    await vi.waitFor(() => expect(hosts).toHaveLength(1));
    const stopping = service.stop();
    hosts[0]!.receive({ type: 'stopped' });
    await stopping;
    await refused;
  });
});
