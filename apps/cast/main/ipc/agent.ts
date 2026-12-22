/** Agent runtime, credentials, filesystem grants and the MCP host. */
import { validateMediaSourceKind } from '../media-validation';
import { AgentActionBroker } from '../agent/action-broker';
import { AgentConfigStore } from '../agent/agent-config-store';
import { AgentRuntime } from '../agent/agent-runtime';
import { AgentAttachmentStore } from '../agent/attachment-store';
import { AgentCredentialStore } from '../agent/credential-store';
import { EXTRACTABLE_DOCUMENT_EXTENSIONS, extractDocumentText } from '../agent/document-extraction';
import { ModelCatalogCache } from '../agent/model-catalog-cache';
import { PathAuthorizer } from '../agent/path-authorization';
import { createProviderApps } from '../agent/provider-apps';
import { ProviderConnections } from '../agent/provider-connections';
import { AgentThreadStore } from '../agent/thread-store';
import { McpKeyStore } from '../mcp/mcp-key-store';
import { McpService } from '../mcp/mcp-service-proxy';
import { getAgentActionBroker, getAgentRuntime, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from './agent-state';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { AGENT_EVENTS, type AgentActionResponse, type AgentAttachFilesInput, type AgentCopyMcpInstructionInput, type AgentSetPermissionsInput, type AgentSettingsUpdate, type AgentExtractDocumentInput, type AgentFilesystemRootInput, type AgentImportMediaInput, type AgentListModelsInput, type AgentMcpEnabledInput, type AgentProviderInput, type AgentRenameThreadInput, type AgentReplaceMediaSourceInput, type AgentSendMessageInput, type AgentSetCredentialInput, type AgentSetThreadModelInput, type AgentThreadCreateInput, type AgentThreadIdInput, type AgentUseProviderAppInput, type AgentValidateModelInput, decodeAgentActionResponse, decodeAgentAttachFilesInput, decodeAgentConfigUpdate, decodeAgentCopyMcpInstructionInput, decodeAgentSetPermissionsInput, decodeAgentExtractDocumentInput, decodeAgentFilesystemRootInput, decodeAgentImportMediaInput, decodeAgentListModelsInput, decodeAgentMcpEnabledInput, decodeAgentProviderInput, decodeAgentRenameThreadInput, decodeAgentReplaceMediaSourceInput, decodeAgentSendMessageInput, decodeAgentSetCredentialInput, decodeAgentSetThreadModelInput, decodeAgentThreadCreateInput, decodeAgentThreadIdInput, decodeAgentUseProviderAppInput, decodeAgentValidateModelInput } from '@lumacast/protocol';
import { app, clipboard, safeStorage } from 'electron';
import { basename, join } from 'node:path';

export function createAgentHandlers(ctx: IpcContext) {
  const { getMainWindow, mediaLibrary, mediaDerivatives, pathGrants, repo, showOpenDialogForEvent } = ctx;
  const userData = app.getPath('userData');
  const broker = new AgentActionBroker(getMainWindow);
  setAgentActionBroker(broker);
  // Provider credentials, the model loop, and every agent-originated
  // filesystem read live here in main. The renderer drives them over the
  // `agent:*` RPCs below and renders the event stream; it never sees a key.
  const agentConfigStore = new AgentConfigStore(userData);
  const agentThreadStore = new AgentThreadStore(userData);
  const agentAttachments = new AgentAttachmentStore();
  // Stored keys are deliberately NOT decrypted here: on macOS that blocks the
  // main process on a Keychain prompt before the window can appear. Each key is
  // decrypted (and registered with the log redactor) on first use via
  // `AgentCredentialStore.getKey`, which is the only way a key enters memory.
  const connections = new ProviderConnections({
    configStore: agentConfigStore,
    credentialStore: new AgentCredentialStore(userData, safeStorage),
    catalogs: new ModelCatalogCache(userData),
    apps: createProviderApps(),
  });
  const agentPathAuthorizer = new PathAuthorizer(() => agentConfigStore.load().filesystem.allowedRoots);
  const mcp = new McpService({
    configStore: agentConfigStore,
    keyStore: new McpKeyStore(userData, safeStorage),
    broker,
    getWindow: getMainWindow,
    getSnapshot: () => repo.getSnapshot(),
    hostModulePath: join(__dirname, 'mcp-host.js'),
  });
  const runtime = new AgentRuntime({
    configStore: agentConfigStore,
    connections,
    threadStore: agentThreadStore,
    attachments: agentAttachments,
    broker,
    openChatSession: (handler) => mcp.openChatSession(handler),
    emit: (event) => {
      const window = getMainWindow();
      if (!window || window.isDestroyed()) return;
      window.webContents.send(AGENT_EVENTS.threadEvent, event);
    },
  });
  mcp.onStatus((status) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(AGENT_EVENTS.mcpStatus, status);
  });
  // Fire-and-forget: the same reasoning as forking the persistence/NDI hosts
  // eagerly in apps/cast/main/index.ts — window creation does not wait
  // on this, and a fork failure is reported through status() rather than
  // thrown here.
  if (agentConfigStore.load().mcp.enabled) void mcp.start();
  setAgentRuntime(runtime);
  setAgentMcpService(mcp);
  function requireAgentRuntime(): AgentRuntime {
    const runtime = getAgentRuntime();
    if (!runtime) throw new Error('The assistant is not available.');
    return runtime;
  }

  /** Stops in-flight agent runs, provider apps and the MCP host so nothing issues new writes during shutdown. */
  async function dispose(): Promise<void> {
    try {
      runtime.stopAll();
    } catch (error) {
      console.error('[IPC dispose] stopping agent runs failed', error);
    }
    try {
      connections.dispose();
    } catch (error) {
      console.error('[IPC dispose] stopping provider apps failed', error);
    }
    try {
      await mcp.stop();
    } catch (error) {
      console.error('[IPC dispose] stopping MCP host failed', error);
    }
  }

  const handlers = defineHandlers({
    // The renderer answering one dispatched agent action. Decoded before the
    // broker sees it: this is the untrusted leg of the action protocol, and a
    // malformed response would otherwise settle a pending request with
    // whatever the renderer sent.
    agentRespondAction: (_event, response: AgentActionResponse) => {
      getAgentActionBroker()?.handleResponse(decodeAgentActionResponse(response, rpcContext('agentRespondAction')));
    },

    // --- Agent threads -----------------------------------------------------
    agentListThreads: () => agentThreadStore.list(),
    agentGetThread: (_event, input: AgentThreadIdInput) =>
      agentThreadStore.get(decodeAgentThreadIdInput(input, rpcContext('agentGetThread')).id),
    agentCreateThread: (_event, input: AgentThreadCreateInput) =>
      agentThreadStore.create(decodeAgentThreadCreateInput(input, rpcContext('agentCreateThread'))),
    agentDeleteThread: async (_event, input: AgentThreadIdInput) => {
      const { id } = decodeAgentThreadIdInput(input, rpcContext('agentDeleteThread'));
      // A thread whose run is still streaming would otherwise lose the end of
      // its reply, and come back without it if the person restores it.
      await getAgentRuntime()?.stopAndSettle(id);
      agentThreadStore.delete(id);
    },
    agentRestoreThread: (_event, input: AgentThreadIdInput) =>
      agentThreadStore.restore(decodeAgentThreadIdInput(input, rpcContext('agentRestoreThread')).id),
    agentRenameThread: (_event, input: AgentRenameThreadInput) => {
      const { id, title } = decodeAgentRenameThreadInput(input, rpcContext('agentRenameThread'));
      return agentThreadStore.rename(id, title);
    },
    agentSetThreadModel: (_event, input: AgentSetThreadModelInput) => {
      const { id, provider, model } = decodeAgentSetThreadModelInput(input, rpcContext('agentSetThreadModel'));
      return agentThreadStore.setThreadModel(id, provider, model);
    },
    agentSendMessage: (_event, input: AgentSendMessageInput) =>
      requireAgentRuntime().sendMessage(decodeAgentSendMessageInput(input, rpcContext('agentSendMessage'))),
    agentRetryMessage: (_event, input: AgentThreadIdInput) =>
      requireAgentRuntime().retryMessage(decodeAgentThreadIdInput(input, rpcContext('agentRetryMessage'))),
    agentAttachFiles: async (event, input: AgentAttachFilesInput) => {
      const { paths } = decodeAgentAttachFilesInput(input, rpcContext('agentAttachFiles'));
      if (paths) {
        for (const filePath of paths) pathGrants.assertGranted('agent-attachment', filePath);
        return agentAttachments.attach(paths);
      }
      const result = await showOpenDialogForEvent(event, {
        title: 'Attach Files',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Documents', extensions: Object.keys(EXTRACTABLE_DOCUMENT_EXTENSIONS).map((extension) => extension.slice(1)) }],
      });
      return agentAttachments.attach(result.canceled ? [] : result.filePaths);
    },
    agentStopGeneration: (_event, input: AgentThreadIdInput) => {
      requireAgentRuntime().stopGeneration(decodeAgentThreadIdInput(input, rpcContext('agentStopGeneration')).id);
    },

    // --- Agent configuration and credentials -------------------------------
    agentGetConfig: () => agentConfigStore.load(),
    agentUpdateConfig: (_event, update: AgentSettingsUpdate) => {
      const patch = decodeAgentConfigUpdate(update, rpcContext('agentUpdateConfig'));
      return agentConfigStore.update(patch);
    },
    // Runs read their rules for every action, so a change reaches the next
    // step of a run that is already going.
    agentSetPermissions: (_event, input: AgentSetPermissionsInput) => {
      const { ruleSet, rules } = decodeAgentSetPermissionsInput(input, rpcContext('agentSetPermissions'));
      return agentConfigStore.setPermissions(ruleSet, rules);
    },
    // Asked for by Settings and the chat as they open, which is when a person
    // may just have installed or signed in to a provider's app.
    agentGetCredentialStatus: () => connections.statuses(true),
    agentSetCredential: (_event, input: AgentSetCredentialInput) => {
      const { provider, apiKey } = decodeAgentSetCredentialInput(input, rpcContext('agentSetCredential'));
      return connections.setKey(provider, apiKey);
    },
    agentDeleteCredential: (_event, input: AgentProviderInput) =>
      connections.deleteKey(decodeAgentProviderInput(input, rpcContext('agentDeleteCredential')).provider),
    agentUseProviderApp: (_event, input: AgentUseProviderAppInput) => {
      const { provider, use } = decodeAgentUseProviderAppInput(input, rpcContext('agentUseProviderApp'));
      return connections.useApp(provider, use);
    },
    agentSignInProviderApp: (_event, input: AgentProviderInput) =>
      connections.signInApp(decodeAgentProviderInput(input, rpcContext('agentSignInProviderApp')).provider),
    agentListModels: (_event, input: AgentListModelsInput) =>
      connections.listModels(decodeAgentListModelsInput(input, rpcContext('agentListModels'))),
    agentValidateModel: (_event, input: AgentValidateModelInput) =>
      connections.validateModel(decodeAgentValidateModelInput(input, rpcContext('agentValidateModel'))),

    // --- Agent filesystem grants -------------------------------------------
    // A granted root is the standing equivalent of a file picker: it is what
    // lets an agent read a path nobody just chose by hand. `PathAuthorizer`
    // enforces it on every read below.
    agentGrantFilesystemRoot: async (event) => {
      const result = await showOpenDialogForEvent(event, {
        title: 'Allow the assistant to read a folder',
        properties: ['openDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      const current = agentConfigStore.load();
      const allowedRoots = [...new Set([...current.filesystem.allowedRoots, ...result.filePaths])];
      return agentConfigStore.update({ filesystem: { allowedRoots } });
    },
    agentRevokeFilesystemRoot: (_event, input: AgentFilesystemRootInput) => {
      const { path: root } = decodeAgentFilesystemRootInput(input, rpcContext('agentRevokeFilesystemRoot'));
      const current = agentConfigStore.load();
      return agentConfigStore.update({
        filesystem: { allowedRoots: current.filesystem.allowedRoots.filter((candidate) => candidate !== root) },
      });
    },

    // --- Agent filesystem reads --------------------------------------------
    // These three are the only paths by which an agent touches the disk. Each
    // authorizes first and then uses `authorized.path` — the realpath — never
    // the string the caller sent.
    agentImportMedia: async (_event, input: AgentImportMediaInput) => {
      const decoded = decodeAgentImportMediaInput(input, rpcContext('agentImportMedia'));
      const authorized = await agentPathAuthorizer.authorizeRead(decoded.path, {
        purpose: 'media',
        declaredType: decoded.type,
      });
      const type = decoded.type ?? authorized.detectedType;
      if (!type) throw new Error(`Could not determine a media type for ${basename(authorized.path)}`);
      const patch = await mediaLibrary.withRepository(repo, async (original) => {
        await validateMediaSourceKind(authorized.path, type);
        const src = await mediaLibrary.adopt(authorized.path);
        return original.createMediaAsset({ name: decoded.name ?? basename(authorized.path), type, src });
      });
      const assetId = patch.upserts.mediaAssets?.[0]?.id;
      if (assetId) mediaDerivatives.schedule(assetId);
      return patch;
    },
    agentReplaceMediaSource: async (_event, input: AgentReplaceMediaSourceInput) => {
      const decoded = decodeAgentReplaceMediaSourceInput(input, rpcContext('agentReplaceMediaSource'));
      const authorized = await agentPathAuthorizer.authorizeRead(decoded.path, { purpose: 'media' });
      const patch = await mediaLibrary.withRepository(repo, async (original) => {
        const asset = await original.getMediaAsset(decoded.id);
        if (!asset) throw new Error('Media asset not found.');
        await validateMediaSourceKind(authorized.path, asset.type);
        return original.updateMediaAssetSrc(decoded.id, await mediaLibrary.adopt(authorized.path));
      });
      mediaDerivatives.invalidate(decoded.id);
      mediaDerivatives.schedule(decoded.id);
      return patch;
    },
    agentExtractDocumentText: async (_event, input: AgentExtractDocumentInput) => {
      const decoded = decodeAgentExtractDocumentInput(input, rpcContext('agentExtractDocumentText'));
      const authorized = await agentPathAuthorizer.authorizeRead(decoded.path, { purpose: 'document' });
      const extracted = await extractDocumentText(authorized.path, { maxChars: decoded.maxChars });
      return {
        fileName: extracted.fileName,
        kind: extracted.kind,
        text: extracted.text,
        charCount: extracted.charCount,
        truncated: extracted.truncated,
        pageCount: extracted.pageCount,
        title: extracted.title,
      };
    },

    // --- MCP host ----------------------------------------------------------
    agentGetMcpStatus: () => mcp.status(),
    agentSetMcpEnabled: (_event, input: AgentMcpEnabledInput) =>
      mcp.setEnabled(decodeAgentMcpEnabledInput(input, rpcContext('agentSetMcpEnabled')).enabled),
    // Main writes the clipboard itself: the instruction carries the key, and
    // the renderer never needs to hold it.
    agentCopyMcpInstruction: async (_event, input: AgentCopyMcpInstructionInput) => {
      await clipboard.writeText(mcp.connectInstruction(decodeAgentCopyMcpInstructionInput(input, rpcContext('agentCopyMcpInstruction')).format));
    },
    agentResetMcpKey: () => mcp.resetKey(),
  });
  function cancelProjectWork(): void {
    runtime.stopAll();
    mcp.cancelProjectCalls();
  }

  return { handlers, dispose, cancelProjectWork };
}
