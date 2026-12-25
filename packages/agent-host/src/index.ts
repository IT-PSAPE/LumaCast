// Public entry for @lumacast/agent-host. Main-process only: it keeps files,
// starts provider apps and talks to providers. Windows use
// @lumacast/agent-model and @lumacast/agent-chat.
export { createAgentHost } from './host';
export type { AgentHandlers, AgentHostOptions, AgentMcpServer } from './host';
export type { AgentAppInfo, AgentToolRequest, AgentToolResponse, AgentTools, McpCallResult, McpChatSession, McpChatToolHandler, McpContent } from './tools';
export type { ProviderPicture, ProviderToolDefinition } from './providers';
export type { AgentPictureSource } from './attachment-store';
export { AgentConfigStore } from './agent-config-store';
export { listApps, recordAppUse } from './outside-apps';
export type { AgentSafeStorage } from './credential-store';
export { AgentRuntime, serialiseToolResult } from './agent-runtime';
export { DocumentExtractionError, EXTRACTABLE_DOCUMENT_EXTENSIONS, extractDocumentText } from './document-extraction';
