import type { AgentBridge, AgentPermissionAnswer, AgentPermissionPrompt } from '@lumacast/agent-model';

/** What the window shows, so "these" and "this photo" mean something to the assistant. */
export interface OnScreen {
  view: 'library' | 'edit';
  shoot: string | null;
  photo: string | null;
  selected: readonly string[];
}

/** The chat and its settings, and what a tool call needs from the window. */
export interface AssistantBridge extends AgentBridge {
  /** A tool waits for the person. The call ends with `answer`, or with `onAskCancelled`. */
  onAsk: (callback: (prompt: AgentPermissionPrompt) => void) => () => void;
  onAskCancelled: (callback: (requestId: string) => void) => () => void;
  answer: (requestId: string, answer: AgentPermissionAnswer) => Promise<void>;
  setOnScreen: (onScreen: OnScreen) => Promise<void>;
}
