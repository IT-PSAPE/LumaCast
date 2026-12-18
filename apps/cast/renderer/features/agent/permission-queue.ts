// The module-level prompt queue behind `AgentPermissionDialog`. Kept free of
// React and UI imports so the dispatcher and tests can drive it directly.
import type { ActionId, ActionRiskClass } from '@lumacast/commands';
import type { AgentPrincipal } from '@lumacast/protocol';

export type AgentPermissionAnswer = 'allow-once' | 'always-allow' | 'deny';

export interface AgentPermissionPrompt {
  principal: AgentPrincipal;
  actionId: ActionId;
  /** The action's human title from `ACTION_METADATA`. */
  title: string;
  risk: ActionRiskClass;
  params: unknown;
  /**
   * Set when an output is live and the interlock forced this prompt. The
   * decision is then per-action only — "Always allow" is withheld, because a
   * standing grant is exactly what the interlock exists to prevent.
   */
  interlock: boolean;
  /** Some actions require separate permission for more than one risk class. */
  allowAlways?: boolean;
  /** Lets main's cancellation close this prompt; absent prompts cannot be cancelled. */
  requestId?: string;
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

/** Queues a prompt and resolves with the user's answer once it reaches the front. */
export function requestAgentPermission(prompt: AgentPermissionPrompt): Promise<AgentPermissionAnswer> {
  return new Promise<AgentPermissionAnswer>((resolve) => {
    publish([...queue, { prompt, resolve }]);
  });
}

/** Answers the displayed prompt only if it is still at the front of the queue. */
export function popAgentPermission(answer: AgentPermissionAnswer, displayed?: AgentPermissionPrompt): void {
  const [head, ...rest] = queue;
  if (!head || (displayed && head.prompt !== displayed)) return;
  publish(rest);
  head.resolve(answer);
}

/**
 * Closes the prompt for a request main has stopped waiting on (cancelled, timed
 * out, client gone), answering it as a denial so the action cannot run.
 */
export function cancelAgentPermissionPrompt(requestId: string): void {
  const entry = queue.find((item) => item.prompt.requestId === requestId);
  if (!entry) return;
  publish(queue.filter((item) => item !== entry));
  entry.resolve('deny');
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
