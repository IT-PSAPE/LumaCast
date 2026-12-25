import { createIpcWindow, electronHarness } from './fixtures/ipc-harness';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_EVENTS, createDefaultAgentConfig } from '@lumacast/agent-model';
import type { AgentRuntimeDeps } from '../../../packages/agent-host/src/agent-runtime';
import { createAgentHandlers } from '../../../apps/cast/main/ipc/agent';
import { getAgentActionBroker, getAgentMcpService, getAgentRuntime, setAgentActionBroker, setAgentMcpService, setAgentRuntime } from '../../../apps/cast/main/ipc/agent-state';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';

vi.mock('../../../packages/agent-host/src/agent-runtime', () => ({
  AgentRuntime: class {
    stopAll = vi.fn();
    stopGeneration = vi.fn();
    stopAndSettle = vi.fn(async () => {});
    retryMessage = vi.fn(async () => 'retried');
    sendMessage = vi.fn(async () => 'sent');
    takesPictures = vi.fn(async () => true);
    constructor(public deps: AgentRuntimeDeps) {}
  },
}));
vi.mock('../../../apps/cast/main/mcp/mcp-service-proxy', () => ({
  McpService: class {
    start = vi.fn(async () => {});
    cancelProjectCalls = vi.fn();
    stop = vi.fn(async () => {});
    setEnabled = vi.fn(async (enabled: boolean) => ({ enabled }));
    resetKey = vi.fn(async () => ({ reset: true }));
    connectInstruction = vi.fn((format: string) => `connect as ${format}`);
    openChatSession = vi.fn(async () => 'session');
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
vi.mock('../../../packages/agent-host/src/providers', () => ({ createProviderAdapter: provider.create }));
// The real registry would look for, and start, the Codex on this computer.
const codex = vi.hoisted(() => ({ signedIn: false, provider: 'openai', status: vi.fn(), signIn: vi.fn(), listModels: vi.fn(), chat: vi.fn(), dispose: vi.fn() }));
vi.mock('../../../packages/agent-host/src/provider-apps', () => ({ createProviderApps: () => [codex] }));

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cast-ipc-agent-'));
  electronHarness.electron.app.getPath.mockReturnValue(directory);
  codex.signedIn = false;
  codex.status.mockImplementation(async () => ({ name: 'Codex', signedIn: codex.signedIn }));
  codex.signIn.mockImplementation(async () => { codex.signedIn = true; });
  codex.listModels.mockResolvedValue([{ id: 'codex-model', label: 'Codex Model', contextWindow: null, maxOutputTokens: null, supportsTools: true, isFree: false, vendor: 'openai' }]);
  provider.create.mockReturnValue({ listModels: provider.listModels, validateModel: provider.validateModel });
});
afterEach(async () => {
  setAgentActionBroker(null);
  setAgentRuntime(null);
  setAgentMcpService(null as never);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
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
  const pathGrants = createPathGrantRegistry();
  const ctx = { getMainWindow: () => window, showOpenDialogForEvent, pathGrants, repo, mediaLibrary, mediaDerivatives } as unknown as IpcContext;
  const agent = createAgentHandlers(ctx);
  const runtime = getAgentRuntime() as unknown as { deps: AgentRuntimeDeps; stopAll: ReturnType<typeof vi.fn>; stopGeneration: ReturnType<typeof vi.fn>; sendMessage: ReturnType<typeof vi.fn>; retryMessage: ReturnType<typeof vi.fn>; takesPictures: ReturnType<typeof vi.fn>; stopAndSettle: ReturnType<typeof vi.fn> };
  const mcp = getAgentMcpService() as unknown as {
    cancelProjectCalls: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; setEnabled: ReturnType<typeof vi.fn>;
    resetKey: ReturnType<typeof vi.fn>; openChatSession: ReturnType<typeof vi.fn>; emitStatus: (value: unknown) => void;
  };
  return { ...agent, ...appWindow, runtime, mcp, repo, mediaLibrary, mediaDerivatives, pathGrants, showOpenDialogForEvent, setWindow: (value: typeof appWindow.window | null) => { window = value; } };
}

const event = {} as never;

describe('agent IPC', () => {
  it('cancels current replies and approvals without shutting down connected apps on a project change', () => {
    const { cancelProjectWork, runtime, mcp } = setup();
    cancelProjectWork();
    expect(runtime.stopAll).toHaveBeenCalledOnce();
    expect(mcp.cancelProjectCalls).toHaveBeenCalledOnce();
    expect(mcp.stop).not.toHaveBeenCalled();
  });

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
    await expect(handlers.agentDeleteThread(event, { id: '' })).rejects.toThrow();
    await handlers.agentDeleteThread(event, { id: thread.id });
    expect(runtime.stopAndSettle).toHaveBeenCalledWith(thread.id);
    expect(await handlers.agentGetThread(event, { id: thread.id })).toBeNull();
    expect(await handlers.agentRestoreThread(event, { id: thread.id })).toMatchObject({ id: thread.id, title: 'Sunday' });
    expect(await handlers.agentListThreads(event)).toHaveLength(1);
    await expect(handlers.agentRetryMessage(event, { id: thread.id })).resolves.toBe('retried');
    expect(runtime.retryMessage).toHaveBeenCalledWith({ id: thread.id });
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
    const { handlers } = setup();
    expect((await handlers.agentGetCredentialStatus(event)).every((entry) => !entry.hasKey && entry.connection === null)).toBe(true);
    await expect(handlers.agentListModels(event, { provider: 'openai' })).rejects.toThrow(/No API key/);
    const saved = await handlers.agentSetCredential(event, { provider: 'openai', apiKey: 'fixture-key-1234' });
    expect(saved).toMatchObject({ ok: true, statuses: expect.arrayContaining([
      { provider: 'openai', connection: 'key', hasKey: true, keyHint: '1234', keyRejected: false, app: { name: 'Codex', signedIn: false } },
    ]) });
    expect(await handlers.agentGetConfig(event)).toMatchObject({ provider: 'openai', model: 'model' });
    const credentialFile = await readFile(path.join(directory, 'agent-credentials.json'), 'utf8');
    expect(credentialFile).not.toContain('fixture-key-1234');
    // The check already listed the models, so the picker doesn't ask again.
    await expect(handlers.agentListModels(event, { provider: 'openai' })).resolves.toHaveLength(1);
    expect(provider.listModels).toHaveBeenCalledOnce();
    await handlers.agentListModels(event, { provider: 'openai', refresh: true });
    expect(provider.listModels).toHaveBeenCalledTimes(2);
    await expect(handlers.agentValidateModel(event, { provider: 'openai', model: 'model' })).resolves.toBe('valid');
    await handlers.agentDeleteCredential(event, { provider: 'openai' });
    await expect(handlers.agentListModels(event, { provider: 'openai' })).rejects.toThrow(/No API key/);
  });

  it('connects a provider through its app and ends it with LumaCast', async () => {
    const { handlers, dispose } = setup();
    await expect(handlers.agentUseProviderApp(event, { provider: 'openai', use: true })).rejects.toThrow('Sign in to Codex');
    const statuses = await handlers.agentSignInProviderApp(event, { provider: 'openai' });
    expect(statuses).toContainEqual(expect.objectContaining({ provider: 'openai', connection: 'app', app: { name: 'Codex', signedIn: true } }));
    expect(await handlers.agentGetConfig(event)).toMatchObject({ provider: 'openai', model: 'codex-model', providerApps: ['openai'] });
    await expect(handlers.agentListModels(event, { provider: 'openai' })).resolves.toMatchObject([{ id: 'codex-model' }]);
    expect(await handlers.agentUseProviderApp(event, { provider: 'openai', use: false })).toContainEqual(expect.objectContaining({ provider: 'openai', connection: null }));
    await dispose();
    expect(codex.dispose).toHaveBeenCalledOnce();
  });

  it('attaches files chosen in the dialog or really dropped, and nothing else', async () => {
    const { handlers, showOpenDialogForEvent, pathGrants, runtime } = setup();
    const document = path.join(directory, 'notes.txt');
    await writeFile(document, 'Sunday service notes');
    await expect(handlers.agentAttachFiles(event, { paths: [document] })).rejects.toThrow('not chosen');
    pathGrants.grantDropped(document);
    const dropped = await handlers.agentAttachFiles(event, { paths: [document] });
    expect(dropped).toEqual({ attachments: [{ id: expect.any(String), name: 'notes.txt' }], failed: [] });
    expect(runtime.deps.attachments.get([dropped.attachments[0]!.id])).toMatchObject([{ text: 'Sunday service notes' }]);
    showOpenDialogForEvent.mockResolvedValueOnce({ canceled: true, filePaths: [] }).mockResolvedValueOnce({ canceled: false, filePaths: [document] });
    await expect(handlers.agentAttachFiles(event, {})).resolves.toEqual({ attachments: [], failed: [] });
    expect((await handlers.agentAttachFiles(event, {})).attachments).toHaveLength(1);
    expect(showOpenDialogForEvent).toHaveBeenLastCalledWith(event, expect.objectContaining({
      properties: ['openFile', 'multiSelections'], filters: [expect.objectContaining({ extensions: expect.arrayContaining(['pdf', 'docx', 'txt', 'md', 'csv', 'json']) })],
    }));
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

  it('passes outside-app settings on and copies the instruction itself', async () => {
    const { handlers, mcp, runtime } = setup();
    await expect(handlers.agentSetMcpEnabled(event, { enabled: true })).resolves.toEqual({ enabled: true });
    await expect(handlers.agentResetMcpKey(event)).resolves.toEqual({ reset: true });
    await handlers.agentCopyMcpInstruction(event, { format: 'instruction' });
    expect(electronHarness.electron.clipboard.writeText).toHaveBeenCalledWith('connect as instruction');
    const handler = vi.fn();
    await expect(runtime.deps.openChatSession(handler)).resolves.toBe('session');
    expect(mcp.openChatSession).toHaveBeenCalledWith(handler);
  });

  it('starts a previously enabled host', async () => {
    const config = createDefaultAgentConfig();
    config.mcp.enabled = true;
    await writeFile(path.join(directory, 'agent-config.json'), JSON.stringify(config));
    expect(setup().mcp.start).toHaveBeenCalledOnce();
  });

  it('uses an explicit provider endpoint for model discovery and validation', async () => {
    const { handlers, runtime } = setup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    await handlers.agentUpdateConfig(event, { providerBaseUrls: { 'openai-compatible': 'https://example.test/v1' } });
    await handlers.agentSetCredential(event, { provider: 'openai-compatible', apiKey: 'fixture-compatible-key' });
    await handlers.agentListModels(event, { provider: 'openai-compatible', baseUrl: 'https://example.test/v1' });
    expect(provider.create).toHaveBeenCalledWith('openai-compatible', { apiKey: 'fixture-compatible-key', appName: 'LumaCast', baseUrl: 'https://example.test/v1' });
    await handlers.agentValidateModel(event, { provider: 'openai-compatible', model: 'model', baseUrl: null });
    expect(provider.create).toHaveBeenLastCalledWith('openai-compatible', { apiKey: 'fixture-compatible-key', appName: 'LumaCast', baseUrl: null });
    expect(provider.validateModel).toHaveBeenCalledWith('model');
    // It is there, and has said that it takes no pictures.
    runtime.takesPictures.mockResolvedValue(false);
    expect(await handlers.agentValidateModel(event, { provider: 'openai-compatible', model: 'model', baseUrl: null })).toBe('no-pictures');
    provider.validateModel.mockResolvedValueOnce('not-found');
    expect(await handlers.agentValidateModel(event, { provider: 'openai-compatible', model: 'model', baseUrl: null })).toBe('not-found');
  });

  it('continues shutdown when stopping either producer fails', async () => {
    const { dispose, runtime, mcp } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    runtime.stopAll.mockImplementation(() => { throw new Error('stop failed'); });
    mcp.stop.mockRejectedValueOnce(new Error('host failed'));
    await expect(dispose()).resolves.toBeUndefined();
    expect(mcp.stop).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(2);
  });
});
