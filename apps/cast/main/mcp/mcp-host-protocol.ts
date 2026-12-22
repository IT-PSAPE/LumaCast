import type { ActionToolDefinition } from '@lumacast/protocol';

/**
 * The typed, structured-clone-safe wire contract between `mcp-host.ts` (the
 * utility process that speaks MCP Streamable HTTP) and `McpService` in main
 * (`mcp-service-proxy.ts`), mirroring the same `process.parentPort` /
 * `utilityProcess` command-and-event shape `persistence-host.ts`/`ndi-host.ts`
 * already use.
 *
 * The host is a protocol translator only: it never touches the repository,
 * files, or config. Every tool call and resource read a connected MCP client
 * makes crosses back to main as a `call` event. Main answers with a
 * `call-result` carrying the same `requestId`, or receives a `cancel-call`
 * event when the client cancels or its session closes. While a call is open,
 * main can have the host ask the person in the calling app (`ask`), which is
 * answered by one `ask-result` unless the call is cancelled first.
 */

/**
 * A bearer token the host accepts, by its hash only. `apps` is the one key
 * outside apps share; `chat` is a token main made for a provider app it runs
 * itself.
 */
export interface McpHostCredential {
  kind: 'apps' | 'chat';
  tokenHash: string;
}

/** A tool as the host lists it, with the hints a client uses to tell reading from changing. */
export interface McpToolSpec extends Pick<ActionToolDefinition, 'name' | 'description' | 'inputSchema'> {
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
}

/** A resource the host can list in `resources/list`. Parameterized resources (e.g. `lumacast://playlist/{id}`) are readable but deliberately not listed here — see `mcp-host.ts`. */
export interface McpResourceSpec {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/** One piece of content in a tool result or resource read, before the host maps it into the MCP-shaped `TextContent`/`ImageContent`/`*ResourceContents`. */
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string /* base64 */; mimeType: string };

/** What a client asked for: a tool call, or a resource read. */
export type McpCallTarget = { kind: 'tool'; toolName: string; params: unknown } | { kind: 'resource'; uri: string };

/** What a call is answered with; `error` is shown to the model/client verbatim, never a raw exception. */
export type McpCallResult = { ok: true; content: McpContent[] } | { ok: false; error: string };

/** What the person chose in the calling app. Anything but a clear yes, including no answer, is `no`. */
export type McpAskAnswer = 'once' | 'always' | 'no';

// ---------------------------------------------------------------------------
// Main -> host
// ---------------------------------------------------------------------------

export type McpHostCommand =
  | { type: 'start'; port: number | null; credentials: McpHostCredential[]; tools: McpToolSpec[]; resources: McpResourceSpec[] }
  /** Replaces the accepted tokens. Sessions opened with one that is gone close at once. */
  | { type: 'set-credentials'; credentials: McpHostCredential[] }
  | { type: 'stop' }
  | { type: 'ask'; requestId: string; message: string }
  | { type: 'call-result'; requestId: string; result: McpCallResult };

// ---------------------------------------------------------------------------
// Host -> main
// ---------------------------------------------------------------------------

export type McpHostEvent =
  | { type: 'ready'; port: number }
  | { type: 'error'; message: string }
  /** `canAsk`: the client said it can put a question to the person. */
  | { type: 'session-opened'; sessionId: string; tokenHash: string; appName: string; canAsk: boolean }
  /** Whether the client still seems to be there. HTTP clients often vanish without closing their session. */
  | { type: 'session-connected'; sessionId: string; connected: boolean }
  | { type: 'session-closed'; sessionId: string }
  | { type: 'call'; requestId: string; sessionId: string; target: McpCallTarget }
  | { type: 'ask-result'; requestId: string; answer: McpAskAnswer }
  | { type: 'cancel-call'; requestId: string }
  | { type: 'stopped' };
