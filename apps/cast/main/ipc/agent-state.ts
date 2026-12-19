import type { AgentActionBroker } from '../agent/action-broker';
import type { AgentRuntime } from '../agent/agent-runtime';
import type { AgentMcpServiceLike } from '../mcp/mcp-service';

// Published singletons: the agent runtime and the MCP server dispatch through
// the same broker, and the MCP host (which lands separately) needs to reach
// both. All are `null` before `registerIpcHandlers` runs; callers must handle
// `null` rather than assume IPC is registered.
let agentActionBroker: AgentActionBroker | null = null;
let agentRuntime: AgentRuntime | null = null;
let agentMcpService: AgentMcpServiceLike | null = null;

export const getAgentActionBroker = (): AgentActionBroker | null => agentActionBroker;
export const getAgentRuntime = (): AgentRuntime | null => agentRuntime;
export const getAgentMcpService = (): AgentMcpServiceLike | null => agentMcpService;
export const setAgentActionBroker = (broker: AgentActionBroker | null): void => { agentActionBroker = broker; };
export const setAgentRuntime = (runtime: AgentRuntime | null): void => { agentRuntime = runtime; };
/** Called once the real MCP host is available; until then `getAgentMcpService` answers `null`. */
export const setAgentMcpService = (service: AgentMcpServiceLike): void => { agentMcpService = service; };
