import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { agentRules, toolNameForAction, type AgentActionResponse } from '@lumacast/protocol';
import { AgentConfigStore } from '../../../packages/agent-host/src/agent-config-store';
import { McpKeyStore } from '../../../apps/cast/main/mcp/mcp-key-store';
import type { McpCallResult, McpChatToolHandler } from '@lumacast/agent-host';
import { McpService } from '../../../apps/cast/main/mcp/mcp-service-proxy';
import type { McpHostCommand } from '../../../apps/cast/main/mcp/mcp-host-protocol';

// The whole path an outside app takes: a real SDK client over a real loopback
// socket, the real host module and the real settings files. Only the process
// boundary, the keychain and the renderer are stood in for.
vi.mock('electron', () => ({ utilityProcess: { fork: vi.fn() } }));

const originalParentPort = Object.getOwnPropertyDescriptor(process, 'parentPort');

function forkInProcess(): never {
  const host = Object.assign(new EventEmitter(), { stdout: null, stderr: null, kill: vi.fn(), postMessage: (_command: McpHostCommand) => {} });
  const parent = Object.assign(new EventEmitter(), {
    postMessage: (event: unknown) => { host.emit('message', structuredClone(event)); },
  });
  const loaded = (async () => {
    vi.resetModules();
    Object.defineProperty(process, 'parentPort', { configurable: true, value: parent });
    await import('../../../apps/cast/main/mcp/mcp-host');
  })();
  host.postMessage = (command) => { void loaded.then(() => parent.emit('message', { data: structuredClone(command) })); };
  return host as never;
}

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(`sealed:${text}`),
  decryptString: (sealed: Buffer) => sealed.toString().replace('sealed:', ''),
};

type Answer = (request: ElicitRequest, signal: AbortSignal) => ElicitResult | Promise<ElicitResult>;
const choose = (answer: string): Answer => () => ({ action: 'accept', content: { answer } });

let directory: string;
let configStore: AgentConfigStore;
let service: McpService;
let clients: Client[];
let request: ReturnType<typeof vi.fn<(input: { actionId: string; decision: string; principal: unknown }, options: { signal: AbortSignal }) => Promise<AgentActionResponse>>>;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-mcp-'));
  configStore = new AgentConfigStore(directory, agentRules);
  configStore.update({ mcp: { port: null } });
  clients = [];
  request = vi.fn(async () => ({ requestId: 'r', outcome: 'succeeded' as const, result: { value: 1 } }));
  service = new McpService({
    configStore,
    keyStore: new McpKeyStore(directory, safeStorage),
    broker: { request: request as never, beginBatch: () => 'batch', endBatch: () => {} },
    getWindow: () => ({ isDestroyed: () => false }) as never,
    getSnapshot: async () => { throw new Error('No project'); },
    hostModulePath: '/unused',
    fork: forkInProcess,
  });
});

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  await service.stop();
  if (originalParentPort) Object.defineProperty(process, 'parentPort', originalParentPort);
  else Reflect.deleteProperty(process, 'parentPort');
  fs.rmSync(directory, { recursive: true, force: true });
});

function copiedKey(): string {
  return service.connectInstruction('instruction').split('Bearer ')[1]!;
}

async function connect(token: string, options: { name?: string; title?: string; answer?: Answer; endpoint?: string } = {}) {
  const client = new Client(
    { name: options.name ?? 'claude-code', version: '1', ...(options.title === undefined ? {} : { title: options.title }) },
    { capabilities: options.answer ? { elicitation: {} } : {} },
  );
  const asked: ElicitRequest['params'][] = [];
  if (options.answer) {
    const { answer } = options;
    client.setRequestHandler(ElicitRequestSchema, (elicitation, extra) => {
      asked.push(elicitation.params);
      return answer(elicitation, extra.signal);
    });
  }
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(options.endpoint ?? service.status().endpoint), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  return { client, asked };
}

