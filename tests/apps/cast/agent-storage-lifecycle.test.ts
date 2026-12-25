import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig, type AgentModelInfo } from '@lumacast/agent-model';
import { agentRules } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentConfigStore } from '../../../packages/agent-host/src/agent-config-store';
import { AgentCredentialStore, type AgentSafeStorage } from '../../../packages/agent-host/src/credential-store';
import { ModelCatalogCache } from '../../../packages/agent-host/src/model-catalog-cache';
import { AgentThreadStore } from '../../../packages/agent-host/src/thread-store';
import { redactString, unregisterSecretForRedaction } from '../../../packages/desktop/src/redaction';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-agent-storage-')); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

const model: AgentModelInfo = {
  id: 'test-model', label: 'Test model', contextWindow: 8000,
  maxOutputTokens: 1000, supportsTools: true, isFree: false, vendor: null,
};

describe('agent configuration persistence', () => {
  it('remembers provider URLs independently and merges MCP settings', () => {
    const store = new AgentConfigStore(directory, agentRules);
    store.save(createDefaultAgentConfig());
    store.update({ provider: 'openai-compatible', baseUrl: 'https://example.test/v1' });
    store.update({ provider: 'opencode', baseUrl: 'https://other.test/v1' });
    const switched = store.update({ provider: 'openai-compatible', mcp: { enabled: true } });
    expect(switched.baseUrl).toBe('https://example.test/v1');
    expect(switched.providerBaseUrls).toMatchObject({
      'openai-compatible': 'https://example.test/v1', opencode: 'https://other.test/v1',
    });
    expect(new AgentConfigStore(directory, agentRules).load()).toEqual(switched);
    expect(fs.existsSync(path.join(directory, 'agent-config.json.tmp'))).toBe(false);
  });

  it('migrates a legacy provider URL before switching providers', () => {
    const store = new AgentConfigStore(directory, agentRules);
    const legacy = { ...createDefaultAgentConfig(), provider: 'opencode', baseUrl: 'https://legacy.test/v1' };
    const { providerBaseUrls: _urls, ...legacyFile } = legacy;
    fs.writeFileSync(path.join(directory, 'agent-config.json'), JSON.stringify(legacyFile));
    const switched = store.update({ provider: 'openai-compatible' });
    expect(switched.providerBaseUrls?.opencode).toBe('https://legacy.test/v1');
    expect(store.update({ provider: 'opencode' }).baseUrl).toBe('https://legacy.test/v1');
    expect(store.update({ providerBaseUrls: { opencode: 'https://updated.test/v1' } }).baseUrl).toBe('https://updated.test/v1');
    expect(store.update({ baseUrl: null }).providerBaseUrls?.opencode).toBeNull();
    expect(store.update({ provider: null }).provider).toBeNull();
  });

  it('fails closed on an unreadable file and tolerates a failed corruption backup', () => {
    const store = new AgentConfigStore(directory, agentRules);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('Access denied'), { code: 'EACCES' }); });
    expect(store.load().permissions).toEqual(agentRules.blocked());
    read.mockRestore();
    fs.writeFileSync(path.join(directory, 'agent-config.json'), '{broken');
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw new Error('Disk full'); });
    expect(store.load().permissions).toEqual(agentRules.blocked());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Failed to back up'), expect.any(Error));
    write.mockRestore();
  });

  it('keeps the previous configuration when an atomic rename fails', () => {
    const store = new AgentConfigStore(directory, agentRules);
    const initial = createDefaultAgentConfig();
    store.save(initial);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Rename failed'); });
    expect(() => store.update({ instructions: 'New instructions' })).toThrow('Rename failed');
    rename.mockRestore();
    expect(store.load()).toEqual({ ...initial, seenTools: agentRules.ids });
  });

  it('fails closed and preserves invalid JSON and invalid permission data', () => {
    const store = new AgentConfigStore(directory, agentRules);
    const file = path.join(directory, 'agent-config.json');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(store.load().permissions).toEqual(createDefaultAgentConfig().permissions);
    for (const invalid of ['{broken', JSON.stringify({ ...createDefaultAgentConfig(), permissions: { chat: { 'slide.take': 'sometimes' }, apps: {} } })]) {
      fs.writeFileSync(file, invalid);
      expect(store.load().permissions).toEqual(agentRules.blocked());
      expect(fs.readFileSync(file + '.bak', 'utf8')).toBe(invalid);
    }
  });
});

