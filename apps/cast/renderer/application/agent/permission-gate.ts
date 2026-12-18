import type { AgentActionResponse } from '@lumacast/protocol';

/**
 * Whether an approved action may still run. A prompt can sit open after main
 * stopped waiting (Stop, timeout, client gone); an Allow that arrives then must
 * not execute, so cancellation is re-checked after the prompt and again right
 * before the action runs.
 */
export function cancelledResponse(requestId: string, isCancelled: (requestId: string) => boolean): AgentActionResponse | null {
  return isCancelled(requestId) ? { requestId, outcome: 'cancelled' } : null;
}
