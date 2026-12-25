import type { AgentPermissionDecision, AgentPrincipal, AgentRules } from '@lumacast/agent-model';
import type { ProviderPicture, ProviderToolDefinition } from './providers';

/** One tool call, checked and with its permission decided. A `deny` never gets this far. */
export interface AgentToolRequest {
  principal: AgentPrincipal;
  actionId: string;
  params: unknown;
  decision: Exclude<AgentPermissionDecision, 'deny'>;
  batchId: string | null;
}

/** `alwaysAllow` is the person's answer to an `ask`; it becomes the tool's rule. */
export type AgentToolResponse =
  | { outcome: 'succeeded'; result: unknown; pictures?: ProviderPicture[]; alwaysAllow?: true }
  | { outcome: 'failed'; error: string; alwaysAllow?: true }
  /** `user` when the person said no; anything else is why the app refused. */
  | { outcome: 'denied'; reason: string }
  /** Nothing went through, or not all of it. What did is never called cancelled. */
  | { outcome: 'cancelled'; alwaysAllow?: true };

/** `looks`: the tool shows pictures of what is there, so the assistant can check its work with it. It changes nothing. */
export type AgentToolDefinition = ProviderToolDefinition & { looks?: true };

/** What the assistant can do in one app. */
export interface AgentTools {
  rules: AgentRules;
  definitions(): AgentToolDefinition[];
  /** The tool behind a name the model used, or `null` when there is none. */
  idOf(name: string): string | null;
  nameOf(id: string): string;
  /** The arguments as the tool takes them. Throws what is wrong with them, for the model to correct. */
  decode(id: string, args: unknown): unknown;
  /**
   * Asks first when the decision says so, and says when that is over if the
   * work after it can take a while. Failures come back as an outcome.
   * `signal` ends the call; `replySignal` also reaches what the call leaves
   * running, for as long as the reply lasts.
   */
  request(input: AgentToolRequest, options: { signal: AbortSignal; replySignal?: AbortSignal; onAllowed?: () => void }): Promise<AgentToolResponse>;
  /** Calls between these two belong together, so they undo together. An app without them makes each call a step of its own. */
  beginBatch?(principal: AgentPrincipal): string;
  endBatch?(batchId: string, principal: AgentPrincipal): void;
  /** What is open now, for the start of a reply; `null` when there is nothing to say. */
  describeContext(principal: AgentPrincipal, signal: AbortSignal): Promise<string | null>;
}

/** What the assistant is told and what it calls the app. */
export interface AgentAppInfo {
  /** The app's name as people know it, e.g. "LumaCast". */
  name: string;
  /** Who the assistant is and how to work in this app. */
  preamble: string;
}

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** What a call over MCP is answered with; `error` is shown to the model/client verbatim, never a raw exception. */
export type McpCallResult = { ok: true; content: McpContent[] } | { ok: false; error: string };

/** Runs one tool call from a chat's provider app. The chat does permissions, approval and dispatch itself. */
export type McpChatToolHandler = (toolName: string, args: unknown, signal: AbortSignal) => Promise<McpCallResult>;

/** A provider app's private way in to the app's MCP server, for one chat. */
export interface McpChatSession {
  endpoint: string;
  /** Bearer token, held only in memory. It stops working when the session closes. */
  token: string;
  close(): void;
}
