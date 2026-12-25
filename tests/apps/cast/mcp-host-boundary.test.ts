import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JSONRPCMessage, MessageExtraInfo, RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { McpHostCommand, McpHostEvent } from '../../../apps/cast/main/mcp/mcp-host-protocol';

const state = vi.hoisted(() => ({
  createServer: vi.fn(),
  transports: [] as unknown[],
  listenErrors: [] as Error[],
  startGate: null as Promise<void> | null,
  handleGate: null as Promise<void> | null,
  handleError: null as unknown,
  headersBeforeError: false,
  closeError: false,
  realWeb: false,
  streamWeb: false,
}));

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>();
  return { ...actual, default: { ...actual, createServer: state.createServer }, createServer: state.createServer };
});

// Keep the real SDK server and its request schemas. This transport substitutes
// the socket-facing adapter and passes JSON-RPC messages to that server.
vi.mock('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: class {
    private fakeSessionId: string | undefined;
    private messageListener?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
    private closeListener?: () => void;
    private web?: WebStandardStreamableHTTPServerTransport;
    private closedStreams = new Set<RequestId>();
    onerror?: (error: Error) => void;
    messages: JSONRPCMessage[] = [];
    closed = false;
    constructor(private options: { sessionIdGenerator: () => string }) {
      if (state.realWeb) this.web = new WebStandardStreamableHTTPServerTransport(options);
      state.transports.push(this);
    }
    get sessionId() { return this.web?.sessionId ?? this.fakeSessionId; }
    get onmessage() { return this.web?.onmessage ?? this.messageListener; }
    set onmessage(listener: ((message: JSONRPCMessage, extra?: MessageExtraInfo) => void) | undefined) {
      if (this.web) this.web.onmessage = listener;
      else this.messageListener = listener;
    }
    get onclose() { return this.web?.onclose ?? this.closeListener; }
    set onclose(listener: (() => void) | undefined) {
      if (this.web) this.web.onclose = listener;
      else this.closeListener = listener;
    }
    async start() {
      if (state.startGate) await state.startGate;
      await this.web?.start();
    }
    async close() {
      if (state.closeError) throw new Error('peer already closed');
      this.closed = true;
      if (this.web) await this.web.close();
      else this.onclose?.();
    }
    closeSSEStream(id: RequestId) {
      if (this.web) this.web.closeSSEStream(id);
      else this.closedStreams.add(id);
    }
    async send(message: JSONRPCMessage, options?: { relatedRequestId?: RequestId }) {
      if ('id' in message && message.id !== undefined && this.closedStreams.has(message.id)) {
        throw new Error(`No connection established for request ID: ${String(message.id)}`);
      }
      this.messages.push(message);
      await this.web?.send(message, options);
    }
    async handleRequest(req: { method: string; headers: Record<string, string> }, res: ResponsePort, body: JSONRPCMessage) {
      if (state.handleGate) await state.handleGate;
      if (state.handleError) {
        if (state.headersBeforeError) res.writeHead(200, {});
        throw state.handleError;
      }
      if (this.web) {
        const response = await this.web.handleRequest(new Request('http://127.0.0.1/mcp', {
          method: req.method,
          headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...req.headers },
        }), { parsedBody: body });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (state.streamWeb) {
          if (!response.body) {
            res.forward(response);
            res.end('');
            return;
          }
          const [clientBody, observerBody] = response.body.tee();
          res.forward(new Response(clientBody, { status: response.status, headers: response.headers }));
          res.end(await new Response(observerBody).text());
          return;
        }
        res.end(await response.text());
        return;
      }
      if (req.method === 'DELETE') await this.close();
      else if (body) {
        if (!this.sessionId && 'method' in body && body.method === 'initialize') this.fakeSessionId = this.options.sessionIdGenerator();
        this.onmessage?.(body);
      }
      res.end('');
    }
  },
}));

class ResponsePort extends EventEmitter {
  requestBody?: string;
  status = 200;
  headers: Record<string, string> = {};
  body = '';
  headersSent = false;
  writableFinished = false;
  destroyed = false;
  forward!: (response: Response) => void;
  readonly response = new Promise<Response>((resolve) => { this.forward = resolve; });
  writeHead(status: number, headers: Record<string, string>) {
    this.status = status;
    this.headers = headers;
    this.headersSent = true;
    return this;
  }
  end(body: string) {
    this.body = body;
    this.writableFinished = true;
    this.emit('close');
    return this;
  }
  abort() { this.destroyed = true; this.emit('close'); }
}

