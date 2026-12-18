import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodecError, createDefaultAgentConfig, decodeAgentConfigUpdate, matrixForTier, toolNameForAction,
  type AgentActionResponse, type AgentMcpClient,
} from '@lumacast/protocol';
import { decideToolAction, SessionGrants } from '../../../apps/cast/main/agent/permission-policy';
import { AgentConfigStore } from '../../../apps/cast/main/agent/agent-config-store';
import { AgentRuntime } from '../../../apps/cast/main/agent/agent-runtime';
import { createAgentHandlers } from '../../../apps/cast/main/ipc/agent';
import { McpService } from '../../../apps/cast/main/mcp/mcp-service-proxy';
import type { McpHostCommand } from '../../../apps/cast/main/mcp/mcp-host-protocol';

const state = vi.hoisted(() => ({ directory: '' }));
vi.mock('electron', () => ({ app: { getPath: () => state.directory }, safeStorage: {}, utilityProcess: {} }));

afterEach(() => {
  vi.restoreAllMocks();
  if (state.directory) rmSync(state.directory, { recursive: true, force: true });
  state.directory = '';
});

describe('agent settings boundary', () => {
  it('keeps first-run defaults but fails closed on a damaged permissions file', () => {
    state.directory = mkdtempSync(path.join(tmpdir(), 'cast-agent-test-'));
    const store = new AgentConfigStore(state.directory);
    const configPath = path.join(state.directory, 'agent-config.json');
    expect(store.load().inApp.matrix).toEqual(matrixForTier('unrestricted'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const contents of ['{', '{"version":1}']) {
      writeFileSync(configPath, contents);
      expect(store.load().inApp.matrix).toEqual(matrixForTier('off'));
      expect(readFileSync(configPath + '.bak', 'utf8')).toBe(contents);
    }
  });

  it('leaves folder grants and MCP credentials to their dedicated handlers', () => {
    const context = { boundary: 'rpc', operation: 'agentUpdateConfig', path: '' };
    for (const patch of [{ filesystem: { allowedRoots: ['/'] } }, { mcp: { enabled: true } }, { mcp: { clients: [] } }]) {
      expect(() => decodeAgentConfigUpdate(patch, context)).toThrow(CodecError);
    }
    expect(decodeAgentConfigUpdate({ instructions: 'Test' }, context)).toEqual({ instructions: 'Test' });
  });

  it('cancels assistant runs and clears session grants only on an explicit permission update', async () => {
    state.directory = mkdtempSync(path.join(tmpdir(), 'cast-agent-test-'));
    const stop = vi.spyOn(AgentRuntime.prototype, 'stopAll');
    const clear = vi.spyOn(SessionGrants.prototype, 'clear');
    const { handlers } = createAgentHandlers({ getMainWindow: () => null } as never);
    await handlers.agentUpdateConfig({} as never, { instructions: 'Keep it short' });
    expect(stop).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    const inApp = { matrix: matrixForTier('ask-everything'), showSafetyInterlock: true };
    await handlers.agentUpdateConfig({} as never, { inApp });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith('in-app');
    expect(await handlers.agentGetConfig({} as never)).toMatchObject({ inApp });
  });

  it.each(['triggerBinding.create', 'cue.update', 'automation.update', 'schedule.save'] as const)(
    'requires both write and broadcast authority for %s', (id) => {
      const permissions = createDefaultAgentConfig().inApp;
      const grants = new SessionGrants();
      const decide = () => decideToolAction(permissions, grants, 'in-app', id);
      expect(decide().decision).toBe('auto');
      permissions.matrix.broadcast = 'ask';
      expect(decide()).toMatchObject({ decision: 'ask', grantableRisk: null });
      permissions.matrix.broadcast = 'deny';
      expect(decide().decision).toBe('deny');
      permissions.matrix.broadcast = 'auto';
      permissions.matrix.write = 'deny';
      expect(decide().decision).toBe('deny');
    });
});

class Host extends EventEmitter {
  sent: McpHostCommand[] = [];
  postMessage(message: McpHostCommand) { this.sent.push(message); }
  kill = vi.fn();
  message(event: object) { this.emit('message', event); }
}

function setup() {
  const hosts: Host[] = [];
  const config = createDefaultAgentConfig();
  config.mcp.enabled = true;
  config.mcp.clients = ['a', 'b'].map((id): AgentMcpClient => ({
    id, name: id, tokenHash: '', createdAt: '', lastSeenAt: null,
    permissions: { matrix: { ...matrixForTier('unrestricted'), read: 'ask' }, showSafetyInterlock: true },
  }));
  const grants = new SessionGrants();
  const waiting = new Map<string, (response: AgentActionResponse) => void>();
  const request = vi.fn((_input: unknown, options?: { signal?: AbortSignal }) => new Promise<AgentActionResponse>((resolve) => {
    const key = String(waiting.size);
    waiting.set(key, resolve);
    options?.signal?.addEventListener('abort', () => resolve({ requestId: key, outcome: 'cancelled' }));
  }));
  const service = new McpService({
    configStore: { load: () => config, update: () => config },
    broker: { request, beginBatch: () => 'batch', endBatch: vi.fn() },
    grants, getWindow: () => ({ isDestroyed: () => false }) as never,
    fork: () => { const host = new Host(); hosts.push(host); return host as never; },
    hostModulePath: '/test',
  });
  function call(clientId: string) {
    return { type: 'call', clientId, requestId: clientId, kind: 'resource', uri: 'lumacast://project/overview' };
  }
  return { service, hosts, config, grants, request, waiting, call };
}

describe('MCP lifecycle', () => {
  it('waits for shutdown before restarting and ignores delayed events from the previous host', async () => {
    const { service, hosts, request, call } = setup();
    await service.start();
    const old = hosts[0]!;
    old.message({ type: 'ready', port: 1234 });
    old.message(call('a'));
    const stop = service.stop();
    const start = service.start();
    expect(hosts).toHaveLength(1);
    expect(request.mock.calls[0]![1]!.signal?.aborted).toBe(true);
    old.message({ type: 'stopped' });
    await Promise.all([stop, start]);
    expect(old.kill).toHaveBeenCalledOnce();
    const current = hosts[1]!;
    current.message({ type: 'ready', port: 2345 });
    old.message({ type: 'error', message: 'late error' });
    old.message(call('b'));
    old.emit('exit', 0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(service.status()).toMatchObject({ port: 2345, running: true, lastError: null });
    const shutdown = service.stop();
    current.message({ type: 'stopped' });
    await shutdown;
    current.emit('exit', 0);
    expect(service.status()).toMatchObject({ running: false, lastError: null });
  });

  it('cancels just the changed client and cancels all other waits on host crash', async () => {
    const { service, hosts, request, call } = setup();
    await service.start();
    const host = hosts[0]!;
    host.message(call('a'));
    host.message(call('b'));
    service.cancelClientCalls('a');
    expect(request.mock.calls.map(([, options]) => options?.signal?.aborted)).toEqual([true, false]);
    await vi.waitFor(() => expect(host.sent).toContainEqual({
      type: 'call-result', requestId: 'a', result: { ok: false, error: 'Cancelled' },
    }));
    host.emit('exit', 1);
    expect(request.mock.calls[1]![1]!.signal?.aborted).toBe(true);
    expect(service.status().lastError).toContain('unexpectedly');
  });

  it('rejects excluded tools and ignores unrequested or mismatched session grants', async () => {
    const { service, hosts, request, call, waiting, grants, config } = setup();
    await service.start();
    const host = hosts[0]!;
    host.message({ ...call('a'), kind: 'tool', actionId: toolNameForAction('project.getSnapshot'), params: {} });
    expect(request).not.toHaveBeenCalled();
    host.message(call('b'));
    waiting.get('0')!({ requestId: 'b', outcome: 'succeeded', result: {}, alwaysAllow: 'write' });
    config.mcp.enabled = false;
    host.message(call('a'));
    await vi.waitFor(() => expect(host.sent.filter((c) => c.type === 'call-result')).toHaveLength(3));
    expect(grants.has('mcp:b', 'write')).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
