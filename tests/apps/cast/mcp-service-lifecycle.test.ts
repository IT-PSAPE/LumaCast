import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ACTION_EVENTS,
  createDefaultAgentConfig,
  matrixForTier,
  toolNameForAction,
  type AgentActionResponse,
  type AgentMcpClient,
} from '@lumacast/protocol';
import { McpService } from '../../../apps/cast/main/mcp/mcp-service-proxy';
import { AgentActionBroker } from '../../../apps/cast/main/agent/action-broker';
import type { McpHostCommand, McpHostEvent, McpCallResult } from '../../../apps/cast/main/mcp/mcp-host-protocol';
import { SessionGrants } from '../../../apps/cast/main/agent/permission-policy';

const electron = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock('electron', () => ({ utilityProcess: { fork: electron.fork } }));

class Host extends EventEmitter {
  readonly sent: McpHostCommand[] = [];
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = vi.fn();
  postMessage(command: McpHostCommand) { this.sent.push(command); }
  receive(event: McpHostEvent) { this.emit('message', event); }
}

function setup(useElectronFork = false) {
  const config = createDefaultAgentConfig();
  config.mcp.enabled = true;
  config.mcp.port = 8787;
  const client: AgentMcpClient = {
    id: 'client', name: 'Operator', tokenHash: 'hash', createdAt: '', lastSeenAt: null,
    permissions: { matrix: matrixForTier('unrestricted'), showSafetyInterlock: true },
  };
  config.mcp.clients = [client];
  const hosts: Host[] = [];
  const grants = new SessionGrants();
  const request = vi.fn(async (_input: unknown, _options: { signal: AbortSignal }): Promise<AgentActionResponse> =>
    ({ requestId: 'action', outcome: 'succeeded', result: { value: 1 } }));
  const beginBatch = vi.fn(() => 'batch');
  const endBatch = vi.fn();
  const update = vi.fn((patch: { mcp: { clients: AgentMcpClient[] } }) => {
    config.mcp.clients = patch.mcp.clients;
    return config;
  });
  let hasWindow = true;
  let destroyedWindow = false;
  const fork = vi.fn(() => {
    const host = new Host();
    hosts.push(host);
    return host as never;
  });
  const service = new McpService({
    configStore: { load: () => config, update: update as never },
    broker: { request, beginBatch, endBatch },
    grants,
    getWindow: () => hasWindow ? ({ isDestroyed: () => destroyedWindow }) as never : null,
    hostModulePath: '/fake/mcp-host.js',
    fork: useElectronFork ? undefined : fork,
  });
  let sequence = 0;
  async function call(event: Omit<Extract<McpHostEvent, { type: 'call' }>, 'type' | 'requestId'>): Promise<McpCallResult> {
    const requestId = String(++sequence);
    hosts.at(-1)!.receive({ type: 'call', requestId, ...event });
    const find = () => hosts.at(-1)!.sent.find((message) => message.type === 'call-result' && message.requestId === requestId);
    await vi.waitFor(() => expect(find()).toBeDefined(), { interval: 1 });
    return (find() as Extract<McpHostCommand, { type: 'call-result' }>).result;
  }
  return {
    service, config, hosts, grants, request, beginBatch, endBatch, update, fork, call,
    setWindow: (exists: boolean, destroyed = false) => { hasWindow = exists; destroyedWindow = destroyed; },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('MCP service lifecycle', () => {
  it('publishes status, refreshes client hashes, records known clients and stops cleanly', async () => {
    const { service, hosts, config, update, fork } = setup();
    const listener = vi.fn();
    const unsubscribe = service.onStatus(listener);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    service.onStatus(() => { throw new Error('view gone'); });
    await service.start();
    await service.start();
    expect(fork).toHaveBeenCalledExactlyOnceWith('/fake/mcp-host.js', [], { serviceName: 'mcp-host', stdio: 'pipe' });
    const host = hosts[0]!;
    expect(host.sent[0]).toMatchObject({
      type: 'start', port: 8787, clients: [{ id: 'client', name: 'Operator', tokenHash: 'hash' }],
      resources: [{ uri: 'lumacast://project/overview' }, { uri: 'lumacast://playlists' }],
    });
    const start = host.sent[0] as Extract<McpHostCommand, { type: 'start' }>;
    expect(start.tools.some((tool) => tool.name === toolNameForAction('project.getOverview'))).toBe(true);
    expect(start.tools.some((tool) => tool.name === toolNameForAction('project.getSnapshot'))).toBe(false);
    host.receive({ type: 'ready', port: 12345 });
    expect(service.status()).toMatchObject({ running: true, port: 12345, endpoint: 'http://127.0.0.1:12345/mcp', lastError: null });
    expect(listener).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    unsubscribe();
    host.receive({ type: 'client-seen', clientId: 'missing' });
    expect(update).not.toHaveBeenCalled();
    host.receive({ type: 'client-seen', clientId: 'client' });
    expect(config.mcp.clients[0]!.lastSeenAt).toEqual(expect.any(String));
    config.mcp.clients[0]!.tokenHash = 'new-hash';
    service.refreshClients();
    expect(host.sent.at(-1)).toEqual({ type: 'update-clients', clients: [{ id: 'client', name: 'Operator', tokenHash: 'new-hash' }] });
    const stopping = service.stop();
    expect(service.stop()).toBe(stopping);
    expect(host.sent.at(-1)).toEqual({ type: 'stop' });
    host.receive({ type: 'ready', port: 9999 }); // stale while stopping
    host.receive({ type: 'stopped' });
    await stopping;
    expect(host.kill).toHaveBeenCalledOnce();
    expect(service.status()).toMatchObject({ running: false, port: null, endpoint: null });
    expect(listener).toHaveBeenCalledOnce();
    service.refreshClients();
    expect(host.sent.at(-1)).toEqual({ type: 'stop' });
  });

  it('reports fork failures, host errors and unexpected exits, then permits an explicit restart', async () => {
    const { service, hosts, fork } = setup();
    const listener = vi.fn();
    service.onStatus(listener);
    fork.mockImplementationOnce(() => { throw new Error('fork failed'); });
    await service.start();
    expect(service.status().lastError).toBe('fork failed');
    await service.start();
    hosts[0]!.receive({ type: 'error', message: 'listen failed' });
    expect(service.status().lastError).toBe('listen failed');
    hosts[0]!.emit('exit', 3);
    expect(service.status()).toMatchObject({ running: false, lastError: expect.stringContaining('exit code 3') });
    await service.start();
    hosts[0]!.receive({ type: 'ready', port: 1111 });
    hosts[1]!.receive({ type: 'ready', port: 2222 });
    expect(service.status()).toMatchObject({ running: true, port: 2222, lastError: null });
    const stopping = service.stop();
    hosts[1]!.emit('exit', 0);
    await stopping;
    expect(service.status().lastError).toBeNull();
  });

  it('uses the Electron utility process by default and permits stopping before startup', async () => {
    const { service } = setup(true);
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
    const { service, hosts } = setup();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await service.start();
    const host = hosts[0]!;
    host.stdout.emit('data', Buffer.from('started'));
    host.stderr.emit('data', 'warning');
    expect(log).toHaveBeenCalledWith('[mcp-host] started');
    expect(error).toHaveBeenCalledWith('[mcp-host] warning');
    host.postMessage = () => { throw new Error('channel closed'); };
    service.refreshClients();
    expect(error).toHaveBeenCalledWith('[McpService] Failed to post to host:', expect.any(Error));
    const stopping = service.stop();
    host.receive({ type: 'stopped' });
    await stopping;
  });
});

describe('MCP service calls', () => {
  it('maps listed and parameterized resources through the same broker as tools', async () => {
    const { service, call, request, beginBatch, endBatch } = setup();
    await service.start();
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
      expect(await call({ clientId: 'client', kind: 'resource', uri })).toEqual({
        ok: true, content: [{ type: 'text', text: '{"value":1}' }],
      });
      expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
        principal: { kind: 'mcp', clientId: 'client', clientName: 'Operator' },
        actionId, params, decision: 'auto', interlockEnabled: true, batchId: 'batch',
      }), { signal: expect.any(AbortSignal) });
    }
    expect(await call({ clientId: 'client', kind: 'tool', actionId: toolNameForAction('project.getOverview'), params: {} })).toMatchObject({ ok: true });
    expect(beginBatch).toHaveBeenCalledTimes(8);
    expect(endBatch).toHaveBeenCalledTimes(8);
  });

  it('fails closed for disabled, missing, malformed, denied and unavailable calls', async () => {
    const { service, config, request, call, setWindow } = setup();
    await service.start();
    const tool = { clientId: 'client', kind: 'tool', actionId: toolNameForAction('project.getOverview'), params: {} } as const;
    config.mcp.enabled = false;
    expect(await call(tool)).toEqual({ ok: false, error: 'MCP is disabled' });
    config.mcp.enabled = true;
    expect(await call({ ...tool, clientId: 'missing' })).toEqual({ ok: false, error: 'Unknown MCP client' });
    expect(await call({ ...tool, actionId: 'no_such_tool' })).toEqual({ ok: false, error: 'Unknown tool: no_such_tool' });
    expect(await call({ ...tool, actionId: toolNameForAction('clipboard.read') })).toEqual({
      ok: false, error: `Unknown tool: ${toolNameForAction('clipboard.read')}`,
    });
    expect(await call({ clientId: 'client', kind: 'resource', uri: 'lumacast://item/video/i1' })).toMatchObject({
      ok: false, error: 'Unknown resource: lumacast://item/video/i1',
    });
    expect(await call({ ...tool, actionId: toolNameForAction('playlist.get'), params: {} })).toMatchObject({
      ok: false, error: expect.any(String),
    });
    config.mcp.clients[0]!.permissions.matrix.read = 'deny';
    expect(await call(tool)).toEqual({ ok: false, error: 'Denied by permission settings' });
    config.mcp.clients[0]!.permissions.matrix.read = 'auto';
    setWindow(false);
    expect(await call(tool)).toEqual({ ok: false, error: 'LumaCast has no open window right now.' });
    setWindow(true, true);
    expect(await call(tool)).toEqual({ ok: false, error: 'LumaCast has no open window right now.' });
    expect(request).not.toHaveBeenCalled();
  });

  it('maps images, invalid data URLs, failures and user decisions while ending every batch', async () => {
    const { service, config, request, endBatch, grants, call } = setup();
    await service.start();
    const tool = { clientId: 'client', kind: 'tool', actionId: toolNameForAction('project.getOverview'), params: {} } as const;
    config.mcp.clients[0]!.permissions.matrix.read = 'ask';
    request.mockResolvedValueOnce({ requestId: 'a', outcome: 'succeeded', result: { dataUrl: 'data:image/png;base64,YWJj' }, alwaysAllow: 'read' });
    expect(await call(tool)).toEqual({ ok: true, content: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }] });
    expect(grants.has('mcp:client', 'read')).toBe(true);
    request.mockResolvedValueOnce({ requestId: 'b', outcome: 'succeeded', result: { dataUrl: 'invalid' } });
    expect(await call(tool)).toEqual({ ok: true, content: [{ type: 'text', text: '{"dataUrl":"invalid"}' }] });
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ decision: 'auto' }), expect.anything());
    request.mockResolvedValueOnce({ requestId: 'c', outcome: 'failed', error: 'cannot read' });
    expect(await call(tool)).toEqual({ ok: false, error: 'cannot read' });
    request.mockResolvedValueOnce({ requestId: 'd', outcome: 'denied', reason: 'user' });
    expect(await call(tool)).toEqual({ ok: false, error: 'Denied by the user (user)' });
    request.mockResolvedValueOnce({ requestId: 'e', outcome: 'cancelled' });
    expect(await call(tool)).toEqual({ ok: false, error: 'Cancelled' });
    request.mockRejectedValueOnce(new Error('broker failed'));
    expect(await call(tool)).toEqual({ ok: false, error: 'broker failed' });
    request.mockRejectedValueOnce('bad');
    expect(await call(tool)).toEqual({ ok: false, error: 'MCP call failed' });
    expect(endBatch).toHaveBeenCalledTimes(7);
  });

  it('does not treat non-string image data as a URL and records an allowed failed action', async () => {
    const { service, config, request, grants, call } = setup();
    await service.start();
    config.mcp.clients[0]!.permissions.matrix.read = 'ask';
    const tool = { clientId: 'client', kind: 'tool', actionId: toolNameForAction('project.getOverview'), params: {} } as const;
    request.mockResolvedValueOnce({ requestId: 'a', outcome: 'failed', error: 'read failed', alwaysAllow: 'read' });
    expect(await call(tool)).toEqual({ ok: false, error: 'read failed' });
    expect(grants.has('mcp:client', 'read')).toBe(true);
    request.mockResolvedValueOnce({ requestId: 'b', outcome: 'succeeded', result: { dataUrl: 123 } });
    expect(await call(tool)).toEqual({ ok: true, content: [{ type: 'text', text: '{"dataUrl":123}' }] });
    expect(await call({ clientId: 'client', kind: 'tool' })).toEqual({ ok: false, error: 'Unknown tool: ' });
    expect(await call({ clientId: 'client', kind: 'resource' })).toEqual({ ok: false, error: 'Unknown resource: ' });
  });

  it('cancels in-flight work without recording grants or replying to a stopped host', async () => {
    const { service, config, request, hosts, grants, endBatch } = setup();
    await service.start();
    config.mcp.clients[0]!.permissions.matrix.read = 'ask';
    let finish!: (response: AgentActionResponse) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const host = hosts[0]!;
    host.receive({ type: 'call', requestId: 'pending', clientId: 'client', kind: 'resource', uri: 'lumacast://playlists' });
    const signal = request.mock.calls[0]![1].signal;
    service.cancelClientCalls('other');
    expect(signal.aborted).toBe(false);
    const stopping = service.stop();
    expect(signal.aborted).toBe(true);
    finish({ requestId: 'action', outcome: 'succeeded', result: {}, alwaysAllow: 'read' });
    host.receive({ type: 'stopped' });
    await stopping;
    await Promise.resolve();
    expect(grants.has('mcp:client', 'read')).toBe(false);
    expect(endBatch).toHaveBeenCalledOnce();
    expect(host.sent.some((message) => message.type === 'call-result')).toBe(false);
  });

  it('cancels only the requested client call and lets other actions finish once', async () => {
    const { service, request, hosts, endBatch } = setup();
    await service.start();
    let finishSecond!: (response: AgentActionResponse) => void;
    request.mockImplementationOnce((_input, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ requestId: 'first', outcome: 'cancelled' }), { once: true });
    }));
    request.mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve; }));
    const host = hosts[0]!;
    host.receive({ type: 'call', requestId: 'first', clientId: 'client', kind: 'tool', actionId: 'project_getOverview', params: {} });
    host.receive({ type: 'call', requestId: 'second', clientId: 'client', kind: 'resource', uri: 'lumacast://playlists' });
    host.receive({ type: 'cancel-call', requestId: 'unknown' });
    host.receive({ type: 'cancel-call', requestId: 'first' });
    const firstSignal = request.mock.calls[0]![1].signal;
    const secondSignal = request.mock.calls[1]![1].signal;
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal.aborted).toBe(false);
    finishSecond({ requestId: 'action', outcome: 'succeeded', result: [] });
    await vi.waitFor(() => expect(endBatch).toHaveBeenCalledTimes(2), { interval: 1 });
    expect(request).toHaveBeenCalledTimes(2);
    const stopping = service.stop();
    host.receive({ type: 'stopped' });
    await stopping;
  });

  it('cancels the broker wait without retrying or undoing an already dispatched mutation', async () => {
    const config = createDefaultAgentConfig();
    config.mcp.enabled = true;
    config.mcp.clients = [{
      id: 'client', name: 'Operator', tokenHash: 'hash', createdAt: '', lastSeenAt: null,
      permissions: { matrix: matrixForTier('unrestricted'), showSafetyInterlock: true },
    }];
    const contents = Object.assign(new EventEmitter(), { send: vi.fn<(channel: string, payload: unknown) => void>() });
    const window = { isDestroyed: () => false, webContents: contents };
    const broker = new AgentActionBroker(() => window as never);
    const host = new Host();
    const service = new McpService({
      configStore: { load: () => config, update: () => config },
      broker, grants: new SessionGrants(), getWindow: () => window as never,
      hostModulePath: '/fake/mcp-host.js', fork: () => host as never,
    });
    await service.start();
    host.receive({
      type: 'call', requestId: 'rename', clientId: 'client', kind: 'tool',
      actionId: toolNameForAction('playlist.rename'), params: { id: 'p1', name: 'New name' },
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
    const stopping = service.stop();
    host.receive({ type: 'stopped' });
    await stopping;
  });
});