describe('agent credentials', () => {
  function fakeStorage() {
    return {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((value: string) => Buffer.from('sealed:' + value)),
      decryptString: vi.fn((value: Buffer) => {
        const decoded = value.toString();
        if (!decoded.startsWith('sealed:')) throw new Error('Cannot decrypt');
        return decoded.slice(7);
      }),
    };
  }

  it('stores encrypted keys, displays hints without decrypting, and removes keys', () => {
    const storage = fakeStorage();
    const store = new AgentCredentialStore(directory, storage as AgentSafeStorage);
    const key = 'fictional-test-credential-1234';
    try {
      store.setKey('openai', key);
      store.setKey('anthropic', 'other-fictional-key-5678');
      const raw = fs.readFileSync(path.join(directory, 'agent-credentials.json'), 'utf8');
      expect(raw).not.toContain(key);
      expect(store.status().find((entry) => entry.provider === 'openai')).toEqual({
        provider: 'openai', hasKey: true, keyHint: '1234', keyRejected: false,
      });
      expect(storage.decryptString).not.toHaveBeenCalled();
      expect(redactString(key)).not.toContain(key);
      expect(store.getKey('openai')).toBe(key);
      store.deleteKey('openai');
      store.deleteKey('openai');
      expect(store.getKey('openai')).toBeNull();
      expect(store.getKey('anthropic')).toBe('other-fictional-key-5678');
    } finally {
      unregisterSecretForRedaction(key);
      unregisterSecretForRedaction('other-fictional-key-5678');
    }
  });

  it('remembers a refused key until it works or is replaced', () => {
    const store = new AgentCredentialStore(directory, fakeStorage() as AgentSafeStorage);
    const rejected = () => new AgentCredentialStore(directory, fakeStorage() as AgentSafeStorage).status().find((entry) => entry.provider === 'openai')?.keyRejected;
    const [first, second] = ['fictional-first-key', 'fictional-second-key'];
    try {
      store.setKey('openai', first);
      store.setKeyRejected('openai', first, true);
      expect(rejected()).toBe(true);
      store.setKeyRejected('openai', first, false);
      expect(rejected()).toBe(false);
      store.setKeyRejected('openai', first, true);
      store.setKey('openai', second);
      expect(rejected()).toBe(false);
      // A reply that started with the old key ends after the new one was saved.
      store.setKeyRejected('openai', first, true);
      expect(rejected()).toBe(false);
    } finally {
      unregisterSecretForRedaction(first);
      unregisterSecretForRedaction(second);
    }
  });

  it('backfills legacy hints and handles unavailable storage and damaged data', () => {
    const storage = fakeStorage();
    const store = new AgentCredentialStore(directory, storage as AgentSafeStorage);
    const file = path.join(directory, 'agent-credentials.json');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    storage.isEncryptionAvailable.mockReturnValue(false);
    expect(() => store.setKey('openai', 'fake-key')).toThrow('Secure storage');
    storage.isEncryptionAvailable.mockReturnValue(true);
    fs.writeFileSync(file, JSON.stringify({ version: 1, keys: { openai: Buffer.from('sealed:legacy-key-7890').toString('base64') } }));
    expect(store.status().find((entry) => entry.provider === 'openai')?.keyHint).toBeNull();
    expect(store.getKey('openai')).toBe('legacy-key-7890');
    expect(store.status().find((entry) => entry.provider === 'openai')?.keyHint).toBe('7890');
    unregisterSecretForRedaction('legacy-key-7890');
    fs.writeFileSync(file, JSON.stringify({ version: 1, keys: { openai: 'broken' } }));
    expect(store.getKey('openai')).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ version: 1, keys: { unknown: 'bad' } }));
    expect(store.status().every((entry) => !entry.hasKey)).toBe(true);
    fs.writeFileSync(file, '{broken');
    expect(store.getKey('openai')).toBeNull();
  });
});

