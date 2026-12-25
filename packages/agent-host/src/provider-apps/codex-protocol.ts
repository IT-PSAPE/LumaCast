/**
 * The part of `codex app-server`'s protocol the assistant uses, as printed by
 * `codex app-server generate-ts`. Everything here comes from another program,
 * so fields are read defensively where a missing one would throw.
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface CodexModel {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  defaultReasoningEffort: string;
  /** Left out by versions that could not take pictures from here. */
  inputModalities?: string[];
}

export interface CodexModelPage {
  data: CodexModel[];
  nextCursor: string | null;
}

export interface CodexConfig {
  config: { mcp_servers?: Record<string, unknown> | null };
}

export interface CodexThreadStarted {
  thread: { id: string };
}

export interface CodexTurnError {
  message?: string;
  codexErrorInfo?: string | Record<string, { httpStatusCode?: number | null } | null> | null;
}

export type CodexContent = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string };

/** One entry of a conversation in the shape of OpenAI's Responses API, which is what Codex keeps. */
export type CodexHistoryItem =
  | { type: 'message'; role: 'user' | 'assistant'; content: (CodexContent | { type: 'output_text'; text: string })[] }
  | { type: 'function_call'; call_id: string; name: string; namespace: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string | CodexContent[] };