class HttpPort extends EventEmitter {
  requestTimeout = 0;
  headersTimeout = 0;
  listens: Array<[number, string]> = [];
  closed = false;
  responses: ResponsePort[] = [];
  constructor(readonly handle: (req: unknown, res: ResponsePort) => void) { super(); }
  listen(port: number, host: string, callback: () => void) {
    this.listens.push([port, host]);
    const error = state.listenErrors.shift();
    queueMicrotask(() => error ? this.emit('error', error) : callback());
  }
  address() { return { port: this.listens.at(-1)?.[0] || 43127 }; }
  close(callback: () => void) { this.closed = true; callback(); }
  open(options: { url?: string; method?: string; headers?: Record<string, string>; body?: string; streamError?: Error }) {
    const chunks = options.streamError
      ? (async function* () { yield Buffer.from('partial'); throw options.streamError; })()
      : options.body === undefined ? [] : [Buffer.from(options.body)];
    const req = Readable.from(chunks);
    Object.assign(req, { url: options.url ?? '/mcp', method: options.method ?? 'POST', headers: options.headers ?? {} });
    const res = new ResponsePort();
    res.requestBody = options.body;
    this.responses.push(res);
    const done = new Promise<void>((resolve) => res.once('close', resolve));
    this.handle(req, res);
    return { res, done };
  }
  async request(options: { url?: string; method?: string; headers?: Record<string, string>; body?: string; streamError?: Error }) {
    const { res, done } = this.open(options);
    await done;
    // Allow the host to retain or close its session after handleRequest returns.
    await Promise.resolve();
    return res;
  }
}

interface TransportPort {
  sessionId?: string;
  messages: Array<{ id?: number; result?: unknown; error?: unknown }>;
  closed: boolean;
}

const token = 'test-only-token';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const credential = { kind: 'apps' as const, tokenHash: sha256(token) };
const authorization = { authorization: `Bearer ${token}` };
const initialize = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
});
const originalParentPort = Object.getOwnPropertyDescriptor(process, 'parentPort');

let parent: EventEmitter;
let events: McpHostEvent[];
let servers: HttpPort[];
function command(data: McpHostCommand) { parent.emit('message', { data }); }
function start(port: number | null = null) {
  command({
    type: 'start', port, credentials: [credential],
    tools: [{
      name: 'project_getOverview', description: 'Overview', inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true, destructiveHint: false },
    }],
    resources: [{ uri: 'lumacast://playlists', name: 'Playlists', mimeType: 'application/json' }],
    instructions: 'Look at what you change.',
  });
}
/** The call the host forwarded for a tool name or resource URI. */
function callFor(named: string): Extract<McpHostEvent, { type: 'call' }> {
  for (const event of events) {
    if (event.type === 'call' && (event.target.kind === 'tool' ? event.target.toolName : event.target.uri) === named) return event;
  }
  throw new Error(`No call was forwarded for ${named}`);
}
function rpc(id: string | number, method: string, params?: unknown) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
}

beforeEach(async () => {
  vi.resetModules();
  parent = new EventEmitter();
  events = [];
  servers = [];
  state.transports.length = 0;
  state.listenErrors.length = 0;
  state.startGate = null;
  state.handleGate = null;
  state.handleError = null;
  state.headersBeforeError = false;
  state.closeError = false;
  state.realWeb = false;
  state.streamWeb = false;
  state.createServer.mockReset().mockImplementation((handler: HttpPort['handle']) => {
    const server = new HttpPort(handler);
    servers.push(server);
    return server;
  });
  Object.defineProperty(process, 'parentPort', {
    configurable: true, value: Object.assign(parent, { postMessage: (event: McpHostEvent) => events.push(event) }),
  });
  await import('../../../apps/cast/main/mcp/mcp-host');
});

afterEach(() => {
  if (originalParentPort) Object.defineProperty(process, 'parentPort', originalParentPort);
  else Reflect.deleteProperty(process, 'parentPort');
});

