import type { AgentConfig, AgentCredentialStatus, AgentModelInfo, AgentSettingsUpdate } from './config';
import type {
  AgentAttachFilesInput,
  AgentAttachFilesResult,
  AgentCopyMcpInstructionInput,
  AgentFilesystemRootInput,
  AgentListModelsInput,
  AgentMcpEnabledInput,
  AgentMcpStatus,
  AgentModelValidation,
  AgentPictureInput,
  AgentProviderInput,
  AgentRenameThreadInput,
  AgentSendMessageInput,
  AgentSetCredentialInput,
  AgentSetCredentialResult,
  AgentSetPermissionsInput,
  AgentSetThreadModelInput,
  AgentThreadEvent,
  AgentThreadIdInput,
  AgentUseProviderAppInput,
  AgentValidateModelInput,
} from './runtime';
import type { AgentThread, AgentThreadCreateInput, AgentThreadSummary } from './threads';

/**
 * The window's controls over the assistant. The model loop, the provider
 * credentials, and every agent-originated filesystem read live in main.
 */
export interface AgentApi {
  agentListThreads: () => Promise<AgentThreadSummary[]>;
  agentGetThread: (input: AgentThreadIdInput) => Promise<AgentThread | null>;
  agentCreateThread: (input: AgentThreadCreateInput) => Promise<AgentThread>;
  // A deleted thread can be put back with `agentRestoreThread` until the app quits.
  agentDeleteThread: (input: AgentThreadIdInput) => Promise<void>;
  agentRestoreThread: (input: AgentThreadIdInput) => Promise<AgentThreadSummary>;
  agentRenameThread: (input: AgentRenameThreadInput) => Promise<AgentThreadSummary>;
  agentSetThreadModel: (input: AgentSetThreadModelInput) => Promise<AgentThreadSummary>;
  // Returns as soon as the run is accepted: its output streams over
  // `AGENT_EVENTS.threadEvent`, because a run can take minutes and an
  // `ipcRenderer.invoke` round trip cannot.
  agentSendMessage: (input: AgentSendMessageInput) => Promise<{ runId: string }>;
  // Runs the last message again after a failed reply, replacing that reply.
  agentRetryMessage: (input: AgentThreadIdInput) => Promise<{ runId: string }>;
  agentAttachFiles: (input: AgentAttachFilesInput) => Promise<AgentAttachFilesResult>;
  /** A thread's picture as a data URL, or `null` when its file is gone. */
  agentGetPicture: (input: AgentPictureInput) => Promise<string | null>;
  agentStopGeneration: (input: AgentThreadIdInput) => Promise<void>;
  agentGetConfig: () => Promise<AgentConfig>;
  agentUpdateConfig: (update: AgentSettingsUpdate) => Promise<AgentConfig>;
  agentSetPermissions: (input: AgentSetPermissionsInput) => Promise<AgentConfig>;
  agentGetCredentialStatus: () => Promise<AgentCredentialStatus[]>;
  agentSetCredential: (input: AgentSetCredentialInput) => Promise<AgentSetCredentialResult>;
  agentDeleteCredential: (input: AgentProviderInput) => Promise<AgentCredentialStatus[]>;
  // The provider's own app on this computer. Signing in opens that app's own
  // sign-in and resolves once it finishes.
  agentUseProviderApp: (input: AgentUseProviderAppInput) => Promise<AgentCredentialStatus[]>;
  agentSignInProviderApp: (input: AgentProviderInput) => Promise<AgentCredentialStatus[]>;
  agentListModels: (input: AgentListModelsInput) => Promise<AgentModelInfo[]>;
  agentValidateModel: (input: AgentValidateModelInput) => Promise<AgentModelValidation>;
  /** Opens a directory picker; `null` when the user cancelled. */
  agentGrantFilesystemRoot: () => Promise<AgentConfig | null>;
  agentRevokeFilesystemRoot: (input: AgentFilesystemRootInput) => Promise<AgentConfig>;
  agentGetMcpStatus: () => Promise<AgentMcpStatus>;
  agentSetMcpEnabled: (input: AgentMcpEnabledInput) => Promise<AgentMcpStatus>;
  agentCopyMcpInstruction: (input: AgentCopyMcpInstructionInput) => Promise<void>;
}

/** What the assistant's window side needs from its app: the calls, their events, and two facts of the platform. */
export interface AgentBridge extends AgentApi {
  onAgentThreadEvent: (callback: (event: AgentThreadEvent) => void) => () => void;
  onAgentMcpStatus: (callback: (status: AgentMcpStatus) => void) => () => void;
  getPathForFile: (file: File) => string;
  platform: string;
}

export const AGENT_CHANNELS = {
  agentListThreads: 'agent:listThreads',
  agentGetThread: 'agent:getThread',
  agentCreateThread: 'agent:createThread',
  agentDeleteThread: 'agent:deleteThread',
  agentRestoreThread: 'agent:restoreThread',
  agentRenameThread: 'agent:renameThread',
  agentSetThreadModel: 'agent:setThreadModel',
  agentSendMessage: 'agent:sendMessage',
  agentRetryMessage: 'agent:retryMessage',
  agentAttachFiles: 'agent:attachFiles',
  agentGetPicture: 'agent:getPicture',
  agentStopGeneration: 'agent:stopGeneration',
  agentGetConfig: 'agent:getConfig',
  agentUpdateConfig: 'agent:updateConfig',
  agentSetPermissions: 'agent:setPermissions',
  agentGetCredentialStatus: 'agent:getCredentialStatus',
  agentSetCredential: 'agent:setCredential',
  agentDeleteCredential: 'agent:deleteCredential',
  agentUseProviderApp: 'agent:useProviderApp',
  agentSignInProviderApp: 'agent:signInProviderApp',
  agentListModels: 'agent:listModels',
  agentValidateModel: 'agent:validateModel',
  agentGrantFilesystemRoot: 'agent:grantFilesystemRoot',
  agentRevokeFilesystemRoot: 'agent:revokeFilesystemRoot',
  agentGetMcpStatus: 'agent:getMcpStatus',
  agentSetMcpEnabled: 'agent:setMcpEnabled',
  agentCopyMcpInstruction: 'agent:copyMcpInstruction',
} as const satisfies Record<keyof AgentApi, string>;

/** Main to window, one way: a run's output is streamed, and the MCP server's status changes without anyone asking. */
export const AGENT_EVENTS = {
  threadEvent: 'agent:threadEvent',
  mcpStatus: 'agent:mcpStatus',
} as const;
