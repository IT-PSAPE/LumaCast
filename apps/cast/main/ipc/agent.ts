/** Agent runtime, credentials, filesystem grants and the MCP host. */
import { validateMediaSourceKind } from '../media-validation';
import { AgentActionBroker } from '../agent/action-broker';
import { AgentConfigStore } from '../agent/agent-config-store';
import { AgentRuntime } from '../agent/agent-runtime';
import { AgentCredentialStore } from '../agent/credential-store';
import { extractDocumentText } from '../agent/document-extraction';
import { ModelCatalogCache } from '../agent/model-catalog-cache';
import { PathAuthorizer } from '../agent/path-authorization';
import { SessionGrants, hashMcpToken } from '../agent/permission-policy';
import { createProviderAdapter } from '../agent/providers';
import { AgentThreadStore } from '../agent/thread-store';
import { McpService } from '../mcp/mcp-service-proxy';
import { getAgentActionBroker, getAgentMcpService, getAgentRuntime, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from './agent-state';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { createId, nowIso } from '@lumacast/kernel';
import { AGENT_EVENTS, type AgentActionResponse, type AgentConfig, type AgentSettingsUpdate, type AgentExtractDocumentInput, type AgentFilesystemRootInput, type AgentImportMediaInput, type AgentListModelsInput, type AgentMcpClient, type AgentMcpClientCreateInput, type AgentMcpClientCreated, type AgentMcpClientIdInput, type AgentMcpClientPermissionsInput, type AgentMcpEnabledInput, type AgentMcpStatus, type AgentProviderInput, type AgentRenameThreadInput, type AgentReplaceMediaSourceInput, type AgentSendMessageInput, type AgentSetCredentialInput, type AgentSetThreadModelInput, type AgentThreadCreateInput, type AgentThreadIdInput, type AgentValidateModelInput, agentProviderBaseUrl, decodeAgentActionResponse, decodeAgentConfigUpdate, decodeAgentExtractDocumentInput, decodeAgentFilesystemRootInput, decodeAgentImportMediaInput, decodeAgentListModelsInput, decodeAgentMcpClientCreateInput, decodeAgentMcpClientIdInput, decodeAgentMcpClientPermissionsInput, decodeAgentMcpEnabledInput, decodeAgentProviderInput, decodeAgentRenameThreadInput, decodeAgentReplaceMediaSourceInput, decodeAgentSendMessageInput, decodeAgentSetCredentialInput, decodeAgentSetThreadModelInput, decodeAgentThreadCreateInput, decodeAgentThreadIdInput, decodeAgentValidateModelInput, matrixForTier } from '@lumacast/protocol';
import { app, safeStorage } from 'electron';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';

export function createAgentHandlers(ctx: IpcContext) {
  const { getMainWindow, mediaLibrary, mediaDerivatives, repo, showOpenDialogForEvent } = ctx;
  const userData = app.getPath('userData');
  const broker = new AgentActionBroker(getMainWindow);
  setAgentActionBroker(broker);
  // Provider credentials, the model loop, and every agent-originated
  // filesystem read live here in main. The renderer drives them over the
  // `agent:*` RPCs below and renders the event stream; it never sees a key.
  const agentConfigStore = new AgentConfigStore(userData);
  const agentModelCatalogs = new ModelCatalogCache(userData);
  const agentCredentialStore = new AgentCredentialStore(userData, safeStorage);
  const agentThreadStore = new AgentThreadStore(userData);
  const agentGrants = new SessionGrants();
  // Stored keys are deliberately NOT decrypted here: on macOS that blocks the
  // main process on a Keychain prompt before the window can appear. Each key is
  // decrypted (and registered with the log redactor) on first use via
  // `AgentCredentialStore.getKey`, which is the only way a key enters memory.
  const agentPathAuthorizer = new PathAuthorizer(() => agentConfigStore.load().filesystem.allowedRoots);
  const runtime = new AgentRuntime({
    configStore: agentConfigStore,
    credentialStore: agentCredentialStore,
    threadStore: agentThreadStore,
    broker,
    grants: agentGrants,
    emit: (event) => {
      const window = getMainWindow();
      if (!window || window.isDestroyed()) return;
      window.webContents.send(AGENT_EVENTS.threadEvent, event);
    },
  });
  const mcp = new McpService({
    configStore: agentConfigStore,
    broker,
    grants: agentGrants,
    getWindow: getMainWindow,
    hostModulePath: join(__dirname, 'mcp-host.js'),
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

  function mcpStatus(): AgentMcpStatus {
    const service = getAgentMcpService();
    if (!service) throw new Error('The MCP server is not available.');
    return service.status();
  }

  /** The one place a provider adapter is built for a non-run call (model listing/validation). */
  function agentAdapterFor(provider: AgentConfig['provider'], baseUrl: string | null | undefined) {
    if (!provider) throw new Error('No provider selected.');
    const apiKey = agentCredentialStore.getKey(provider);
    if (!apiKey) throw new Error(`No API key is stored for ${provider}.`);
    return createProviderAdapter(provider, { apiKey, baseUrl: baseUrl === undefined ? agentProviderBaseUrl(agentConfigStore.load(), provider) : baseUrl });
  }

  /**
   * A ready-to-paste Claude Desktop entry. The token appears exactly once, in
   * `env`, so the command line a user might paste into a terminal or a support
   * thread does not carry it.
   */
  function mcpConfigSnippet(token: string, port: number | null): string {
    const endpoint = `http://127.0.0.1:${port ?? 'PORT'}/mcp`;
    return JSON.stringify(
      {
        mcpServers: {
          lumacast: {
            command: 'npx',
            args: ['-y', 'mcp-remote', endpoint, '--header', 'Authorization:${AUTH_HEADER}'],
            env: { AUTH_HEADER: `Bearer ${token}` },
          },
        },
      },
      null,
      2,
    );
  }

  /** Stops in-flight agent runs and the MCP host so nothing issues new writes during shutdown. */
  async function dispose(): Promise<void> {
    try {
      runtime.stopAll();
    } catch (error) {
      console.error('[IPC dispose] stopping agent runs failed', error);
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
    agentDeleteThread: (_event, input: AgentThreadIdInput) => {
      const { id } = decodeAgentThreadIdInput(input, rpcContext('agentDeleteThread'));
      // A thread whose run is still streaming would otherwise keep writing to
      // a file that no longer exists.
      getAgentRuntime()?.stopGeneration(id);
      agentThreadStore.delete(id);
    },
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
    agentStopGeneration: (_event, input: AgentThreadIdInput) => {
      requireAgentRuntime().stopGeneration(decodeAgentThreadIdInput(input, rpcContext('agentStopGeneration')).id);
    },

    // --- Agent configuration and credentials -------------------------------
    agentGetConfig: () => agentConfigStore.load(),
    agentUpdateConfig: (_event, update: AgentSettingsUpdate) => {
      const patch = decodeAgentConfigUpdate(update, rpcContext('agentUpdateConfig'));
      const config = agentConfigStore.update(patch);
      if (patch.inApp) {
        // Runs and pending prompts belong to the previous policy. A new
        // explicit Ask must also override any earlier “Always allow”.
        runtime.stopAll();
        agentGrants.clear('in-app');
      }
      return config;
    },
    agentGetCredentialStatus: () => agentCredentialStore.status(),
    agentSetCredential: (_event, input: AgentSetCredentialInput) => {
      const { provider, apiKey } = decodeAgentSetCredentialInput(input, rpcContext('agentSetCredential'));
      agentCredentialStore.setKey(provider, apiKey);
      agentModelCatalogs.invalidate(provider);
      return agentCredentialStore.status();
    },
    agentDeleteCredential: (_event, input: AgentProviderInput) => {
      const { provider } = decodeAgentProviderInput(input, rpcContext('agentDeleteCredential'));
      agentCredentialStore.deleteKey(provider);
      agentModelCatalogs.invalidate(provider);
      return agentCredentialStore.status();
    },
    agentListModels: (_event, input: AgentListModelsInput) => {
      const { provider, baseUrl, refresh } = decodeAgentListModelsInput(input, rpcContext('agentListModels'));
      const effectiveBaseUrl = baseUrl === undefined ? agentProviderBaseUrl(agentConfigStore.load(), provider) : baseUrl;
      const adapter = agentAdapterFor(provider, effectiveBaseUrl);
      return agentModelCatalogs.list(provider, effectiveBaseUrl, () => adapter.listModels(), refresh);
    },
    agentValidateModel: (_event, input: AgentValidateModelInput) => {
      const { provider, model, baseUrl } = decodeAgentValidateModelInput(input, rpcContext('agentValidateModel'));
      if (provider === 'openrouter') {
        const effectiveBaseUrl = baseUrl === undefined ? agentProviderBaseUrl(agentConfigStore.load(), provider) : baseUrl;
        return agentModelCatalogs.validate(provider, effectiveBaseUrl, model, () => agentAdapterFor(provider, effectiveBaseUrl).listModels());
      }
      return agentAdapterFor(provider, baseUrl).validateModel(model);
    },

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
    // Client records are config, not transport, so they are maintained here
    // rather than inside `AgentMcpServiceLike`: a user can add and revoke
    // clients with the server switched off, and switching it on never has to
    // reconcile two sources of truth.
    agentGetMcpStatus: () => mcpStatus(),
    agentSetMcpEnabled: async (_event, input: AgentMcpEnabledInput) => {
      const { enabled } = decodeAgentMcpEnabledInput(input, rpcContext('agentSetMcpEnabled'));
      agentConfigStore.update({ mcp: { enabled } });
      if (enabled) await getAgentMcpService()?.start();
      else await getAgentMcpService()?.stop();
      return mcpStatus();
    },
    agentCreateMcpClient: (_event, input: AgentMcpClientCreateInput): AgentMcpClientCreated => {
      const { name, tier } = decodeAgentMcpClientCreateInput(input, rpcContext('agentCreateMcpClient'));
      // 32 bytes of CSPRNG output. Only its SHA-256 is stored; the token
      // itself is returned once here and never again.
      const token = randomBytes(32).toString('base64url');
      const client: AgentMcpClient = {
        id: createId(),
        name,
        createdAt: nowIso(),
        lastSeenAt: null,
        // Unrestricted unless the caller chose a tier; see createDefaultAgentConfig.
        permissions: { matrix: matrixForTier(tier ?? 'unrestricted'), showSafetyInterlock: true },
        tokenHash: hashMcpToken(token),
      };
      const current = agentConfigStore.load();
      agentConfigStore.update({ mcp: { clients: [...current.mcp.clients, client] } });
      getAgentMcpService()?.refreshClients?.();
      return { client, token, configSnippet: mcpConfigSnippet(token, current.mcp.port) };
    },
    agentRevokeMcpClient: (_event, input: AgentMcpClientIdInput) => {
      const { clientId } = decodeAgentMcpClientIdInput(input, rpcContext('agentRevokeMcpClient'));
      const current = agentConfigStore.load();
      agentConfigStore.update({ mcp: { clients: current.mcp.clients.filter((client) => client.id !== clientId) } });
      // A revoked client's standing "always allow" answers die with it.
      mcp.cancelClientCalls(clientId);
      agentGrants.clear(`mcp:${clientId}`);
      getAgentMcpService()?.refreshClients?.();
      return mcpStatus();
    },
    agentUpdateMcpClientPermissions: (_event, input: AgentMcpClientPermissionsInput) => {
      const { clientId, permissions } = decodeAgentMcpClientPermissionsInput(
        input,
        rpcContext('agentUpdateMcpClientPermissions'),
      );
      const current = agentConfigStore.load();
      if (!current.mcp.clients.some((client) => client.id === clientId)) throw new Error('Unknown MCP client');
      agentConfigStore.update({
        mcp: {
          clients: current.mcp.clients.map((client) => (client.id === clientId ? { ...client, permissions } : client)),
        },
      });
      // Narrowing the matrix must not leave a wider session grant standing.
      mcp.cancelClientCalls(clientId);
      agentGrants.clear(`mcp:${clientId}`);
      getAgentMcpService()?.refreshClients?.();
      return mcpStatus();
    },
  });
  return { handlers, dispose };
}
