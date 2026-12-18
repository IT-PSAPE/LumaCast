import { createIpcWindow, electronHarness } from './fixtures/ipc-harness';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_EVENTS, createDefaultAgentConfig, matrixForTier } from '@lumacast/protocol';
import type { AgentRuntimeDeps } from '../../../apps/cast/main/agent/agent-runtime';
import { createAgentHandlers } from '../../../apps/cast/main/ipc/agent';
import { getAgentActionBroker, getAgentMcpService, getAgentRuntime, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from '../../../apps/cast/main/ipc/agent-state';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';

vi.mock('../../../apps/cast/main/agent/agent-runtime', () => ({
  AgentRuntime: class {
    stopAll = vi.fn();
    stopGeneration = vi.fn();
    sendMessage = vi.fn(async () => 'sent');
    constructor(public deps: AgentRuntimeDeps) {}
  },
}));
vi.mock('../../../apps/cast/main/mcp/mcp-service-proxy', () => ({
  McpService: class {
    start = vi.fn(async () => {});
    stop = vi.fn(async () => {});
    cancelClientCalls = vi.fn();
    refreshClients = vi.fn();
    status = vi.fn(() => ({ running: true }));
    onStatus = vi.fn((callback: (value: unknown) => void) => { this.emitStatus = callback; });
    emitStatus: (value: unknown) => void = () => {};
  },
}));
const provider = vi.hoisted(() => ({
  create: vi.fn(),
  listModels: vi.fn(async () => [{ id: 'model', label: 'Model', contextWindow: null, maxOutputTokens: null, supportsTools: true, isFree: true, vendor: null }]),
  validateModel: vi.fn(async () => 'valid'),
}));
vi.mock('../../../apps/cast/main/agent/providers', () => ({ createProviderAdapter: provider.create }));

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cast-ipc-agent-'));
  electronHarness.electron.app.getPath.mockReturnValue(directory);
  provider.create.mockReturnValue({ listModels: provider.listModels, validateModel: provider.validateModel });
});
afterEach(async () => {
  setAgentActionBroker(null);
  setAgentRuntime(null);
  setAgentMcpService(null as never);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await rm(directory, { recursive: true, force: true });
});

function setup() {
  const appWindow = createIpcWindow();
  const showOpenDialogForEvent = vi.fn();
  const repo = {
    createMediaAsset: vi.fn(async () => ({ upserts: { mediaAssets: [{ id: 'asset' }] } })),
    getMediaAsset: vi.fn(async (id: string) => id === 'asset' ? { id, type: 'image' } : null),
    updateMediaAssetSrc: vi.fn(async () => ({ upserts: { mediaAssets: [{ id: 'asset' }] } })),
  };
  const mediaLibrary = {
    withRepository: vi.fn(async (_repo: unknown, fn: (original: typeof repo) => unknown) => fn(repo)),
    adopt: vi.fn(async (src: string) => `managed:${src}`),
  };
  const mediaDerivatives = { schedule: vi.fn(), invalidate: vi.fn() };
  let window: typeof appWindow.window | null = appWindow.window;
  const ctx = { getMainWindow: () => window, showOpenDialogForEvent, repo, mediaLibrary, mediaDerivatives } as unknown as IpcContext;
  const agent = createAgentHandlers(ctx);
  const runtime = getAgentRuntime() as unknown as { deps: AgentRuntimeDeps; stopAll: ReturnType<typeof vi.fn>; stopGeneration: ReturnType<typeof vi.fn>; sendMessage: ReturnType<typeof vi.fn> };
  const mcp = getAgentMcpService() as unknown as {
    start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; cancelClientCalls: ReturnType<typeof vi.fn>;
    refreshClients: ReturnType<typeof vi.fn>; emitStatus: (value: unknown) => void;
  };
  return { ...agent, ...appWindow, runtime, mcp, repo, mediaLibrary, mediaDerivatives, showOpenDialogForEvent, setWindow: (value: typeof appWindow.window | null) => { window = value; } };
}

const event = {} as never;