describe('MCP utility host HTTP boundary', () => {
  it('checks origin, path and bearer credentials before accepting a request', async () => {
    start(32100);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready', port: 32100 }));
    const server = servers[0]!;
    expect(server.listens).toEqual([[32100, '127.0.0.1']]);
    expect(server).toMatchObject({ requestTimeout: 30_000, headersTimeout: 10_000 });
    expect((await server.request({ headers: { origin: 'https://example.test' } })).status).toBe(403);
    expect((await server.request({ headers: { origin: 'not a URL' } })).status).toBe(403);
    expect((await server.request({ headers: { origin: 'http://example.test:32100' } })).status).toBe(403);
    expect((await server.request({ headers: { origin: 'https://localhost:32100' } })).status).toBe(403);
    expect((await server.request({ headers: { origin: 'http://localhost:32101' } })).status).toBe(403);
    expect((await server.request({ url: '/other', headers: authorization })).status).toBe(404);
    expect((await server.request({ headers: {} })).status).toBe(401);
    expect((await server.request({ headers: { authorization: 'bearer test-only-token' } })).headers['WWW-Authenticate']).toBe('Bearer');
    expect((await server.request({ headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    command({ type: 'set-credentials', credentials: [{ ...credential, tokenHash: 'bad hash' }] });
    expect((await server.request({ headers: authorization })).status).toBe(401);
    command({ type: 'set-credentials', credentials: [credential] });
    expect((await server.request({ method: 'GET', headers: authorization })).status).toBe(404);
    expect((await server.request({ headers: { ...authorization, origin: 'http://localhost:32100' }, body: '{}' })).status).toBe(400);
    command({ type: 'set-credentials', credentials: [] });
    expect((await server.request({ headers: authorization, body: initialize })).status).toBe(401);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    expect(server.closed).toBe(true);
  });

  it('rejects malformed and oversized bodies before creating a session', async () => {
    start();
    const server = servers[0]!;
    expect((await server.request({ headers: authorization, body: '{' })).status).toBe(400);
    expect((await server.request({ headers: authorization, body: JSON.stringify(Array(101).fill({})) })).status).toBe(400);
    expect((await server.request({ headers: authorization, body: JSON.stringify('a'.repeat(4 * 1024 * 1024)) })).status).toBe(413);
    let nested: unknown = {};
    for (let index = 0; index < 66; index++) nested = { nested };
    expect((await server.request({ headers: authorization, body: JSON.stringify(nested) })).status).toBe(413);
    expect((await server.request({ headers: authorization, body: JSON.stringify({ values: Array(100_001).fill(0) }) })).status).toBe(413);
    expect(state.transports).toHaveLength(0);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('translates SDK tool and resource requests and correlates replies to the owning client', async () => {
    start();
    const server = servers[0]!;
    await server.request({ headers: authorization, body: initialize });
    const transport = state.transports[0] as TransportPort;
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({ id: 1, result: expect.any(Object) })));
    const sessionHeaders = { ...authorization, 'mcp-session-id': transport.sessionId! };
    expect((await server.request({ headers: { ...authorization, 'mcp-session-id': 'missing' }, body: '{}' })).status).toBe(404);
    command({ type: 'set-credentials', credentials: [credential, { kind: 'chat', tokenHash: sha256('other') }] });
    expect((await server.request({
      headers: { authorization: 'Bearer other', 'mcp-session-id': transport.sessionId! }, body: rpc(2, 'tools/list'),
    })).status).toBe(404);
    const send = async (body: string) => { await server.request({ headers: sessionHeaders, body }); };
    await send(rpc(2, 'tools/list'));
    await send(rpc(3, 'resources/list'));
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 2, result: { tools: [{
        name: 'project_getOverview', description: 'Overview', inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true, destructiveHint: false },
      }] },
    })));
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 3, result: { resources: [{ uri: 'lumacast://playlists', name: 'Playlists', mimeType: 'application/json' }] },
    })));
    await send(rpc(4, 'tools/call', { name: 'project_getOverview' }));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      type: 'call', sessionId: transport.sessionId, target: { kind: 'tool', toolName: 'project_getOverview', params: {} },
    })));
    const toolCall = callFor('project_getOverview');
    command({ type: 'call-result', requestId: 'unknown', result: { ok: false, error: 'ignored' } });
    command({ type: 'call-result', requestId: toolCall.requestId, result: { ok: true, content: [
      { type: 'text', text: 'summary' }, { type: 'image', data: 'YWJj', mimeType: 'image/png' },
    ] } });
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 4, result: { content: [{ type: 'text', text: 'summary' }, { type: 'image', data: 'YWJj', mimeType: 'image/png' }], isError: false },
    })));
    await send(rpc(5, 'tools/call', { name: 'bad', arguments: { value: 1 } }));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'call', target: { kind: 'tool', toolName: 'bad', params: { value: 1 } } })));
    const failedCall = callFor('bad');
    command({ type: 'call-result', requestId: failedCall.requestId, result: { ok: false, error: 'denied' } });
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 5, result: { content: [{ type: 'text', text: 'denied' }], isError: true },
    })));
    await send(rpc(6, 'resources/read', { uri: 'lumacast://playlists' }));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'call', target: { kind: 'resource', uri: 'lumacast://playlists' } })));
    const resource = callFor('lumacast://playlists');
    command({ type: 'call-result', requestId: resource.requestId, result: { ok: true, content: [
      { type: 'text', text: '[]' }, { type: 'image', data: 'YWJj', mimeType: 'image/png' },
    ] } });
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 6, result: { contents: [
        { uri: 'lumacast://playlists', mimeType: 'text/plain', text: '[]' },
        { uri: 'lumacast://playlists', mimeType: 'image/png', blob: 'YWJj' },
      ] },
    })));
    await send(rpc(7, 'resources/read', { uri: 'lumacast://missing' }));
    const missing = await vi.waitFor(() => callFor('lumacast://missing'));
    command({ type: 'call-result', requestId: missing.requestId, result: { ok: false, error: 'not found' } });
    await vi.waitFor(() => expect(transport.messages).toContainEqual(expect.objectContaining({
      id: 7, error: expect.objectContaining({ message: expect.stringContaining('not found') }),
    })));
    await server.request({ method: 'DELETE', headers: sessionHeaders });
    expect((await server.request({ headers: sessionHeaders, body: rpc(8, 'tools/list') })).status).toBe(404);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('falls back from a busy port, ignores duplicate start, and reports other listen errors', async () => {
    state.listenErrors.push(Object.assign(new Error('busy'), { code: 'EADDRINUSE' }));
    start(30000);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready', port: 43127 }));
    start(30001);
    expect(servers).toHaveLength(1);
    expect(servers[0]!.listens).toEqual([[30000, '127.0.0.1'], [0, '127.0.0.1']]);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    state.listenErrors.push(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    start(30002);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'error', message: 'permission denied' }));
    start(30003);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready', port: 30003 }));
    command({ type: 'stop' });
    await vi.waitFor(() => expect(servers[2]!.closed).toBe(true));
  });

  it('closes only the sessions whose token is withdrawn', async () => {
    start();
    const chatToken = { kind: 'chat' as const, tokenHash: sha256('chat') };
    command({ type: 'set-credentials', credentials: [credential, chatToken] });
    const server = servers[0]!;
    await server.request({ headers: authorization, body: initialize });
    await server.request({ headers: { authorization: 'Bearer chat' }, body: initialize });
    const [outside, chat] = state.transports as TransportPort[];
    const headers = { ...authorization, 'mcp-session-id': outside!.sessionId! };
    await server.request({ headers, body: rpc(2, 'tools/call', { name: 'some_tool' }) });
    const call = await vi.waitFor(() => callFor('some_tool'));
    command({ type: 'set-credentials', credentials: [chatToken] });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'cancel-call', requestId: call.requestId }));
    expect(events).toContainEqual({ type: 'session-closed', sessionId: outside!.sessionId });
    expect(outside!.closed).toBe(true);
    expect(chat!.closed).toBe(false);
    expect((await server.request({ headers, body: rpc(3, 'tools/list') })).status).toBe(401);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('does not open a session for a token withdrawn while it was being opened', async () => {
    let resume!: () => void;
    state.startGate = new Promise<void>((resolve) => { resume = resolve; });
    start();
    const { done } = servers[0]!.open({ headers: authorization, body: initialize });
    await vi.waitFor(() => expect(state.transports).toHaveLength(1));
    command({ type: 'set-credentials', credentials: [] });
    resume();
    await done;
    await vi.waitFor(() => expect((state.transports[0] as TransportPort).closed).toBe(true));
    expect(events.some((event) => event.type === 'session-opened')).toBe(false);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('reports an app as gone once it goes quiet, and later drops its session', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      start();
      const server = servers[0]!;
      await server.request({ headers: authorization, body: initialize });
      const { sessionId } = state.transports[0] as TransportPort;
      const headers = { ...authorization, 'mcp-session-id': sessionId! };
      expect(events).toContainEqual({ type: 'session-opened', sessionId, tokenHash: credential.tokenHash, appName: 'test', canAsk: false });
      const states = () => events.filter((event) => event.type === 'session-connected').map((event) => event.connected);
      vi.advanceTimersByTime(60_000);
      expect(states()).toEqual([]);
      vi.advanceTimersByTime(90_000);
      expect(states()).toEqual([false]);
      await server.request({ headers, body: rpc(2, 'tools/list') });
      expect(states()).toEqual([false, true]);
      vi.advanceTimersByTime(61 * 60_000);
      expect(events).toContainEqual({ type: 'session-closed', sessionId });
      expect((await server.request({ headers, body: rpc(3, 'tools/list') })).status).toBe(404);
    } finally {
      vi.useRealTimers();
      command({ type: 'stop' });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    }
  });

  it('gives a person minutes to answer, then takes silence as a no', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      start();
      const server = servers[0]!;
      const askable = JSON.parse(initialize) as { params: { capabilities: unknown } };
      askable.params.capabilities = { elicitation: {} };
      await server.request({ headers: authorization, body: JSON.stringify(askable) });
      const transport = state.transports[0] as TransportPort;
      const headers = { ...authorization, 'mcp-session-id': transport.sessionId! };
      const question = (id: number) => vi.waitFor(() => {
        const message = transport.messages.find((entry) => 'method' in entry && entry.method === 'elicitation/create' && entry.id === id);
        if (!message) throw new Error('Not asked yet');
      });
      for (const name of ['answered', 'ignored']) await server.request({ headers, body: rpc(name, 'tools/call', { name }) });
      const answered = await vi.waitFor(() => callFor('answered'));
      const ignored = await vi.waitFor(() => callFor('ignored'));

      command({ type: 'ask', requestId: answered.requestId, message: 'Allow it?' });
      await question(0);
      command({ type: 'ask', requestId: ignored.requestId, message: 'Allow it?' });
      await question(1);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(events.some((event) => event.type === 'ask-result')).toBe(false);
      await server.request({
        headers, body: JSON.stringify({ jsonrpc: '2.0', id: 0, result: { action: 'accept', content: { answer: 'Allow once' } } }),
      });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'ask-result', requestId: answered.requestId, answer: 'once' }));
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'ask-result', requestId: ignored.requestId, answer: 'no' }));
    } finally {
      vi.useRealTimers();
      command({ type: 'stop' });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    }
  });

  it('closes a session if the initialization response is abandoned during connection', async () => {
    let resume!: () => void;
    state.startGate = new Promise<void>((resolve) => { resume = resolve; });
    start();
    const server = servers[0]!;
    const { res, done } = server.open({ headers: authorization, body: initialize });
    await vi.waitFor(() => expect(state.transports).toHaveLength(1));
    res.abort();
    resume();
    await done;
    const transport = state.transports[0] as TransportPort;
    await vi.waitFor(() => expect(transport.closed).toBe(true));
    expect(transport.sessionId).toBeUndefined();
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('forwards client cancellation and session closure to the matching main-process calls', async () => {
    start();
    const server = servers[0]!;
    await server.request({ headers: authorization, body: initialize });
    const transport = state.transports[0] as TransportPort;
    const headers = { ...authorization, 'mcp-session-id': transport.sessionId! };
    await server.request({ headers, body: rpc(2, 'tools/call', { name: 'some_tool', arguments: {} }) });
    await server.request({ headers, body: rpc(3, 'resources/read', { uri: 'lumacast://playlists' }) });
    await vi.waitFor(() => expect(events.filter((event) => event.type === 'call')).toHaveLength(2));
    const tool = callFor('some_tool');
    const resource = callFor('lumacast://playlists');
    await server.request({
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }),
    });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'cancel-call', requestId: tool.requestId }));
    expect(events).not.toContainEqual({ type: 'cancel-call', requestId: resource.requestId });
    command({ type: 'call-result', requestId: tool.requestId, result: { ok: true, content: [] } });
    await server.request({ method: 'DELETE', headers });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'cancel-call', requestId: resource.requestId }));
    expect(transport.messages.some((message) => message.id === 2 || message.id === 3)).toBe(false);
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });

  it('settles real SDK POST streams for cancelled zero and empty IDs within their own session', async () => {
    state.realWeb = true;
    start();
    const server = servers[0]!;
    try {
      await server.request({ headers: authorization, body: initialize });
      await server.request({ headers: authorization, body: initialize });
      const first = state.transports[0] as TransportPort;
      const second = state.transports[1] as TransportPort;
      const firstHeaders = { ...authorization, 'mcp-session-id': first.sessionId! };
      const secondHeaders = { ...authorization, 'mcp-session-id': second.sessionId! };
      const zero = server.open({ headers: firstHeaders, body: rpc(0, 'tools/call', { name: 'zero' }) });
      const empty = server.open({ headers: firstHeaders, body: rpc('', 'resources/read', { uri: 'lumacast://empty' }) });
      const other = server.open({ headers: firstHeaders, body: rpc(1, 'tools/call', { name: 'other' }) });
      const separate = server.open({ headers: secondHeaders, body: rpc(0, 'tools/call', { name: 'separate' }) });
      await vi.waitFor(() => expect(events.filter((event) => event.type === 'call')).toHaveLength(4));
      const zeroCall = callFor('zero');
      const emptyCall = callFor('lumacast://empty');
      const cancel = async (requestId: string | number) => server.request({
        headers: firstHeaders, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }),
      });
      expect((await cancel(0)).status).toBe(202);
      expect((await cancel('')).status).toBe(202);
      await vi.waitFor(() => {
        expect(zero.res.writableFinished).toBe(true);
        expect(empty.res.writableFinished).toBe(true);
      });
      expect(zero.res.body).not.toContain('"id":0');
      expect(empty.res.body).not.toContain('"id":""');
      expect(events).toContainEqual({ type: 'cancel-call', requestId: zeroCall.requestId });
      expect(events).toContainEqual({ type: 'cancel-call', requestId: emptyCall.requestId });
      expect(other.res.writableFinished).toBe(false);
      expect(separate.res.writableFinished).toBe(false);
      for (const call of [callFor('other'), callFor('separate')]) {
        command({ type: 'call-result', requestId: call.requestId, result: { ok: true, content: [{ type: 'text', text: 'done' }] } });
      }
      await vi.waitFor(() => {
        expect(other.res.writableFinished).toBe(true);
        expect(separate.res.writableFinished).toBe(true);
      });
      expect(other.res.body).toContain('done');
      expect(separate.res.body).toContain('done');
    } finally {
      command({ type: 'stop' });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    }
  });

  it('closes a cancelled SDK client POST without delivering an unknown response ID', async () => {
    state.realWeb = true;
    state.streamWeb = true;
    start();
    const server = servers[0]!;
    const fetchPort = async (_url: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const { res, done } = server.open({
        method: init?.method, headers: { ...headers, ...authorization },
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      const response = await res.response;
      // A network round trip lets the host retain the initialized session
      // before the client sends its initialized notification.
      if (typeof init?.body === 'string' && init.body.includes('"method":"initialize"')) {
        await done;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return response;
    };
    const sdk = new Client({ name: 'test client', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), { fetch: fetchPort });
    const errors: Error[] = [];
    sdk.onerror = (error) => errors.push(error);
    try {
      await sdk.connect(transport);
      const controller = new AbortController();
      const pending = sdk.callTool({ name: 'slow' }, undefined, { signal: controller.signal });
      const rejected = expect(pending).rejects.toThrow();
      await vi.waitFor(() => callFor('slow'));
      controller.abort();
      await rejected;
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'cancel-call' })));
      const response = server.responses.find((port) => port.requestBody?.includes('"name":"slow"'))!;
      await vi.waitFor(() => expect(response.writableFinished).toBe(true));
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(errors).toEqual([]);
      expect(response.body).not.toContain('"id":1');
    } finally {
      await sdk.close();
      command({ type: 'stop' });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    }
  });

  it('keeps a batched POST open for other calls and discards only cancelled replies', async () => {
    state.realWeb = true;
    start();
    const server = servers[0]!;
    try {
      await server.request({ headers: authorization, body: initialize });
      const transport = state.transports[0] as TransportPort;
      const headers = { ...authorization, 'mcp-session-id': transport.sessionId! };
      const batch = server.open({ headers, body: JSON.stringify([
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'cancel-one' } },
        { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'lumacast://cancel-two' } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'finish' } },
        { jsonrpc: '2.0', id: 5, method: 'tools/list' },
      ]) });
      await vi.waitFor(() => expect(events.filter((event) => event.type === 'call')).toHaveLength(3));
      for (const requestId of [2, 3]) {
        const response = await server.request({
          headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }),
        });
        expect(response.status).toBe(202);
      }
      await vi.waitFor(() => expect(events.filter((event) => event.type === 'cancel-call')).toHaveLength(2));
      expect(batch.res.writableFinished).toBe(false);
      const finish = callFor('finish');
      command({ type: 'call-result', requestId: finish.requestId, result: { ok: true, content: [{ type: 'text', text: 'done' }] } });
      await vi.waitFor(() => expect(batch.res.writableFinished).toBe(true));
      expect(batch.res.body).toContain('"id":4');
      expect(batch.res.body).toContain('"id":5');
      expect(batch.res.body).not.toContain('"id":2');
      expect(batch.res.body).not.toContain('"id":3');
      const followUp = await server.request({ headers, body: rpc(6, 'tools/list') });
      expect(followUp.body).toContain('"id":6');
    } finally {
      command({ type: 'stop' });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    }
  });

  it('cancels pending calls during shutdown even if a session cannot close', async () => {
    start();
    const server = servers[0]!;
    await server.request({ headers: authorization, body: initialize });
    const transport = state.transports[0] as TransportPort;
    await server.request({
      headers: { ...authorization, 'mcp-session-id': transport.sessionId! },
      body: rpc(2, 'tools/call', { name: 'some_tool' }),
    });
    const call = await vi.waitFor(() => callFor('some_tool'));
    state.closeError = true;
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    expect(events).toContainEqual({ type: 'cancel-call', requestId: call.requestId });
    expect(server.closed).toBe(true);
  });

  it('reports unexpected request failures and continues shutdown if a peer fails to close', async () => {
    start();
    const server = servers[0]!;
    await server.request({ headers: authorization, body: initialize });
    const transport = state.transports[0] as TransportPort;
    const headers = { ...authorization, 'mcp-session-id': transport.sessionId! };
    state.handleError = new Error('transport failed');
    expect(await server.request({ headers, body: rpc(2, 'tools/list') })).toMatchObject({
      status: 500, body: 'Internal Server Error',
    });
    expect(events).toContainEqual({ type: 'error', message: 'transport failed' });
    state.handleError = 'stream failed';
    state.headersBeforeError = true;
    expect(await server.request({ headers, body: rpc(3, 'tools/list') })).toMatchObject({
      status: 200, body: 'Internal Server Error',
    });
    expect(events).toContainEqual({ type: 'error', message: 'stream failed' });
    state.closeError = true;
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
    expect(server.closed).toBe(true);
  });

  it('closes an uninitialized session when the transport fails and reports interrupted request streams', async () => {
    start(80);
    const server = servers[0]!;
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'ready', port: 80 }));
    expect((await server.request({ headers: { ...authorization, origin: 'http://127.0.0.1' }, body: '{}' })).status).toBe(400);
    expect(await server.request({ headers: authorization, streamError: new Error('request interrupted') })).toMatchObject({
      status: 500, body: 'Internal Server Error',
    });
    expect(events).toContainEqual({ type: 'error', message: 'request interrupted' });
    state.handleError = new Error('initialization failed');
    expect((await server.request({ headers: authorization, body: initialize })).status).toBe(500);
    expect((state.transports[0] as TransportPort).closed).toBe(true);
    state.handleError = null;
    await server.request({ headers: authorization, body: initialize });
    expect((state.transports[1] as TransportPort).sessionId).toEqual(expect.any(String));
    command({ type: 'stop' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'stopped' }));
  });
});

it('requires an Electron parent port', async () => {
  vi.resetModules();
  Object.defineProperty(process, 'parentPort', { configurable: true, value: null });
  await expect(import('../../../apps/cast/main/mcp/mcp-host')).rejects.toThrow('process.parentPort is null');
});
