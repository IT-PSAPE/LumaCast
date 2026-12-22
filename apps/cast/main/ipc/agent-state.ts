import type { AgentActionBroker } from '../agent/action-broker';
import type { AgentRuntime } from '../agent/agent-runtime';
import type { McpService } from '../mcp/mcp-service-proxy';

// Published singletons: the agent runtime and the MCP server dispatch through
// the same broker, and the MCP host (which lands separately) needs to reach
// both. All are `null` before `registerIpcHandlers` runs; callers must handle
// `null` rather than assume IPC is registered.
let agentActionBroker: AgentActionBroker | null = null;
let agentRuntime: AgentRuntime | null = null;
let agentMcpService: McpService | null = null;

export const getAgentActionBroker = (): AgentActionBroker | null => agentActionBroker;
export const getAgentRuntime = (): AgentRuntime | null => agentRuntime;
export const getAgentMcpService = (): McpService | null => agentMcpService;
export const setAgentActionBroker = (broker: AgentActionBroker | null): void => { agentActionBroker = broker; };
export const setAgentRuntime = (runtime: AgentRuntime | null): void => { agentRuntime = runtime; };
/** Called once the real MCP host is available; until then `getAgentMcpService` answers `null`. */
export const setAgentMcpService = (service: McpService): void => { agentMcpService = service; };
