// The module-level queue of actions waiting for the user's answer. Kept free
// of React and UI imports so the dispatcher and tests can drive it directly.
// It, not the chat, is the source of truth: a request survives closing the
// chat or switching to another conversation.
import type { ActionId } from '@lumacast/commands';
import type { Id } from '@lumacast/kernel';
import type { AgentPrincipal } from '@lumacast/protocol';

export type AgentPermissionAnswer = 'allow-once' | 'always-allow' | 'deny';

export interface AgentPermissionPrompt {
  principal: AgentPrincipal;
  actionId: ActionId;
  params: unknown;
  /** Lets main's cancellation close this prompt. */
  requestId: string;
}

interface QueueEntry {
  prompt: AgentPermissionPrompt;
  resolve: (answer: AgentPermissionAnswer) => void;
}

let queue: readonly QueueEntry[] = [];
const subscribers = new Set<() => void>();

function publish(next: readonly QueueEntry[]): void {
  queue = next;
  for (const notify of subscribers) notify();
}

export function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}

export function getQueue(): readonly QueueEntry[] {
  return queue;
}

/** The first chat with a request waiting. Outside apps ask in their own window, so theirs never count. */
export function waitingThreadId(entries: readonly QueueEntry[] = queue): Id | null {
  for (const { prompt } of entries) {
    if (prompt.principal.kind === 'in-app') return prompt.principal.threadId;
  }
  return null;
}

/** Queues a prompt and resolves with the user's answer. */
export function requestAgentPermission(prompt: AgentPermissionPrompt): Promise<AgentPermissionAnswer> {
  return new Promise<AgentPermissionAnswer>((resolve) => {
    publish([...queue, { prompt, resolve }]);
  });
}

/** Answers one prompt, or does nothing when it has already been answered or cancelled. */
export function answerAgentPermission(requestId: string, answer: AgentPermissionAnswer): void {
  const entry = queue.find((item) => item.prompt.requestId === requestId);
  if (!entry) return;
  publish(queue.filter((item) => item !== entry));
  entry.resolve(answer);
}

/**
 * Closes the prompt for a request main has stopped waiting on (cancelled, timed
 * out, client gone), answering it as a denial so the action cannot run.
 */
export function cancelAgentPermissionPrompt(requestId: string): void {
  answerAgentPermission(requestId, 'deny');
}

/**
 * Denies and clears every queued prompt. Used when the dispatcher unmounts, so
 * a pending request is answered rather than left hanging in main.
 */
export function denyAllAgentPermissionPrompts(): void {
  const pending = queue;
  publish([]);
  for (const entry of pending) entry.resolve('deny');
}
