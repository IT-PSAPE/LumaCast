import { useAgentActionDispatcher } from './use-agent-action-dispatcher';

/**
 * Mount point for the agent action dispatcher, which is a hook. Renders
 * nothing: a request that needs an answer appears in the chat, under the step
 * that asked. Mounted once, in `App.tsx`, inside every provider the executors
 * reach.
 */
export function AgentActionDispatcher() {
  useAgentActionDispatcher();
  return null;
}
