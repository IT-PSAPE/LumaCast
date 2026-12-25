import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentRules, type AgentModelInfo, type AgentProviderId } from '@lumacast/agent-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentConfigStore } from '../../../packages/agent-host/src/agent-config-store';
import { AgentCredentialStore, type AgentSafeStorage } from '../../../packages/agent-host/src/credential-store';
import { defaultModel } from '../../../packages/agent-host/src/default-model';
import { ModelCatalogCache } from '../../../packages/agent-host/src/model-catalog-cache';
import type { ProviderApp } from '../../../packages/agent-host/src/provider-apps';
import { ProviderConnections } from '../../../packages/agent-host/src/provider-connections';
import { ProviderError } from '../../../packages/agent-host/src/providers/types';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-agent-connections-')); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

function model(id: string, supportsTools = true): AgentModelInfo {
  return { id, label: id, contextWindow: null, maxOutputTokens: null, supportsTools, isFree: false, vendor: null };
}

const agentRules = createAgentRules(['photo.list'], () => 'auto', { areaOf: () => 'all', newToOldFiles: [] });

function setup() {
  const configStore = new AgentConfigStore(directory, agentRules);
  const credentialStore = new AgentCredentialStore(directory, {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => value.toString().slice(7),
  } as AgentSafeStorage);
  const listModels = vi.fn(async (_signal?: AbortSignal) => [model('gpt-5'), model('gpt-6')]);
  const validateModel = vi.fn(async () => 'valid' as const);
  const createAdapter = vi.fn((id: AgentProviderId) => ({ id, listModels, validateModel, chat: vi.fn() }));
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
  const status = { name: 'Codex', signedIn: true };
  const app = {
    provider: 'openai' as const,
    status: vi.fn(async (_refresh?: boolean): Promise<typeof status | null> => ({ ...status })),
    signIn: vi.fn(async () => {}),
    listModels: vi.fn(async () => [model('codex-default'), model('codex-other')]),
    chat: vi.fn(), dispose: vi.fn(),
  };
  const connections = new ProviderConnections({
    appName: 'LumaCast',
    configStore, credentialStore, catalogs: new ModelCatalogCache(directory), apps: [app as unknown as ProviderApp],
    createAdapter: createAdapter as never, fetch: fetcher as never, keyCheckTimeoutMs: 50,
  });
  const statusOf = async (provider: AgentProviderId) => (await connections.statuses()).find((entry) => entry.provider === provider);
  return { configStore, credentialStore, listModels, createAdapter, fetcher, status, app, connections, statusOf };
}

describe('checking a key before saving it', () => {
  it('saves an accepted key without its stray line break and starts with a sensible model', async () => {
    const f = setup();
    expect(await f.connections.setKey('openai', ' new-key\n')).toMatchObject({ ok: true });
    expect(f.credentialStore.getKey('openai')).toBe('new-key');
    expect(f.configStore.load()).toMatchObject({ provider: 'openai', model: 'gpt-6' });
    expect(await f.statusOf('openai')).toMatchObject({ connection: 'key', hasKey: true });
  });

  it.each<[string, () => Promise<never>, string]>([
    ['auth', async () => { throw new ProviderError('auth', '401'); }, 'rejected'],
    ['network', async () => { throw new ProviderError('network', 'offline'); }, 'unreachable'],
    ['provider', async () => { throw new ProviderError('provider', '503'); }, 'unreachable'],
  ])('keeps the previous key after a failure of kind %s', async (_kind, fail, reason) => {
    const f = setup();
    await f.connections.setKey('openai', 'old-key');
    f.listModels.mockImplementationOnce(fail);
    expect(await f.connections.setKey('openai', 'new-key')).toMatchObject({ ok: false, reason, message: expect.stringContaining('OpenAI') });
    expect(f.credentialStore.getKey('openai')).toBe('old-key');
  });

  it('gives up on a provider that never answers', async () => {
    const f = setup();
    f.listModels.mockImplementationOnce((signal) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(new ProviderError('aborted', 'timed out')), { once: true });
    }));
    expect(await f.connections.setKey('openai', 'new-key')).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(f.credentialStore.getKey('openai')).toBeNull();
  });

  it('checks OpenRouter where a key is needed, not against its public model list', async () => {
    const f = setup();
    f.fetcher.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect(await f.connections.setKey('openrouter', 'bad-key')).toMatchObject({ ok: false, reason: 'rejected' });
    expect(f.fetcher).toHaveBeenCalledWith('https://openrouter.ai/api/v1/key', expect.objectContaining({ headers: { Authorization: 'Bearer bad-key' } }));
    expect(f.listModels).not.toHaveBeenCalled();
    expect(await f.connections.setKey('openrouter', 'good-key')).toMatchObject({ ok: true });
  });

  it('accepts any key a server of the person’s own answers to', async () => {
    const f = setup();
    expect(await f.connections.setKey('openai-compatible', 'any')).toMatchObject({ ok: false, message: 'Add the server’s address first.' });
    f.configStore.update({ providerBaseUrls: { 'openai-compatible': 'http://localhost:11434/v1/' } });
    f.fetcher.mockResolvedValueOnce(new Response('not json'));
    expect(await f.connections.setKey('openai-compatible', ' ')).toMatchObject({ ok: true });
    expect(f.fetcher).toHaveBeenLastCalledWith('http://localhost:11434/v1/models', expect.anything());
    f.fetcher.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await f.connections.setKey('openai-compatible', 'x')).toMatchObject({ ok: false, reason: 'unreachable' });
    f.fetcher.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await f.connections.setKey('openai-compatible', 'x')).toMatchObject({ ok: false, message: expect.stringContaining('Check the address') });
  });

  it('refuses characters no key contains without sending them', async () => {
    const f = setup();
    expect(await f.connections.setKey('openai', 'clé-secrète')).toMatchObject({ ok: false, reason: 'rejected' });
    expect(f.createAdapter).not.toHaveBeenCalled();
  });
});