describe('agent thread persistence', () => {
  it('creates, derives titles, updates messages, changes model, and deletes threads', () => {
    const store = new AgentThreadStore(directory);
    expect(store.list()).toEqual([]);
    const thread = store.create({ provider: null, model: null });
    expect(thread.title).toBe('New chat');
    const user = store.appendMessage(thread.id, { role: 'user', parts: [{ type: 'text', text: '  First   line\nsecond' }], usage: null });
    const assistant = store.appendMessage(thread.id, { role: 'assistant', parts: [], usage: null });
    store.updateMessage(thread.id, assistant.id, {
      parts: [{ type: 'text', text: 'Answer' }], usage: { inputTokens: 5, outputTokens: 2 },
    });
    expect(store.list()[0]).toMatchObject({ title: 'First line', messageCount: 2 });
    expect(store.list()[0]).not.toHaveProperty('messages');
    expect(store.get(thread.id)?.messages).toMatchObject([user, { id: assistant.id, parts: [{ type: 'text', text: 'Answer' }] }]);
    expect(store.rename(thread.id, 'Custom').title).toBe('Custom');
    expect(store.setThreadModel(thread.id, 'openai', 'test-model')).toMatchObject({ provider: 'openai', model: 'test-model' });
    expect(() => store.updateMessage(thread.id, 'missing' as typeof thread.id, {})).toThrow('Message not found');
    store.delete(thread.id);
    store.delete(thread.id);
    expect(store.list()).toEqual([]);
    expect(() => store.rename(thread.id, 'gone')).toThrow('Thread not found');
  });

  it('brings a deleted conversation back until the next launch', () => {
    const root = path.join(directory, 'agent', 'threads');
    const store = new AgentThreadStore(directory);
    const kept = store.create({ title: 'Kept', provider: null, model: null });
    const thread = store.create({ title: 'Sunday', provider: null, model: null });
    store.appendMessage(thread.id, { role: 'user', parts: [{ type: 'text', text: 'Hello' }], usage: null });
    const before = store.get(thread.id);
    store.delete(thread.id);
    expect(store.get(thread.id)).toBeNull();
    expect(store.list().map((entry) => entry.id)).toEqual([kept.id]);
    expect(store.restore(thread.id)).toMatchObject({ id: thread.id, title: 'Sunday', messageCount: 1 });
    expect(store.get(thread.id)).toEqual(before);
    // A second Undo changes nothing, and one for a conversation that never existed says so.
    expect(store.restore(thread.id).id).toBe(thread.id);
    expect(() => store.restore('missing' as typeof thread.id)).toThrow('Thread not found');
    expect(() => store.restore('../escape' as typeof thread.id)).toThrow(/thread id/i);

    store.delete(thread.id);
    expect(fs.readdirSync(root)).toHaveLength(2);
    const relaunched = new AgentThreadStore(directory);
    expect(fs.readdirSync(root)).toEqual([kept.id + '.json']);
    expect(() => relaunched.restore(thread.id)).toThrow('Thread not found');
  });

  it('removes only what follows a message', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ provider: null, model: null });
    const user = store.appendMessage(thread.id, { role: 'user', parts: [{ type: 'text', text: 'Hi' }], usage: null });
    store.appendMessage(thread.id, { role: 'assistant', parts: [], usage: null });
    store.removeMessagesAfter(thread.id, user.id);
    store.removeMessagesAfter(thread.id, user.id);
    expect(store.get(thread.id)).toMatchObject({ messageCount: 1, messages: [user] });
    expect(() => store.removeMessagesAfter(thread.id, 'missing' as typeof user.id)).toThrow('Message not found');
  });

  it('distinguishes missing conversations from inaccessible storage and retries without losing history', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ title: 'Recovered', provider: null, model: null });
    const denied = () => { throw Object.assign(new Error('Access denied'), { code: 'EACCES' }); };
    vi.spyOn(fs, 'readdirSync').mockImplementationOnce(denied);
    expect(() => store.list()).toThrow(/conversation/i);
    vi.spyOn(fs, 'lstatSync').mockImplementationOnce(denied);
    expect(() => store.list()).toThrow(/conversation/i);
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(denied);
    expect(() => store.get(thread.id)).toThrow(/conversation/i);
    expect(store.list()).toMatchObject([{ id: thread.id, title: 'Recovered' }]);
    expect(store.get(thread.id)).toEqual(thread);
  });

  it('keeps thread operations within the store and rejects mismatched file identities', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ title: 'Original', provider: null, model: null });
    const root = path.join(directory, 'agent', 'threads');
    for (const id of ['nested/thread', 'nested\\thread', 'invalid:name', '']) {
      expect(() => store.get(id)).toThrow(/thread id/i);
      expect(() => store.delete(id)).toThrow(/thread id/i);
    }
    const duplicate = path.join(root, 'duplicate.json');
    fs.writeFileSync(duplicate, JSON.stringify(thread));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(store.get('duplicate')).toBeNull();
    expect(() => store.rename('duplicate', 'Changed')).toThrow('Thread not found');
    store.delete('duplicate');
    expect(fs.readFileSync(duplicate, 'utf8')).toBe(JSON.stringify(thread));
    expect(store.list().map(entry => entry.id)).toEqual([thread.id]);
    expect(warn).toHaveBeenCalled();
    expect(store.get(thread.id)).toEqual(thread);
  });

  it('keeps the previous conversation and removes the partial write if replacement fails', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ title: 'Original', provider: null, model: null });
    const root = path.join(directory, 'agent', 'threads');
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Replacement failed'); });
    expect(() => store.rename(thread.id, 'Not saved')).toThrow('Replacement failed');
    expect(fs.readdirSync(root)).toEqual([thread.id + '.json']);
    expect(store.get(thread.id)).toEqual(thread);
    expect(store.rename(thread.id, 'Updated').title).toBe('Updated');
  });

  it('ignores non-files and a conversation removed between listing and reading it', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ provider: null, model: null });
    const root = path.join(directory, 'agent', 'threads');
    fs.mkdirSync(path.join(root, 'folder.json'));
    fs.writeFileSync(path.join(root, 'bad name.json'), 'ignored');
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('Gone'), { code: 'ENOENT' }); });
    expect(store.list()).toEqual([]);
    expect(store.list()).toMatchObject([{ id: thread.id }]);
  });

  it('keeps healthy conversations available after a corrupt file cannot be quarantined', () => {
    const store = new AgentThreadStore(directory);
    const thread = store.create({ provider: null, model: null });
    const root = path.join(directory, 'agent', 'threads');
    fs.writeFileSync(path.join(root, 'invalid.json'), '{broken');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Read-only'); });
    expect(store.list().map(entry => entry.id)).toEqual([thread.id]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Failed to quarantine'), expect.any(Error));
    expect(store.list().map(entry => entry.id)).toEqual([thread.id]);
    expect(fs.existsSync(path.join(root, 'invalid.json.corrupt'))).toBe(true);
  });

  it('refreshes externally changed summaries and quarantines broken files', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = new AgentThreadStore(directory);
    const thread = store.create({ title: 'Original', provider: 'openai', model: 'test-model' });
    const root = path.join(directory, 'agent', 'threads');
    const file = path.join(root, thread.id + '.json');
    expect(store.list()[0]?.title).toBe('Original');
    expect(store.list()[0]?.title).toBe('Original');
    fs.writeFileSync(file, JSON.stringify({ ...thread, title: 'Changed outside the store' }));
    fs.writeFileSync(path.join(root, 'invalid.json'), '{broken');
    fs.writeFileSync(path.join(root, 'invalid-shape.json'), '{}');
    fs.writeFileSync(path.join(root, 'unrelated.tmp'), 'ignored');
    expect(store.list().map((entry) => entry.title)).toEqual(['Changed outside the store']);
    expect(fs.existsSync(path.join(root, 'invalid.json.corrupt'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'invalid-shape.json.corrupt'))).toBe(true);
    fs.unlinkSync(file);
    expect(store.list()).toEqual([]);
    expect(store.get(thread.id)).toBeNull();
  });
});

