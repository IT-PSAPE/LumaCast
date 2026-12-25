import {
  AGENT_EVENTS,
  decodeAgentAttachFilesInput,
  decodeAgentConfigUpdate,
  decodeAgentCopyMcpInstructionInput,
  decodeAgentFilesystemRootInput,
  decodeAgentListModelsInput,
  decodeAgentMcpEnabledInput,
  decodeAgentPictureInput,
  decodeAgentProviderInput,
  decodeAgentRenameThreadInput,
  decodeAgentSendMessageInput,
  decodeAgentSetCredentialInput,
  decodeAgentSetPermissionsInput,
  decodeAgentSetThreadModelInput,
  decodeAgentThreadCreateInput,
  decodeAgentThreadIdInput,
  decodeAgentUseProviderAppInput,
  decodeAgentValidateModelInput,
  type AgentApi,
  type AgentMcpInstructionFormat,
  type AgentMcpStatus,
} from '@lumacast/agent-model';
import type { CodecContext } from '@lumacast/kernel';
import { clipboard, type IpcMainInvokeEvent, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron';
import type { AgentConfigStore } from './agent-config-store';
import { AgentRuntime } from './agent-runtime';
import { AgentAttachmentStore, type AgentPictureSource } from './attachment-store';
import { AgentCredentialStore, type AgentSafeStorage } from './credential-store';
import { EXTRACTABLE_DOCUMENT_EXTENSIONS } from './document-extraction';
import { ModelCatalogCache } from './model-catalog-cache';
import { createProviderApps } from './provider-apps';
import { ProviderConnections } from './provider-connections';
import { pictureUrl } from './providers/sdk-shared';
import { AgentThreadStore } from './thread-store';
import type { AgentAppInfo, AgentTools, McpChatSession, McpChatToolHandler } from './tools';

/** The app's MCP server, as much of it as the assistant drives. */
export interface AgentMcpServer {
  openChatSession(handler: McpChatToolHandler): Promise<McpChatSession>;
  status(): AgentMcpStatus;
  setEnabled(enabled: boolean): Promise<AgentMcpStatus>;
  onStatus(callback: (status: AgentMcpStatus) => void): () => void;
  connectInstruction(format: AgentMcpInstructionFormat): string;
}

export interface AgentHostOptions {
  app: AgentAppInfo;
  userData: string;
  safeStorage: AgentSafeStorage;
  configStore: AgentConfigStore;
  tools: AgentTools;
  mcp: AgentMcpServer;
  pictures?: AgentPictureSource;
  /** Sends to the app's window, when there is one. */
  send(channel: string, payload: unknown): void;
  showOpenDialog(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<OpenDialogReturnValue>;
  /** Throws for a path the person never gave this window, by dropping or choosing it. */
  assertAttachable(path: string): void;
  /** Over the dialog that adds an allowed folder. */
  folderTitle?: string;
  /** How a refused argument is described in an error. */
  codecContext(method: keyof AgentApi): CodecContext;
}

/** Every call the window can make, before the app's own check of who is calling. */
export type AgentHandlers = {
  [Method in keyof AgentApi]: (event: IpcMainInvokeEvent, ...args: Parameters<AgentApi[Method]>) => ReturnType<AgentApi[Method]> | Awaited<ReturnType<AgentApi[Method]>>;
};

/** The assistant of one app: what its window can ask for, and the runs behind it. */
export function createAgentHost(options: AgentHostOptions) {
  const { app, userData, configStore, tools, mcp, pictures, send, showOpenDialog, codecContext } = options;
  const threads = new AgentThreadStore(userData);
  const attachments = new AgentAttachmentStore(app.name, pictures);
  // Stored keys are deliberately NOT decrypted here: on macOS that blocks the
  // main process on a Keychain prompt before the window can appear. Each key is
  // decrypted (and registered with the log redactor) on first use via
  // `AgentCredentialStore.getKey`, which is the only way a key enters memory.
  const connections = new ProviderConnections({
    appName: app.name,
    configStore,
    credentialStore: new AgentCredentialStore(userData, options.safeStorage),
    catalogs: new ModelCatalogCache(userData),
    apps: createProviderApps(app.name),
  });
  const runtime = new AgentRuntime({
    app,
    configStore,
    connections,
    threadStore: threads,
    attachments,
    tools,
    openChatSession: (handler) => mcp.openChatSession(handler),
    emit: (event) => send(AGENT_EVENTS.threadEvent, event),
  });
  mcp.onStatus((status) => send(AGENT_EVENTS.mcpStatus, status));

  const handlers: AgentHandlers = {
    // --- Threads -------------------------------------------------------------
    agentListThreads: () => threads.list(),
    agentGetThread: (_event, input) => threads.get(decodeAgentThreadIdInput(input, codecContext('agentGetThread')).id),
    agentCreateThread: (_event, input) => threads.create(decodeAgentThreadCreateInput(input, codecContext('agentCreateThread'))),
    agentDeleteThread: async (_event, input) => {
      const { id } = decodeAgentThreadIdInput(input, codecContext('agentDeleteThread'));
      // A thread whose run is still streaming would otherwise lose the end of
      // its reply, and come back without it if the person restores it.
      await runtime.stopAndSettle(id);
      threads.delete(id);
    },
    agentRestoreThread: (_event, input) => threads.restore(decodeAgentThreadIdInput(input, codecContext('agentRestoreThread')).id),
    agentRenameThread: (_event, input) => {
      const { id, title } = decodeAgentRenameThreadInput(input, codecContext('agentRenameThread'));
      return threads.rename(id, title);
    },
    agentSetThreadModel: (_event, input) => {
      const { id, provider, model } = decodeAgentSetThreadModelInput(input, codecContext('agentSetThreadModel'));
      return threads.setThreadModel(id, provider, model);
    },
    agentSendMessage: (_event, input) => runtime.sendMessage(decodeAgentSendMessageInput(input, codecContext('agentSendMessage'))),
    agentRetryMessage: (_event, input) => runtime.retryMessage(decodeAgentThreadIdInput(input, codecContext('agentRetryMessage'))),
    agentAttachFiles: async (event, input) => {
      const { paths, items } = decodeAgentAttachFilesInput(input, codecContext('agentAttachFiles'));
      if (items) return attachments.attachItems(items);
      if (paths) {
        for (const filePath of paths) options.assertAttachable(filePath);
        return attachments.attach(paths);
      }
      const documents = Object.keys(EXTRACTABLE_DOCUMENT_EXTENSIONS).map((extension) => extension.slice(1));
      const result = await showOpenDialog(event, {
        title: 'Attach Files',
        properties: ['openFile', 'multiSelections'],
        filters: pictures
          ? [{ name: 'Pictures and documents', extensions: [...pictures.extensions, ...documents] }]
          : [{ name: 'Documents', extensions: documents }],
      });
      return attachments.attach(result.canceled ? [] : result.filePaths);
    },
    agentGetPicture: (_event, input) => {
      const { threadId, pictureId } = decodeAgentPictureInput(input, codecContext('agentGetPicture'));
      const picture = threads.findPicture(threadId, pictureId);
      return picture && pictureUrl(picture);
    },
    agentStopGeneration: (_event, input) => runtime.stopGeneration(decodeAgentThreadIdInput(input, codecContext('agentStopGeneration')).id),

    // --- Settings and keys ---------------------------------------------------
    agentGetConfig: () => configStore.load(),
    agentUpdateConfig: (_event, update) => configStore.update(decodeAgentConfigUpdate(update, codecContext('agentUpdateConfig'))),
    // Runs read their rules for every action, so a change reaches the next
    // step of a run that is already going.
    agentSetPermissions: (_event, input) => {
      const { ruleSet, rules } = decodeAgentSetPermissionsInput(input, codecContext('agentSetPermissions'), tools.rules.decodeRules);
      return configStore.setPermissions(ruleSet, rules);
    },
    // Asked for by Settings and the chat as they open, which is when a person
    // may just have installed or signed in to a provider's app.
    agentGetCredentialStatus: () => connections.statuses(true),
    agentSetCredential: (_event, input) => {
      const { provider, apiKey } = decodeAgentSetCredentialInput(input, codecContext('agentSetCredential'));
      return connections.setKey(provider, apiKey);
    },
    agentDeleteCredential: (_event, input) => connections.deleteKey(decodeAgentProviderInput(input, codecContext('agentDeleteCredential')).provider),
    agentUseProviderApp: (_event, input) => {
      const { provider, use } = decodeAgentUseProviderAppInput(input, codecContext('agentUseProviderApp'));
      return connections.useApp(provider, use);
    },
    agentSignInProviderApp: (_event, input) => connections.signInApp(decodeAgentProviderInput(input, codecContext('agentSignInProviderApp')).provider),
    agentListModels: (_event, input) => connections.listModels(decodeAgentListModelsInput(input, codecContext('agentListModels'))),
    agentValidateModel: async (_event, raw) => {
      const input = decodeAgentValidateModelInput(raw, codecContext('agentValidateModel'));
      const found = await connections.validateModel(input);
      return found === 'not-found' || (await runtime.takesPictures(input)) ? found : 'no-pictures';
    },

    // --- Folders -------------------------------------------------------------
    // An allowed folder is the standing equivalent of a file picker: it is what
    // lets an agent read a path nobody just chose by hand. The app's own tools
    // enforce it on every read.
    agentGrantFilesystemRoot: async (event) => {
      const result = await showOpenDialog(event, { title: options.folderTitle ?? 'Allow the assistant to read a folder', properties: ['openDirectory'] });
      if (result.canceled || result.filePaths.length === 0) return null;
      const { allowedRoots } = configStore.load().filesystem;
      return configStore.update({ filesystem: { allowedRoots: [...new Set([...allowedRoots, ...result.filePaths])] } });
    },
    agentRevokeFilesystemRoot: (_event, input) => {
      const { path: root } = decodeAgentFilesystemRootInput(input, codecContext('agentRevokeFilesystemRoot'));
      const { allowedRoots } = configStore.load().filesystem;
      return configStore.update({ filesystem: { allowedRoots: allowedRoots.filter((candidate) => candidate !== root) } });
    },

    // --- Outside apps --------------------------------------------------------
    agentGetMcpStatus: () => mcp.status(),
    agentSetMcpEnabled: (_event, input) => mcp.setEnabled(decodeAgentMcpEnabledInput(input, codecContext('agentSetMcpEnabled')).enabled),
    // Main writes the clipboard itself: the instruction carries the key, and
    // the renderer never needs to hold it.
    agentCopyMcpInstruction: async (_event, input) => {
      await clipboard.writeText(mcp.connectInstruction(decodeAgentCopyMcpInstructionInput(input, codecContext('agentCopyMcpInstruction')).format));
    },
  };

  return {
    handlers,
    runtime,
    /** Stops in-flight runs and provider apps, so nothing issues new writes during shutdown. */
    dispose(): void {
      try {
        runtime.stopAll();
      } catch (error) {
        console.error('[AgentHost] stopping agent runs failed', error);
      }
      try {
        connections.dispose();
      } catch (error) {
        console.error('[AgentHost] stopping provider apps failed', error);
      }
    },
  };
}
