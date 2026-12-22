import crypto from 'node:crypto';
import http from 'node:http';
import { JsonRequestLimitError, readBoundedJsonRequest } from '@lumacast/desktop';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  InitializeRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type CallToolResult,
  type ImageContent,
  type Implementation,
  type JSONRPCMessage,
  type ReadResourceResult,
  type RequestId,
  type TextContent,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  McpAskAnswer,
  McpCallResult,
  McpCallTarget,
  McpContent,
  McpHostCommand,
  McpHostCredential,
  McpHostEvent,
  McpResourceSpec,
  McpToolSpec,
} from './mcp-host-protocol';
import { plainText } from './plain-text';

/**
 * The MCP host: a utility process, forked by `McpService`
 * (`apps/cast/main/mcp/mcp-service-proxy.ts`), that speaks MCP Streamable HTTP on a
 * loopback-only `http.Server` at `/mcp`. It is a protocol translator only —
 * it never touches the repository, the filesystem, or the agent config file.
 * Every tool call and resource read a connected client makes is forwarded to
 * main as a `call` event over `process.parentPort` (mirroring
 * `persistence-host.ts`/`ndi-host.ts`) and answered by exactly one
 * `call-result` command. When main needs the person's OK first, it has the
 * host put the question to them in the calling app (MCP elicitation).
 *
 * Security happens entirely in `handleRequest`, before anything reaches the
 * SDK transport: Origin check (DNS rebinding), then path, then bearer auth.
 */

const parentPort = process.parentPort;
if (!parentPort) {
  throw new Error('mcp-host must run as an Electron utility process (process.parentPort is null)');
}

const HOST_NAME = 'lumacast';
const HOST_VERSION = '1.0.0';
const APP_NAME_MAX_LENGTH = 60;

/** A session with no open connection still counts as connected for this long after its last request. */
const CONNECTED_GRACE_MS = 2 * 60_000;
/** After this long with no open connection the app is taken to be gone. One that returns is told to start a new session. */
const SESSION_IDLE_MS = 60 * 60_000;
const SESSION_SWEEP_MS = 15_000;

/** How long a person has to answer in their app; the SDK's own default would give up after a minute. */
const ASK_TIMEOUT_MS = 10 * 60_000;
const ASK_ANSWERS: Readonly<Record<string, McpAskAnswer>> = { 'Allow once': 'once', 'Always allow': 'always', Block: 'no' };

export const MCP_REQUEST_LIMITS = {
  maxBytes: 4 * 1024 * 1024, // SDK default; scene/tool payloads can exceed Flux's photo requests.
  maxBatchMessages: 100,
  maxElements: 100_000, // Bound aggregate work before SDK schemas or main-process dispatch.
  maxDepth: 64,
} as const;

interface SessionEntry {
  server: Server;
  transport: StreamableHTTPServerTransport;
  credential: McpHostCredential;
  batches: Map<RequestId, ResponseBatch>;
  /** Responses still being written, including the stream many clients hold open for server messages. */
  openResponses: number;
  lastActiveAt: number;
  connected: boolean;
}

interface PendingCall {
  resolve: (result: McpCallResult) => void;
  ask: (message: string) => Promise<McpAskAnswer>;
}

interface ResponseBatch {
  remaining: Set<RequestId>;
  cancelled: Array<{ id: RequestId; message: JSONRPCMessage }>;
}

let httpServer: http.Server | null = null;
let boundPort = 0;
let credentials: McpHostCredential[] = [];
let currentTools: McpToolSpec[] = [];
let currentResources: McpResourceSpec[] = [];
const sessions = new Map<string, SessionEntry>();
const pendingCalls = new Map<string, PendingCall>();
let sweepTimer: NodeJS.Timeout | null = null;

// ---------------------------------------------------------------------------
// Token verification — deliberately re-implemented rather than imported from
// `apps/cast/main/agent/permission-policy.ts` (same sha256-hex algorithm as
// `hashMcpToken` there). The host is bundled standalone
// (`electron.vite.config.ts`) and stays decoupled from the rest of
// `apps/cast/main/agent`; the two copies must move in step, the same convention
// `resolveLocalMediaSourcePath` uses across the persistence utility-process
// boundary.
// ---------------------------------------------------------------------------

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}

function hashesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf-8');
  const right = Buffer.from(b, 'utf-8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** Every credential is compared even after a match, so response time does not leak which position matched. */
function verifyToken(token: string): McpHostCredential | null {
  if (token.length === 0) return null;
  const candidate = hashToken(token);
  let matched: McpHostCredential | null = null;
  for (const credential of credentials) {
    if (hashesMatch(credential.tokenHash, candidate)) matched = credential;
  }
  return matched;
}

/** Reading a body or opening a session takes time, and the token can be revoked meanwhile. */
function isAccepted(credential: McpHostCredential): boolean {
  return credentials.some((candidate) => candidate.tokenHash === credential.tokenHash);
}

function bearerTokenFromHeader(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return '';
  return value.slice('Bearer '.length).trim();
}

/** DNS-rebinding guard: an absent Origin is allowed (most non-browser MCP clients omit it); a present one must name this exact loopback host and port. */
function isAllowedOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:') return false;
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return false;
  const originPort = url.port ? Number(url.port) : 80;
  return originPort === boundPort;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function setConnected(sessionId: string, session: SessionEntry, connected: boolean): void {
  if (session.connected === connected) return;
  session.connected = connected;
  emit({ type: 'session-connected', sessionId, connected });
}

/** Counts a response as open until its connection ends, however it ends. */
function trackResponse(sessionId: string, session: SessionEntry, res: http.ServerResponse): void {
  session.lastActiveAt = Date.now();
  setConnected(sessionId, session, true);
  if (res.destroyed) return;
  session.openResponses += 1;
  res.once('close', () => {
    session.openResponses -= 1;
    session.lastActiveAt = Date.now();
  });
}

function removeSession(sessionId: string): void {
  if (sessions.delete(sessionId)) emit({ type: 'session-closed', sessionId });
}

/** Closing the transport also aborts the session's open calls, which cancels them in main. */
async function closeSession(sessionId: string, session: SessionEntry): Promise<void> {
  removeSession(sessionId);
  try {
    await session.transport.close();
  } catch {
    // Best-effort: the peer may already be gone.
  }
}

function sweepSessions(): void {
  const now = Date.now();
  for (const [sessionId, session] of [...sessions]) {
    if (session.openResponses > 0) continue;
    const idleFor = now - session.lastActiveAt;
    // Main closes a chat session itself when the chat is done with it.
    if (idleFor >= SESSION_IDLE_MS && session.credential.kind === 'apps') void closeSession(sessionId, session);
    else if (idleFor >= CONNECTED_GRACE_MS) setConnected(sessionId, session, false);
  }
}

function setCredentials(next: McpHostCredential[]): void {
  credentials = next;
  for (const [sessionId, session] of [...sessions]) {
    if (!isAccepted(session.credential)) void closeSession(sessionId, session);
  }
}

// ---------------------------------------------------------------------------
// Main <-> host call correlation
// ---------------------------------------------------------------------------

function cancelCall(requestId: string): void {
  const call = pendingCalls.get(requestId);
  if (!call) return;
  pendingCalls.delete(requestId);
  emit({ type: 'cancel-call', requestId });
  call.resolve({ ok: false, error: 'Cancelled' });
}

function sendCall(sessionId: string, target: McpCallTarget, signal: AbortSignal, ask: PendingCall['ask']): Promise<McpCallResult> {
  if (signal.aborted) return Promise.resolve({ ok: false, error: 'Cancelled' });
  const requestId = crypto.randomUUID();
  return new Promise<McpCallResult>((resolve) => {
    const onAbort = () => cancelCall(requestId);
    pendingCalls.set(requestId, {
      ask,
      resolve: (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
    });
    signal.addEventListener('abort', onAbort, { once: true });
    emit({ type: 'call', requestId, sessionId, target });
  });
}

async function answerAsk(requestId: string, message: string): Promise<void> {
  const call = pendingCalls.get(requestId);
  if (!call) return;
  const answer = await call.ask(message);
  if (pendingCalls.get(requestId) === call) emit({ type: 'ask-result', requestId, answer });
}

function toToolContent(content: McpContent): TextContent | ImageContent {
  return content.type === 'image'
    ? { type: 'image', data: content.data, mimeType: content.mimeType }
    : { type: 'text', text: content.text };
}

function toResourceContents(uri: string, content: McpContent[]): ReadResourceResult['contents'] {
  return content.map((piece) =>
    piece.type === 'image'
      ? { uri, mimeType: piece.mimeType, blob: piece.data }
      : { uri, mimeType: 'text/plain', text: piece.text },
  );
}

// ---------------------------------------------------------------------------
// Per-session MCP server
// ---------------------------------------------------------------------------

function createMcpServer(sessionId: () => string, calls: Map<RequestId, AbortController>): Server {
  const server = new Server({ name: HOST_NAME, version: HOST_VERSION }, { capabilities: { tools: {}, resources: {} } });

  // Keep the SDK's signal live so the transport can release its request
  // correlation without sending a response to a client that cancelled it.
  // The SDK's default cancellation handler skips valid IDs such as 0 and ''.
  server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
    if (params.requestId !== undefined) calls.get(params.requestId)?.abort();
  });

  const callSignal = (requestId: RequestId, signal: AbortSignal): AbortSignal => {
    const call = calls.get(requestId);
    return call ? AbortSignal.any([signal, call.signal]) : signal;
  };

  /**
   * Asks the person in the calling app. The question travels on the call's own
   * response stream (`relatedRequestId`), so it reaches clients that hold no
   * other stream open, and it is withdrawn when the call is.
   */
  const askFor = (requestId: RequestId, signal: AbortSignal) => async (message: string): Promise<McpAskAnswer> => {
    try {
      const { action, content } = await server.elicitInput({
        message,
        requestedSchema: {
          type: 'object',
          properties: { answer: { type: 'string', title: 'Answer', enum: Object.keys(ASK_ANSWERS) } },
          required: ['answer'],
        },
      }, { relatedRequestId: requestId, signal, timeout: ASK_TIMEOUT_MS });
      const answer = action === 'accept' ? content?.answer : undefined;
      return typeof answer === 'string' && Object.hasOwn(ASK_ANSWERS, answer) ? ASK_ANSWERS[answer]! : 'no';
    } catch {
      // Refused by the client, malformed, timed out or cancelled: not a yes.
      return 'no';
    }
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: currentTools.map(
      (tool): Tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as unknown as Tool['inputSchema'],
        annotations: tool.annotations,
      }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const signal = callSignal(extra.requestId, extra.signal);
    const target: McpCallTarget = { kind: 'tool', toolName: request.params.name, params: request.params.arguments ?? {} };
    const result = await sendCall(sessionId(), target, signal, askFor(extra.requestId, signal));
    if (!result.ok) return { content: [{ type: 'text', text: result.error }], isError: true };
    return { content: result.content.map(toToolContent), isError: false };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: currentResources.map((resource) => ({
      uri: resource.uri,
      name: resource.name,
      description: resource.description,
      mimeType: resource.mimeType,
    })),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request, extra): Promise<ReadResourceResult> => {
    const uri = request.params.uri;
    const signal = callSignal(extra.requestId, extra.signal);
    const result = await sendCall(sessionId(), { kind: 'resource', uri }, signal, askFor(extra.requestId, signal));
    if (!result.ok) throw new Error(result.error);
    return { contents: toResourceContents(uri, result.content) };
  });

  return server;
}