const createPlaylist = { name: toolNameForAction('playlist.create'), arguments: { name: 'Sunday' } };
const overview = { name: toolNameForAction('project.getOverview'), arguments: {} };
const errorText = (result: unknown) => {
  const { isError, content } = result as { isError?: boolean; content: { text: string }[] };
  return isError ? content[0]!.text : null;
};

describe('the key outside apps share', () => {
  it('is made once, stored encrypted, and shown in both formats with the real address', async () => {
    await service.setEnabled(true);
    const key = copiedKey();
    const { endpoint } = service.status();
    expect(service.connectInstruction('instruction')).toBe(
      `Add LumaCast as an MCP server. It runs at ${endpoint} and every request needs the header Authorization: Bearer ${key}`,
    );
    expect(service.connectInstruction('claude-code')).toBe(
      `claude mcp add --transport http lumacast ${endpoint} --header "Authorization: Bearer ${key}"`,
    );
    const written = fs.readdirSync(directory).map((name) => fs.readFileSync(path.join(directory, name), 'utf-8')).join('\n');
    expect(written).not.toContain(key);
    const keyFile = fs.statSync(path.join(directory, 'mcp-key.json'));
    expect(keyFile.isFile()).toBe(true);
    if (process.platform !== 'win32') expect(keyFile.mode & 0o777).toBe(0o600);
  });

  it('lets an app in until it is reset, then cuts it off and cancels what it was doing', async () => {
    await service.setEnabled(true);
    const oldKey = copiedKey();
    const { client } = await connect(oldKey);
    expect(errorText(await client.callTool(overview))).toBeNull();
    await expect(connect('wrong')).rejects.toThrow();

    let signal!: AbortSignal;
    request.mockImplementationOnce((_input, options) => {
      signal = options.signal;
      return new Promise((resolve) => { signal.addEventListener('abort', () => resolve({ requestId: 'r', outcome: 'cancelled' })); });
    });
    const running = client.callTool(overview, undefined, { timeout: 2000 }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const status = await service.resetKey();
    expect(signal.aborted).toBe(true);
    expect(status.apps).toEqual([]);
    await client.close();
    await running;
    const newKey = copiedKey();
    expect(newKey).not.toBe(oldKey);
    await expect(connect(oldKey)).rejects.toThrow();
    const again = await connect(newKey);
    expect(errorText(await again.client.callTool(overview))).toBeNull();
  });

  it('refuses calls on a session opened with the old key', async () => {
    await service.setEnabled(true);
    const { client } = await connect(copiedKey());
    await service.resetKey();
    await expect(client.callTool(overview)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('asking the person in their own app', () => {
  it('asks in plain words and runs the action once', async () => {
    await service.setEnabled(true);
    const { client, asked } = await connect(copiedKey(), { answer: choose('Allow once') });
    expect(errorText(await client.callTool(createPlaylist))).toBeNull();
    expect(asked).toEqual([expect.objectContaining({
      message: 'Allow "Create playlist" ("Sunday") in LumaCast?',
      requestedSchema: expect.objectContaining({
        required: ['answer'],
        properties: { answer: expect.objectContaining({ type: 'string', enum: ['Allow once', 'Always allow', 'Block'] }) },
      }),
    })]);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ actionId: 'playlist.create', decision: 'auto', principal: { kind: 'mcp', appName: 'claude-code' } }),
      expect.anything(),
    );
    expect(configStore.load().permissions.apps).toEqual({});
    await client.callTool(createPlaylist);
    expect(asked).toHaveLength(2);
  });

  it('saves "Always allow" as the rule for every app and stops asking', async () => {
    await service.setEnabled(true);
    const { client, asked } = await connect(copiedKey(), { answer: choose('Always allow') });
    await client.callTool(createPlaylist);
    await client.callTool(createPlaylist);
    expect(asked).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(configStore.load().permissions).toEqual({ chat: {}, apps: { 'playlist.create': 'auto' } });
  });

  it.each<[string, Answer]>([
    ['Block', choose('Block')],
    ['decline', () => ({ action: 'decline' })],
    ['cancel', () => ({ action: 'cancel' })],
    ['an answer that was never offered', choose('Yes')],
    ['an accepted form with no answer', () => ({ action: 'accept' })],
    ['a failing client', () => { throw new Error('no window'); }],
  ])('does not run the action after %s', async (_name, answer) => {
    await service.setEnabled(true);
    const { client } = await connect(copiedKey(), { answer });
    expect(errorText(await client.callTool(createPlaylist))).toContain('didn’t allow this');
    expect(request).not.toHaveBeenCalled();
    expect(configStore.load().permissions.apps).toEqual({});
  });

  it('refuses without asking when the app cannot ask, or the person blocked the action', async () => {
    await service.setEnabled(true);
    const { client } = await connect(copiedKey());
    expect(errorText(await client.callTool(createPlaylist))).toMatch(/Settings › Assistant › Permissions › Apps on this (Mac|computer)/);
    configStore.setPermissions('apps', { 'playlist.create': 'deny' });
    const able = await connect(copiedKey(), { answer: choose('Allow once') });
    expect(errorText(await able.client.callTool(createPlaylist))).toContain('blocked this action');
    expect(able.asked).toHaveLength(0);
    expect(request).not.toHaveBeenCalled();
  });

  it('withdraws the question when the app cancels the call', async () => {
    await service.setEnabled(true);
    let asking: AbortSignal | undefined;
    const { client, asked } = await connect(copiedKey(), {
      answer: (_request, signal) => {
        if (asked.length === 1) return { action: 'decline' };
        asking = signal;
        return new Promise(() => {});
      },
    });
    // The SDK client ignores a cancellation of request id 0, which is the first question.
    await client.callTool(createPlaylist);
    const controller = new AbortController();
    const call = client.callTool(createPlaylist, undefined, { signal: controller.signal });
    const rejected = expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(asking).toBeDefined());
    controller.abort();
    await rejected;
    await vi.waitFor(() => expect(asking!.aborted).toBe(true));
    expect(request).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ['the project changes', () => service.cancelProjectCalls()],
    ['the action is blocked', () => configStore.setPermissions('apps', { 'playlist.create': 'deny' })],
    ['apps are turned off', () => service.setEnabled(false)],
    ['the key is reset', () => service.resetKey()],
  ])('does not act on a late yes once %s', async (_name, change) => {
    await service.setEnabled(true);
    let answer!: (result: ElicitResult) => void;
    const { client, asked } = await connect(copiedKey(), { answer: () => new Promise((resolve) => { answer = resolve; }) });
    const call = client.callTool(createPlaylist, undefined, { timeout: 500 }).catch(() => null);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await change();
    answer({ action: 'accept', content: { answer: 'Always allow' } });
    await call;
    expect(request).not.toHaveBeenCalled();
    expect(configStore.load().permissions.apps['playlist.create']).not.toBe('auto');
  });
});

describe('connected apps', () => {
  it('lists apps by the name they give, connected ones first', async () => {
    await service.setEnabled(true);
    const key = copiedKey();
    const seen = vi.fn();
    service.onStatus(seen);
    const first = await connect(key, { name: 'codex-mcp-client', title: '  Codex\u202E\n CLI ' });
    await vi.waitFor(() => expect(service.status().apps).toEqual([{ name: 'Codex CLI', connected: true, lastUsedAt: expect.any(String) }]));
    await connect(key, { name: 'x'.repeat(500) });
    await connect(key, { name: ' ' });
    await vi.waitFor(() => expect(service.status().apps).toHaveLength(3));
    const names = service.status().apps.map((app) => app.name);
    expect(names).toContain('Unknown app');
    expect(names).toContain(`${'x'.repeat(59)}…`);

    seen.mockClear();
    await (first.client.transport as StreamableHTTPClientTransport).terminateSession();
    await vi.waitFor(() => expect(seen).toHaveBeenCalled());
    expect(service.status().apps.at(-1)).toMatchObject({ name: 'Codex CLI', connected: false });
    expect(configStore.load().mcp.apps).toHaveLength(3);
  });

  it('tells apps which tools only read and which are risky', async () => {
    await service.setEnabled(true);
    const { client } = await connect(copiedKey());
    const { tools } = await client.listTools();
    const hints = (id: Parameters<typeof toolNameForAction>[0]) => tools.find((tool) => tool.name === toolNameForAction(id))?.annotations;
    expect(hints('playlist.list')).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(hints('playlist.create')).toEqual({ readOnlyHint: false, destructiveHint: false });
    expect(hints('playlist.delete')).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(hints('slide.take')).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(hints('clipboard.read')).toBeUndefined();
  });
});

describe('chat sessions', () => {
  const answer: McpCallResult = { ok: true, content: [{ type: 'text', text: 'from the chat' }] };

  it('works with outside apps off, without letting their key in or showing up as an app', async () => {
    const key = copiedKey();
    const handler = vi.fn<McpChatToolHandler>(async () => answer);
    const chat = await service.openChatSession(handler);
    expect(service.status()).toMatchObject({ enabled: false, running: false, apps: [] });
    await expect(connect(key, { endpoint: chat.endpoint })).rejects.toThrow();

    configStore.setPermissions('apps', { 'playlist.create': 'deny' });
    const { client, asked } = await connect(chat.token, { endpoint: chat.endpoint, answer: choose('Block') });
    const result = await client.callTool(createPlaylist);
    expect(result.content).toEqual([{ type: 'text', text: 'from the chat' }]);
    expect(handler).toHaveBeenCalledExactlyOnceWith('playlist_create', { name: 'Sunday' }, expect.any(AbortSignal));
    await client.readResource({ uri: 'lumacast://playlists' });
    expect(handler).toHaveBeenLastCalledWith('playlist_list', {}, expect.any(AbortSignal));
    expect(asked).toHaveLength(0);
    expect(request).not.toHaveBeenCalled();
    expect(service.status().apps).toEqual([]);
  });

  it('stops accepting the token and cancels calls once closed, and leaves other chats alone', async () => {
    let signal!: AbortSignal;
    const chat = await service.openChatSession((_name, _args, callSignal) => {
      signal = callSignal;
      return new Promise(() => {});
    });
    const other = await service.openChatSession(async () => answer);
    const { client } = await connect(chat.token, { endpoint: chat.endpoint });
    const call = client.callTool(overview, undefined, { timeout: 500 }).catch(() => null);
    await vi.waitFor(() => expect(signal).toBeDefined());
    chat.close();
    chat.close();
    expect(signal.aborted).toBe(true);
    await call;
    await expect(connect(chat.token, { endpoint: other.endpoint })).rejects.toThrow();
    const alive = await connect(other.token, { endpoint: other.endpoint });
    expect(errorText(await alive.client.callTool(overview))).toBeNull();
    other.close();
    await vi.waitFor(async () => { await expect(fetch(other.endpoint)).rejects.toThrow(); });
  });

  it('survives outside apps being turned off, and they survive a chat closing', async () => {
    await service.setEnabled(true);
    const key = copiedKey();
    const chat = await service.openChatSession(async () => answer);
    const outside = await connect(key);
    const inside = await connect(chat.token, { endpoint: chat.endpoint });

    expect(await service.setEnabled(false)).toMatchObject({ enabled: false, running: false });
    await expect(outside.client.callTool(overview)).rejects.toThrow();
    expect(errorText(await inside.client.callTool(overview))).toBeNull();

    expect(await service.setEnabled(true)).toMatchObject({ enabled: true, running: true });
    const back = await connect(key);
    chat.close();
    expect(errorText(await back.client.callTool(overview))).toBeNull();
    await expect(inside.client.callTool(overview)).rejects.toThrow();
  });
});