describe('agent IPC', () => {
  it('stores threads and validates requests before starting or stopping a run', async () => {
    const { handlers, runtime, dispose } = setup();
    const thread = await handlers.agentCreateThread(event, { title: ' Sermon ', provider: null, model: null });
    expect(thread.title).toBe('Sermon');
    expect(await handlers.agentListThreads(event)).toHaveLength(1);
    expect(await handlers.agentGetThread(event, { id: thread.id })).toMatchObject({ id: thread.id, title: 'Sermon' });
    expect((await handlers.agentRenameThread(event, { id: thread.id, title: 'Sunday' })).title).toBe('Sunday');
    await handlers.agentSetThreadModel(event, { id: thread.id, provider: 'openai', model: 'test-model' });
    await expect(handlers.agentSendMessage(event, { threadId: thread.id, text: 'Draft an outline' })).resolves.toBe('sent');
    await handlers.agentStopGeneration(event, { id: thread.id });
    expect(runtime.sendMessage).toHaveBeenCalledWith({ threadId: thread.id, text: 'Draft an outline' });
    expect(runtime.stopGeneration).toHaveBeenCalledWith(thread.id);
    expect(() => handlers.agentDeleteThread(event, { id: '' })).toThrow();
    await handlers.agentDeleteThread(event, { id: thread.id });
    expect(runtime.stopGeneration).toHaveBeenCalledTimes(2);
    expect(await handlers.agentGetThread(event, { id: thread.id })).toBeNull();
    setAgentRuntime(null);
    expect(() => handlers.agentStopGeneration(event, { id: thread.id })).toThrow(/not available/);
    expect(() => handlers.agentSendMessage(event, { threadId: thread.id, text: 'Hi' })).toThrow(/not available/);
    await dispose();
    expect(runtime.stopAll).toHaveBeenCalledOnce();
  });

  it('publishes runtime and MCP events only to a live window and validates action answers', async () => {
    const { handlers, runtime, mcp, sender, window, setWindow } = setup();
    const broker = getAgentActionBroker();
    expect(broker).not.toBeNull();
    const respond = vi.spyOn(broker!, 'handleResponse');
    await handlers.agentRespondAction(event, { requestId: 'request', outcome: 'succeeded', result: { id: 'x' } });
    expect(respond).toHaveBeenCalledWith({ requestId: 'request', outcome: 'succeeded', result: { id: 'x' } });
    expect(() => handlers.agentRespondAction(event, { requestId: 'request', outcome: 'bad' } as never)).toThrow();
    runtime.deps.emit({ type: 'test' } as never);
    mcp.emitStatus({ running: true });
    expect(sender.send).toHaveBeenCalledWith(AGENT_EVENTS.threadEvent, { type: 'test' });
    expect(sender.send).toHaveBeenCalledWith(AGENT_EVENTS.mcpStatus, { running: true });
    window.isDestroyed.mockReturnValue(true);
    runtime.deps.emit({} as never);
    mcp.emitStatus({});
    setWindow(null);
    runtime.deps.emit({} as never);
    mcp.emitStatus({});
    expect(sender.send).toHaveBeenCalledTimes(2);
  });

  it('stores credentials securely, invalidates model catalogs and handles missing providers', async () => {
    const { handlers, runtime } = setup();
    expect((await handlers.agentGetCredentialStatus(event)).every((entry) => !entry.hasKey)).toBe(true);
    expect(() => handlers.agentListModels(event, { provider: 'openai' })).toThrow(/No API key/);
    const statuses = await handlers.agentSetCredential(event, { provider: 'openai', apiKey: 'fixture-key-1234' });
    expect(statuses).toContainEqual({ provider: 'openai', hasKey: true, keyHint: '1234' });
    const credentialFile = await readFile(path.join(directory, 'agent-credentials.json'), 'utf8');
    expect(credentialFile).not.toContain('fixture-key-1234');
    await expect(handlers.agentListModels(event, { provider: 'openai' })).resolves.toHaveLength(1);
    await expect(handlers.agentListModels(event, { provider: 'openai' })).resolves.toHaveLength(1);
    expect(provider.listModels).toHaveBeenCalledOnce();
    await handlers.agentListModels(event, { provider: 'openai', refresh: true });
    expect(provider.listModels).toHaveBeenCalledTimes(2);
    await expect(handlers.agentValidateModel(event, { provider: 'openai', model: 'model' })).resolves.toBe('valid');
    await handlers.agentSetCredential(event, { provider: 'openrouter', apiKey: 'fixture-router-5678' });
    await expect(handlers.agentValidateModel(event, { provider: 'openrouter', model: 'model' })).resolves.toBe('valid');
    await expect(handlers.agentValidateModel(event, { provider: 'openrouter', model: 'missing' })).resolves.toBe('not-found');
    await expect(handlers.agentValidateModel(event, { provider: 'openrouter', model: 'model', baseUrl: 'https://example.test/v1' })).resolves.toBe('valid');
    await handlers.agentDeleteCredential(event, { provider: 'openai' });
    expect(() => handlers.agentListModels(event, { provider: 'openai' })).toThrow(/No API key/);
    const grants = runtime.deps.grants!;
    grants.grant('in-app', 'write');
    const config = await handlers.agentUpdateConfig(event, { inApp: { matrix: matrixForTier('read-only'), showSafetyInterlock: true } });
    expect(config.inApp.matrix).toEqual(matrixForTier('read-only'));
    expect(runtime.stopAll).toHaveBeenCalledOnce();
    expect(grants.has('in-app', 'write')).toBe(false);
    expect((await handlers.agentGetConfig(event)).inApp.matrix).toEqual(matrixForTier('read-only'));
    expect(() => handlers.agentUpdateConfig(event, { inApp: {} } as never)).toThrow();
  });

  it('grants and revokes folders and authorizes actual media and document reads', async () => {
    const { handlers, showOpenDialogForEvent, repo, mediaLibrary, mediaDerivatives } = setup();
    const picture = path.join(directory, 'image.png');
    const document = path.join(directory, 'notes.txt');
    await writeFile(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
    await writeFile(document, 'Sunday service notes');
    await expect(handlers.agentImportMedia(event, { path: picture })).rejects.toThrow(/outside all allowed roots/);
    showOpenDialogForEvent.mockResolvedValueOnce({ canceled: true, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: [directory] });
    await expect(handlers.agentGrantFilesystemRoot(event)).resolves.toBeNull();
    await expect(handlers.agentGrantFilesystemRoot(event)).resolves.toBeNull();
    const config = await handlers.agentGrantFilesystemRoot(event);
    expect(config?.filesystem.allowedRoots).toContain(directory);
    const imported = await handlers.agentImportMedia(event, { path: picture });
    expect(imported.upserts.mediaAssets?.[0]?.id).toBe('asset');
    expect(repo.createMediaAsset).toHaveBeenCalledWith({ name: 'image.png', type: 'image', src: expect.stringMatching(/^managed:/) });
    expect(mediaLibrary.adopt).toHaveBeenCalledOnce();
    expect(mediaDerivatives.schedule).toHaveBeenCalledWith('asset');
    await expect(handlers.agentReplaceMediaSource(event, { id: 'missing', path: picture })).rejects.toThrow(/not found/);
    await handlers.agentReplaceMediaSource(event, { id: 'asset', path: picture });
    expect(mediaDerivatives.invalidate).toHaveBeenCalledWith('asset');
    await expect(handlers.agentExtractDocumentText(event, { path: document, maxChars: 6 })).resolves.toMatchObject({ fileName: 'notes.txt', kind: 'text', text: 'Sunday', truncated: true });
    await expect(handlers.agentImportMedia(event, { path: document })).rejects.toThrow(/supported media/);
    await handlers.agentRevokeFilesystemRoot(event, { path: directory });
    await expect(handlers.agentExtractDocumentText(event, { path: document })).rejects.toThrow(/outside all allowed roots/);
  });

  it('creates, narrows and revokes MCP clients without retaining the bearer token', async () => {
    const { handlers, mcp, runtime } = setup();
    await expect(handlers.agentSetMcpEnabled(event, { enabled: true })).resolves.toEqual({ running: true });
    expect(mcp.start).toHaveBeenCalledOnce();
    const created = await handlers.agentCreateMcpClient(event, { name: 'Desktop', tier: 'read-only' });
    expect(created.client.permissions.matrix).toEqual(matrixForTier('read-only'));
    expect(created.configSnippet).toContain(`Bearer ${created.token}`);
    const saved = (await handlers.agentGetConfig(event)).mcp.clients[0];
    expect(saved.tokenHash).toBe(created.client.tokenHash);
    expect(JSON.stringify(saved)).not.toContain(created.token);
    runtime.deps.grants!.grant(`mcp:${created.client.id}`, 'write');
    await handlers.agentUpdateMcpClientPermissions(event, { clientId: created.client.id, permissions: { matrix: matrixForTier('off'), showSafetyInterlock: true } });
    expect(runtime.deps.grants!.has(`mcp:${created.client.id}`, 'write')).toBe(false);
    expect(mcp.cancelClientCalls).toHaveBeenCalledWith(created.client.id);
    expect(() => handlers.agentUpdateMcpClientPermissions(event, { clientId: 'missing', permissions: { matrix: matrixForTier('off'), showSafetyInterlock: true } })).toThrow(/Unknown MCP client/);
    await handlers.agentRevokeMcpClient(event, { clientId: created.client.id });
    expect((await handlers.agentGetConfig(event)).mcp.clients).toHaveLength(0);
    expect(mcp.refreshClients).toHaveBeenCalledTimes(3);
    await expect(handlers.agentSetMcpEnabled(event, { enabled: false })).resolves.toEqual({ running: true });
    expect(mcp.stop).toHaveBeenCalledOnce();
  });

  it('starts a previously enabled host and generates a default-tier client for an ephemeral port', async () => {
    const config = createDefaultAgentConfig();
    config.mcp.enabled = true;
    config.mcp.port = null;
    await writeFile(path.join(directory, 'agent-config.json'), JSON.stringify(config));
    const { handlers, mcp } = setup();
    expect(mcp.start).toHaveBeenCalledOnce();
    const first = await handlers.agentCreateMcpClient(event, { name: 'First' });
    const second = await handlers.agentCreateMcpClient(event, { name: 'Second', tier: 'off' });
    expect(first.client.permissions.matrix).toEqual(matrixForTier('unrestricted'));
    expect(first.configSnippet).toContain('http://127.0.0.1:PORT/mcp');
    await handlers.agentUpdateMcpClientPermissions(event, {
      clientId: first.client.id, permissions: { matrix: matrixForTier('read-only'), showSafetyInterlock: false },
    });
    expect((await handlers.agentGetConfig(event)).mcp.clients).toEqual([
      expect.objectContaining({ id: first.client.id, permissions: { matrix: matrixForTier('read-only'), showSafetyInterlock: false } }),
      second.client,
    ]);
    setAgentMcpService(null as never);
    expect(() => handlers.agentGetMcpStatus(event)).toThrow(/not available/);
    expect((await handlers.agentCreateMcpClient(event, { name: 'Offline' })).client.name).toBe('Offline');
  });

  it('uses an explicit provider endpoint for model discovery and validation', async () => {
    const { handlers } = setup();
    await handlers.agentSetCredential(event, { provider: 'openai-compatible', apiKey: 'fixture-compatible-key' });
    await handlers.agentListModels(event, { provider: 'openai-compatible', baseUrl: 'https://example.test/v1' });
    expect(provider.create).toHaveBeenCalledWith('openai-compatible', { apiKey: 'fixture-compatible-key', baseUrl: 'https://example.test/v1' });
    await handlers.agentValidateModel(event, { provider: 'openai-compatible', model: 'model', baseUrl: null });
    expect(provider.create).toHaveBeenLastCalledWith('openai-compatible', { apiKey: 'fixture-compatible-key', baseUrl: null });
    expect(provider.validateModel).toHaveBeenCalledWith('model');
  });

  it('continues shutdown when stopping either producer fails', async () => {
    const { dispose, runtime, mcp } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    runtime.stopAll.mockImplementation(() => { throw new Error('stop failed'); });
    mcp.stop.mockRejectedValueOnce(new Error('host failed'));
    await expect(dispose()).resolves.toBeUndefined();
    expect(mcp.stop).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(2);
    setAgentMcpService(null as never);
    expect(() => createMcpStatus()).toThrow(/not available/);
    function createMcpStatus() {
      const { handlers } = setup();
      setAgentMcpService(null as never);
      return handlers.agentGetMcpStatus(event);
    }
  });
});
