import type { AgentModelInfo, AgentProviderApp, AgentProviderId } from '@lumacast/agent-model';
import type { ProviderMessage, ProviderStreamEvent } from '../providers';

export interface ProviderAppChatRequest {
  model: string;
  system: string;
  /** The whole conversation. The last message is the one to answer. */
  messages: ProviderMessage[];
  /** The app's own MCP server: the only tools the app may use, and where it calls them. */
  mcp: { endpoint: string; token: string };
  signal: AbortSignal;
}

/**
 * A provider's own app on this computer, used instead of an API key.
 *
 * It differs from a `ProviderAdapter` in who runs the loop: the app calls
 * tools itself, over MCP, and `chat` covers the whole reply rather than one
 * model turn. It never yields `tool_call_end`, and it reports `usage` once per
 * model response.
 */
export interface ProviderApp {
  readonly provider: AgentProviderId;
  /** `null` when the app isn't installed. */
  status(refresh?: boolean): Promise<AgentProviderApp | null>;
  /** Opens the app's own sign-in. Resolves when the person has finished or given up. */
  signIn(): Promise<void>;
  /** The model the app itself would use comes first. */
  listModels(refresh?: boolean): Promise<AgentModelInfo[]>;
  chat(request: ProviderAppChatRequest): AsyncIterable<ProviderStreamEvent>;
  /** Ends every process the app started. */
  dispose(): void;
}