describe('what a provider is connected through', () => {
  it('uses the app once chosen, and falls back to the key', async () => {
    const f = setup();
    await f.connections.setKey('openai', 'the-key');
    expect(await f.connections.resolve('openai')).toEqual({ kind: 'key', apiKey: 'the-key' });
    const connected = await f.connections.useApp('openai', true);
    expect(connected.find((entry) => entry.provider === 'openai')).toMatchObject({ connection: 'app', hasKey: true, app: { name: 'Codex', signedIn: true } });
    expect(await f.connections.resolve('openai')).toMatchObject({ kind: 'app' });
    // The model chosen for the key isn't one the app has.
    expect(f.configStore.load().model).toBe('codex-default');
    expect((await f.connections.listModels({ provider: 'openai' })).map((entry) => entry.id)).toEqual(['codex-default', 'codex-other']);
    expect(await f.connections.validateModel({ provider: 'openai', model: 'codex-other' })).toBe('valid');
    expect(await f.connections.validateModel({ provider: 'openai', model: 'gpt-6' })).toBe('not-found');

    f.status.signedIn = false;
    expect(await f.connections.resolve('openai')).toMatchObject({ kind: 'key' });
    expect(await f.statusOf('openai')).toMatchObject({ connection: 'key', app: { signedIn: false } });
    f.status.signedIn = true;
    await f.connections.useApp('openai', false);
    expect(await f.statusOf('openai')).toMatchObject({ connection: 'key' });
    expect(f.configStore.load()).toMatchObject({ providerApps: [], model: 'gpt-6' });
    await f.connections.deleteKey('openai');
    expect(await f.statusOf('openai')).toMatchObject({ connection: null, hasKey: false });
    expect(await f.connections.resolve('openai')).toBeNull();
  });

  it('says why an app cannot be used', async () => {
    const f = setup();
    f.status.signedIn = false;
    await expect(f.connections.useApp('openai', true)).rejects.toThrow('Sign in to Codex first');
    f.app.status.mockResolvedValue(null);
    await expect(f.connections.useApp('openai', true)).rejects.toThrow('isn’t installed');
    expect((await f.statusOf('openai'))?.app).toBeNull();
    await expect(f.connections.useApp('google', true)).rejects.toThrow('no app');
    expect(f.configStore.load().providerApps).toEqual([]);
  });

  it('connects the app after a finished sign-in, not an abandoned one', async () => {
    const f = setup();
    f.status.signedIn = false;
    await f.connections.signInApp('openai');
    expect(f.configStore.load().providerApps).toEqual([]);
    f.app.signIn.mockImplementationOnce(async () => { f.status.signedIn = true; });
    expect(await f.connections.signInApp('openai')).toContainEqual(expect.objectContaining({ provider: 'openai', connection: 'app' }));
    expect(f.configStore.load()).toMatchObject({ provider: 'openai', model: 'codex-default' });
  });

  it('leaves the chosen model alone while its provider is still connected', async () => {
    const f = setup();
    await f.connections.setKey('openai', 'the-key');
    f.listModels.mockResolvedValueOnce([model('claude-sonnet-5')]);
    await f.connections.setKey('anthropic', 'other-key');
    expect(f.configStore.load()).toMatchObject({ provider: 'openai', model: 'gpt-6' });
    await f.connections.deleteKey('openai');
    f.listModels.mockResolvedValueOnce([model('claude-sonnet-5')]);
    await f.connections.setKey('anthropic', 'newer-key');
    expect(f.configStore.load()).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5' });
  });

  it('remembers a key refused by a run or a model list until it works again', async () => {
    const f = setup();
    await f.connections.setKey('openai', 'the-key');
    f.listModels.mockRejectedValueOnce(new ProviderError('auth', '401'));
    await f.connections.listModels({ provider: 'openai', refresh: true }).catch(() => {});
    expect(await f.statusOf('openai')).toMatchObject({ connection: 'key', keyRejected: true });
    f.connections.report('openai', { kind: 'key', apiKey: 'the-key' }, 'worked');
    expect(await f.statusOf('openai')).toMatchObject({ keyRejected: false });
    f.connections.report('openai', { kind: 'key', apiKey: 'the-key' }, 'refused');
    await f.connections.setKey('openai', 'new-key');
    expect(await f.statusOf('openai')).toMatchObject({ keyRejected: false });
  });
});

describe('the model a new connection starts with', () => {
  it.each<[AgentProviderId, string[], string | null]>([
    ['openai', ['gpt-5.2', 'gpt-6-mini', 'gpt-5.10', 'gpt-image-2', 'text-embedding-3'], 'gpt-5.10'],
    ['anthropic', ['claude-opus-5', 'claude-sonnet-4-20250514', 'claude-sonnet-4-5-20250929'], 'claude-sonnet-4-5-20250929'],
    ['groq', ['whisper-large-v3', 'some-chat-model'], 'some-chat-model'],
    ['openai-compatible', ['local-model'], 'local-model'],
    ['google', ['imagen-4', 'gemini-embedding-1'], null],
  ])('for %s is the newest suitable one', (provider, ids, expected) => {
    expect(defaultModel(provider, ids.map((id) => model(id)))).toBe(expected);
  });

  it('is never one that cannot use tools', () => {
    expect(defaultModel('openai', [model('gpt-9', false), model('gpt-5')])).toBe('gpt-5');
  });
});
