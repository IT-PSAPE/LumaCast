/** Agent runtime, credentials, filesystem grants and the MCP host. */
import { AgentConfigStore, createAgentHost, extractDocumentText } from '@lumacast/agent-host';
import { validateMediaSourceKind } from '../media-validation';
import { AgentActionBroker } from '../agent/action-broker';
import { CAST_ASSISTANT, createCastTools } from '../agent/cast-tools';
import { PathAuthorizer } from '../agent/path-authorization';
import { McpKeyStore } from '../mcp/mcp-key-store';
import { McpService } from '../mcp/mcp-service-proxy';
import { getAgentActionBroker, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from './agent-state';
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { agentRules, type AgentActionResponse, type AgentExtractDocumentInput, type AgentImportMediaInput, type AgentReplaceMediaSourceInput, decodeAgentActionResponse, decodeAgentExtractDocumentInput, decodeAgentImportMediaInput, decodeAgentReplaceMediaSourceInput } from '@lumacast/protocol';
import { app, safeStorage } from 'electron';
import { basename, join } from 'node:path';

export function createAgentHandlers(ctx: IpcContext) {
  const { getMainWindow, mediaLibrary, mediaDerivatives, pathGrants, repo, showOpenDialogForEvent } = ctx;
  const userData = app.getPath('userData');
  const broker = new AgentActionBroker(getMainWindow);
  setAgentActionBroker(broker);
  // Provider credentials, the model loop, and every agent-originated
  // filesystem read live here in main. The renderer drives them over the
  // `agent:*` RPCs below and renders the event stream; it never sees a key.
  const configStore = new AgentConfigStore(userData, agentRules);
  const agentPathAuthorizer = new PathAuthorizer(() => configStore.load().filesystem.allowedRoots);
  const mcp = new McpService({
    configStore,
    keyStore: new McpKeyStore(userData, safeStorage),
    broker,
    getWindow: getMainWindow,
    getSnapshot: () => repo.getSnapshot(),
    hostModulePath: join(__dirname, 'mcp-host.js'),
  });
  const host = createAgentHost({
    app: CAST_ASSISTANT,
    userData,
    safeStorage,
    configStore,
    tools: createCastTools(broker, configStore),
    mcp,
    send: (channel, payload) => {
      const window = getMainWindow();
      if (!window || window.isDestroyed()) return;
      window.webContents.send(channel, payload);
    },
    showOpenDialog: showOpenDialogForEvent,
    assertAttachable: (path) => pathGrants.assertGranted('agent-attachment', path),
    codecContext: rpcContext,
  });
  // Fire-and-forget: the same reasoning as forking the persistence/NDI hosts
  // eagerly in apps/cast/main/index.ts — window creation does not wait
  // on this, and a fork failure is reported through status() rather than
  // thrown here.
  if (configStore.load().mcp.enabled) void mcp.start();
  setAgentRuntime(host.runtime);
  setAgentMcpService(mcp);

  /** Stops in-flight agent runs, provider apps and the MCP host so nothing issues new writes during shutdown. */
  async function dispose(): Promise<void> {
    host.dispose();
    try {
      await mcp.stop();
    } catch (error) {
      console.error('[IPC dispose] stopping MCP host failed', error);
    }
  }

  const handlers = defineHandlers({
    ...host.handlers,

    // The renderer answering one dispatched agent action. Decoded before the
    // broker sees it: this is the untrusted leg of the action protocol, and a
    // malformed response would otherwise settle a pending request with
    // whatever the renderer sent.
    agentRespondAction: (_event, response: AgentActionResponse) => {
      getAgentActionBroker()?.handleResponse(decodeAgentActionResponse(response, rpcContext('agentRespondAction')));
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

    agentResetMcpKey: () => mcp.resetKey(),
  });
  function cancelProjectWork(): void {
    host.runtime.stopAll();
    mcp.cancelProjectCalls();
  }

  return { handlers, dispose, cancelProjectWork };
}