// ---------------------------------------------------------------------------
// HTTP request handling
// ---------------------------------------------------------------------------

function refuseToken(res: http.ServerResponse): void {
  res.writeHead(401, { 'content-type': 'text/plain', 'WWW-Authenticate': 'Bearer' }).end('Unauthorized');
}

/** What an app calls itself, as it introduced itself in `initialize`. */
function appNameOf(info: Implementation): string {
  return plainText(info.title, APP_NAME_MAX_LENGTH) || plainText(info.name, APP_NAME_MAX_LENGTH) || 'Unknown app';
}

async function handleMcpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0 && !isAllowedOrigin(origin)) {
    res.writeHead(403, { 'content-type': 'text/plain' }).end('Forbidden');
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname !== '/mcp') {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
    return;
  }

  const token = bearerTokenFromHeader(req.headers.authorization);
  const credential = verifyToken(token);
  if (!credential) {
    refuseToken(res);
    return;
  }

  const sessionHeader = req.headers['mcp-session-id'];
  const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
  const existing = sessionId ? sessions.get(sessionId) : undefined;

  if (sessionId !== undefined && (!existing || existing.credential.tokenHash !== credential.tokenHash)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
    return;
  }

  if (!existing && req.method !== 'POST') {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
    return;
  }

  let body: unknown;
  if (req.method === 'POST') {
    try { body = await readBoundedJsonRequest(req, MCP_REQUEST_LIMITS); }
    catch (error) {
      if (!(error instanceof JsonRequestLimitError)) throw error;
      res.writeHead(error.status, { 'content-type': 'text/plain', connection: 'close' }).end(error.message);
      return;
    }
    if (!isAccepted(credential)) {
      refuseToken(res);
      return;
    }
  }
  if (existing && sessionId) {
    trackResponse(sessionId, existing, res);
    const ids = Array.isArray(body) ? body.filter(isJSONRPCRequest).map((request) => request.id) : [];
    const batch: ResponseBatch | undefined = ids.length > 1
      ? { remaining: new Set(ids), cancelled: [] }
      : undefined;
    if (batch) for (const id of ids) existing.batches.set(id, batch);
    try {
      await existing.transport.handleRequest(req, res, body);
    } finally {
      if (batch) for (const id of ids) if (existing.batches.get(id) === batch) existing.batches.delete(id);
    }
    return;
  }
  const initialize = InitializeRequestSchema.safeParse(body);
  if (!initialize.success) {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Initialize a session first');
    return;
  }

  const { clientInfo, capabilities } = initialize.data.params;
  const calls = new Map<RequestId, AbortController>();
  const batches = new Map<RequestId, ResponseBatch>();
  // The server only needs the session id once a call arrives, after `initialize` set it.
  const server = createMcpServer(() => transport.sessionId ?? '', calls);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    maxRequestBodySize: MCP_REQUEST_LIMITS.maxBytes,
  });
  let closed = false;
  transport.onclose = () => {
    closed = true;
    calls.clear();
    if (transport.sessionId) removeSession(transport.sessionId);
  };
  let retained = false;
  let aborted = false;
  let closing: Promise<void> | undefined;
  const closeServer = () => closing ??= server.close();
  const onResponseClose = () => {
    if (res.writableFinished) return;
    aborted = true;
    void closeServer().catch(() => {});
  };
  res.once('close', onResponseClose);
  try {
    await server.connect(transport);
    // Register before the SDK schedules handlers, so an immediately following
    // cancellation cannot race the start of a tool or resource call.
    const receive = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if (isJSONRPCRequest(message) && (message.method === 'tools/call' || message.method === 'resources/read')) {
        calls.set(message.id, new AbortController());
      }
      receive?.(message, extra);
    };
    const send = transport.send.bind(transport);
    const discard = async (cancelled: ResponseBatch['cancelled']): Promise<void> => {
      // A POST can contain multiple requests. Close its stream only after
      // every other response has been sent, then release the SDK correlations.
      transport.closeSSEStream(cancelled[0]!.id);
      for (const response of cancelled) {
        try {
          await send(response.message);
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith('No connection established for request ID:')) throw error;
        }
      }
    };
    transport.send = async (message, options) => {
      if (!(isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) || message.id === undefined) {
        await send(message, options);
        return;
      }
      const id = message.id;
      const batch = batches.get(id);
      try {
        const cancelled = calls.get(id)?.signal.aborted === true;
        if (batch) {
          if (cancelled) batch.cancelled.push({ id, message });
          else await send(message, options);
          batch.remaining.delete(id);
          if (batch.remaining.size === 0 && batch.cancelled.length > 0) await discard(batch.cancelled);
        } else if (cancelled) {
          await discard([{ id, message }]);
        } else {
          await send(message, options);
        }
      } finally {
        // Also release entries for requests rejected by SDK validation before
        // an application handler was called.
        calls.delete(id);
      }
    };
    if (aborted || res.destroyed) return;
    await transport.handleRequest(req, res, body);
    if (transport.sessionId && !closed && !aborted && isAccepted(credential) && (!res.destroyed || res.writableFinished)) {
      sessions.set(transport.sessionId, {
        server, transport, credential, batches, openResponses: 0, lastActiveAt: Date.now(), connected: true,
      });
      emit({
        type: 'session-opened',
        sessionId: transport.sessionId,
        tokenHash: credential.tokenHash,
        appName: appNameOf(clientInfo),
        canAsk: capabilities.elicitation?.form !== undefined,
      });
      retained = true;
    }
  } finally {
    res.off('close', onResponseClose);
    if (!retained) await closeServer();
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function emit(event: McpHostEvent): void {
  parentPort.postMessage(event);
}

function startServer(command: Extract<McpHostCommand, { type: 'start' }>): void {
  if (httpServer) return; // already started; a second 'start' is a no-op.
  credentials = command.credentials;
  currentTools = command.tools;
  currentResources = command.resources;

  const server = http.createServer((req, res) => {
    void handleMcpRequest(req, res).catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal Server Error');
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  httpServer = server;
  sweepTimer ??= setInterval(sweepSessions, SESSION_SWEEP_MS);

  const tryListen = (port: number): void => {
    const onListenError = (error: NodeJS.ErrnoException): void => {
      server.off('error', onListenError);
      if (error.code === 'EADDRINUSE' && port !== 0) {
        tryListen(0);
        return;
      }
      httpServer = null;
      emit({ type: 'error', message: error.message });
    };
    server.once('error', onListenError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onListenError);
      const address = server.address();
      boundPort = typeof address === 'object' && address !== null ? address.port : port;
      emit({ type: 'ready', port: boundPort });
    });
  };
  tryListen(command.port ?? 0);
}

async function stopServer(): Promise<void> {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  for (const [sessionId, session] of [...sessions]) await closeSession(sessionId, session);
  for (const requestId of pendingCalls.keys()) cancelCall(requestId);
  const server = httpServer;
  httpServer = null;
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  emit({ type: 'stopped' });
}

parentPort.on('message', (event: { data: McpHostCommand }) => {
  const command = event.data;
  switch (command.type) {
    case 'start':
      startServer(command);
      break;
    case 'set-credentials':
      setCredentials(command.credentials);
      break;
    case 'ask':
      void answerAsk(command.requestId, command.message);
      break;
    case 'stop':
      void stopServer();
      break;
    case 'call-result': {
      const call = pendingCalls.get(command.requestId);
      if (!call) return;
      pendingCalls.delete(command.requestId);
      call.resolve(command.result);
      break;
    }
  }
});