describe('model catalog cache', () => {
  it('shares concurrent loads, persists fresh models, and isolates configurable endpoints', async () => {
    const cache = new ModelCatalogCache(directory, () => 10_000);
    const load = vi.fn(async () => [model]);
    const [first, second] = await Promise.all([
      cache.list('openai-compatible', 'https://one.test', load),
      cache.list('openai-compatible', 'https://one.test', load),
    ]);
    expect(first).toEqual([model]);
    expect(second).toEqual(first);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await cache.validate('openai-compatible', 'https://one.test', model.id, load)).toBe('valid');
    expect(await cache.validate('openai-compatible', 'https://one.test', 'missing', load)).toBe('not-found');
    const reloaded = new ModelCatalogCache(directory, () => 10_001);
    expect(await reloaded.list('openai-compatible', 'https://one.test', load)).toEqual([model]);
    expect(load).toHaveBeenCalledTimes(1);
    await reloaded.list('openai-compatible', 'https://two.test', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('serves stale metadata offline, reports uncertain validation, and refreshes after invalidation', async () => {
    let now = 10_000;
    const cache = new ModelCatalogCache(directory, () => now);
    await cache.list('openai', null, async () => [model]);
    now += 3_600_001;
    const offline = vi.fn(async (): Promise<AgentModelInfo[]> => { throw new Error('offline'); });
    expect(await cache.list('openai', 'ignored-for-fixed-endpoints', offline)).toEqual([model]);
    expect(await cache.validate('openai', null, model.id, offline)).toBe('unknown');
    expect(offline).toHaveBeenCalled();
    const updated = { ...model, id: 'new-model' };
    expect(await cache.list('openai', null, async () => [updated], true)).toEqual([updated]);
    cache.invalidate('openai');
    expect(await cache.validate('openai', null, updated.id, offline)).toBe('unknown');
  });

  it('does not restore an invalidated in-flight catalog or persist malformed models', async () => {
    const cache = new ModelCatalogCache(directory, () => 10_000);
    let release!: (models: AgentModelInfo[]) => void;
    const pending = cache.list('openai', null, () => new Promise((resolve) => { release = resolve; }));
    await Promise.resolve();
    cache.invalidate('openai');
    release([model]);
    expect(await pending).toEqual([model]);
    expect(await cache.validate('openai', null, model.id, async () => [])).toBe('not-found');
    await expect(cache.list('google', null, async () => [{ ...model, contextWindow: -1 }])).rejects.toThrow('invalid model catalog');
  });
});
