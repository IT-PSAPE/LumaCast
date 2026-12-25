// Public entry for @lumacast/agent-host. Main-process only: it keeps files,
// starts provider apps and talks to providers. Windows use
// @lumacast/agent-model and @lumacast/agent-chat.
export { createAgentHost } from './host';
export type { AgentHandlers, AgentMcpServer } from './host';
export type { AgentAppInfo, AgentToolDefinition, AgentTools, McpCallResult, McpChatSession, McpChatToolHandler, McpContent } from './tools';
export type { ProviderPicture } from './providers';
export type { AgentPictureSource } from './attachment-store';
export { AgentConfigStore } from './agent-config-store';
export { listApps, recordAppUse } from './outside-apps';
export type { AgentSafeStorage } from './credential-store';
export { AgentRuntime } from './agent-runtime';
export { lookingRules } from './looking';
export { serialiseToolResult } from './tool-results';
export { extractDocumentText } from './document-extraction';
