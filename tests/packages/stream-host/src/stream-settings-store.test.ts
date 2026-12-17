// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StreamSettingsStore } from '../../../../packages/stream-host/src/stream-settings-store';
import { createDefaultStreamServiceSettings, getStreamKey, resolveStreamDestination, updateStreamServiceSettings } from '@lumacast/stream-model';

const safeStorage = {
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`, 'utf8')),
  decryptString: vi.fn((buffer: Buffer) => {
    const text = buffer.toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('Unable to decrypt.');
    return text.slice('enc:'.length);
  }),
};

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
  vi.mocked(safeStorage.encryptString).mockClear();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function createStore() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-stream-settings-'));
  temporaryDirectories.push(directory);
  return { directory, store: new StreamSettingsStore(directory, safeStorage) };
}

describe('Stream service settings store', () => {
  it('defaults to YouTube with an empty key when no file exists', async () => {
    const { store } = await createStore();
    await expect(store.load()).resolves.toEqual(createDefaultStreamServiceSettings());
  });

  it('round-trips settings and encrypts the key with safeStorage when available', async () => {
    const { directory, store } = await createStore();
    const settings = {
      ...createDefaultStreamServiceSettings(),
      streamKey: 'super-secret-key',
      youtube: { ...createDefaultStreamServiceSettings().youtube, title: 'My stream', description: 'Details', privacy: 'public' as const },
    };
    await store.save(settings);

    const persisted = JSON.parse(await readFile(path.join(directory, 'stream-settings.json'), 'utf8'));
    expect(persisted.version).toBe(2);
    expect(JSON.stringify(persisted)).not.toContain('super-secret-key');
    expect(safeStorage.encryptString).toHaveBeenCalledWith(JSON.stringify({ customServer: '', streamKeys: { 'youtube:primary': 'super-secret-key' } }));

    await expect(store.load()).resolves.toEqual(settings);
  });

  it('refuses to persist the key when encryption is unavailable but keeps it for the session', async () => {
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
    const { directory, store } = await createStore();
    const settings = { ...createDefaultStreamServiceSettings(), streamKey: 'plain-key' };
    await expect(store.save(settings)).rejects.toThrow(/not saved to disk/);

    const raw = await readFile(path.join(directory, 'stream-settings.json'), 'utf8');
    expect(raw).not.toContain('plain-key');
    expect(safeStorage.encryptString).not.toHaveBeenCalled();
    await expect(store.load()).resolves.toEqual(settings);
  });

  it('still reads a legacy plain-text key file', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1, service: 'youtube', serverId: 'primary', customServer: '', streamKeyEncoding: 'plain', streamKey: 'legacy',
      youtube: { title: '', description: '', privacy: 'unlisted' },
    }), 'utf8');
    const loaded = await store.load();
    expect(loaded.streamKey).toBe('');
    expect(loaded.legacyKeyNeedsReentry).toBe(true);
  });

  it('never writes the stream key in plaintext when encryption is available', async () => {
    const { directory, store } = await createStore();
    await store.save({ ...createDefaultStreamServiceSettings(), streamKey: 'do-not-leak' });
    const raw = await readFile(path.join(directory, 'stream-settings.json'), 'utf8');
    expect(raw).not.toContain('do-not-leak');
  });

  it('falls back to defaults when the persisted file is corrupt', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), '{not valid json', 'utf8');
    await expect(store.load()).resolves.toEqual(createDefaultStreamServiceSettings());
  });

  it('falls back to defaults for an unsupported settings version', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({ version: 3 }), 'utf8');
    await expect(store.load()).resolves.toEqual(createDefaultStreamServiceSettings());
  });

  it('normalizes an unknown service and server instead of throwing', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1,
      service: 'not-a-real-service',
      serverId: 'bogus',
      customServer: '',
      streamKeyEncoding: 'plain',
      streamKey: 'key',
      youtube: { title: '', description: '', privacy: 'unlisted' },
    }), 'utf8');

    const loaded = await store.load();
    expect(loaded.service).toBe('youtube');
    expect(loaded.serverId).toBe('primary');
    expect(loaded.streamKey).toBe('');
  });

  it('clamps oversized strings on load', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1,
      service: 'youtube',
      serverId: 'primary',
      customServer: '',
      streamKeyEncoding: 'plain',
      streamKey: 'k'.repeat(600),
      youtube: { title: 't'.repeat(200), description: 'd'.repeat(6000), privacy: 'unlisted' },
    }), 'utf8');

    const loaded = await store.load();
    expect(loaded.streamKey).toBe('');
    expect(loaded.legacyKeyNeedsReentry).toBe(true);
    expect(loaded.youtube.title).toHaveLength(100);
    expect(loaded.youtube.description).toHaveLength(5000);
  });

  it('encrypts every destination key and restores them without sharing keys', async () => {
    const { directory, store } = await createStore();
    let settings = updateStreamServiceSettings(createDefaultStreamServiceSettings(), { streamKey: 'youtube-secret' });
    settings = updateStreamServiceSettings(settings, { service: 'custom', customServer: 'rtmp://example.com/live', streamKey: 'custom-secret' });
    settings = updateStreamServiceSettings(settings, { service: 'twitch' });
    settings = updateStreamServiceSettings(settings, { streamKey: 'twitch-secret' });
    await store.save(settings);
    const raw = await readFile(path.join(directory, 'stream-settings.json'), 'utf8');
    for (const secret of ['youtube-secret', 'custom-secret', 'twitch-secret']) expect(raw).not.toContain(secret);
    const restored = await new StreamSettingsStore(directory, safeStorage).load();
    expect(getStreamKey(restored)).toBe('twitch-secret');
    expect(resolveStreamDestination(updateStreamServiceSettings(restored, { service: 'youtube' }))).toContain('/youtube-secret');
    expect(resolveStreamDestination(updateStreamServiceSettings(restored, { service: 'custom' }))).toBe('rtmp://example.com/live/custom-secret');
  });

  it('encrypts complete custom URLs and keeps them in memory when secure storage is unavailable', async () => {
    const { directory, store } = await createStore();
    const settings = updateStreamServiceSettings(createDefaultStreamServiceSettings(), {
      service: 'custom', customServer: 'rtmps://example.com/live/embedded-secret',
    });
    await store.save(settings);
    const raw = await readFile(path.join(directory, 'stream-settings.json'), 'utf8');
    expect(raw).not.toContain('embedded-secret');
    expect(raw).not.toContain('example.com');
    expect(resolveStreamDestination(await new StreamSettingsStore(directory, safeStorage).load())).toBe(settings.customServer);

    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
    await expect(store.save(settings)).rejects.toThrow(/could not be unlocked/);
    expect(await readFile(path.join(directory, 'stream-settings.json'), 'utf8')).toBe(raw);
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
    expect((await store.load()).customServer).toBe(settings.customServer);
  });

  it('does not assign an ambiguous legacy custom key to the default YouTube server', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1, service: 'youtube', serverId: 'primary', customServer: 'rtmp://example.com/live',
      streamKeyEncoding: 'plain', streamKey: 'possibly-custom-secret',
    }), 'utf8');
    const loaded = await store.load();
    expect(getStreamKey(loaded)).toBe('');
    expect(resolveStreamDestination(loaded)).toBeNull();
    expect(getStreamKey(updateStreamServiceSettings(loaded, { service: 'custom' }))).toBe('');
  });

  it('requires re-entry even for a legacy custom key with a recorded server', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1, service: 'custom', serverId: 'primary', customServer: 'rtmp://example.com/live',
      streamKeyEncoding: 'plain', streamKey: 'custom-secret',
    }), 'utf8');
    const loaded = await store.load();
    expect(loaded.customServer).toBe('rtmp://example.com/live');
    expect(loaded.legacyKeyNeedsReentry).toBe(true);
    expect(resolveStreamDestination(loaded)).toBeNull();
    const reentered = updateStreamServiceSettings(loaded, { streamKey: 'new-custom-key' });
    expect(resolveStreamDestination(reentered)).toBe('rtmp://example.com/live/new-custom-key');
    expect(resolveStreamDestination(updateStreamServiceSettings(loaded, { service: 'youtube' }))).toBeNull();
    expect(resolveStreamDestination(updateStreamServiceSettings(loaded, { customServer: 'rtmp://other.example/live' }))).toBeNull();
  });

  it('keeps a legacy complete URL intact until it can be migrated into encrypted storage', async () => {
    const { store, directory } = await createStore();
    const file = path.join(directory, 'stream-settings.json');
    const original = JSON.stringify({ version: 1, service: 'custom', customServer: 'rtmps://example.org/live/embedded' });
    await writeFile(file, original);
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
    const settings = await store.load();
    await expect(store.save(settings)).rejects.toThrow(/could not be unlocked/);
    expect(await readFile(file, 'utf8')).toBe(original);
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
    await store.save(settings);
    expect(await readFile(file, 'utf8')).not.toContain('embedded');
    expect((await store.load()).customServer).toBe(settings.customServer);
  });

  it('requires re-entry for encrypted legacy preset keys and preserves the warning across saves', async () => {
    const { directory, store } = await createStore();
    await writeFile(path.join(directory, 'stream-settings.json'), JSON.stringify({
      version: 1, service: 'youtube', serverId: 'legacy', customServer: '', streamKeyEncoding: 'safe-storage',
      streamKey: Buffer.from('enc:legacy-secret').toString('base64'),
    }), 'utf8');
    const loaded = await store.load();
    expect(resolveStreamDestination(loaded)).toBeNull();
    expect(loaded.legacyKeyNeedsReentry).toBe(true);
    await store.save(loaded);
    const restored = await store.load();
    expect(restored.serverId).toBe('legacy');
    const switched = updateStreamServiceSettings(updateStreamServiceSettings(restored, { service: 'twitch' }), { service: 'youtube' });
    expect(switched.legacyKeyNeedsReentry).toBe(true);
    expect(resolveStreamDestination(switched)).toBeNull();
    const reentered = updateStreamServiceSettings(switched, { serverId: 'legacy', streamKey: 'new-secret' });
    expect(resolveStreamDestination(reentered)).toBe('rtmp://a.rtmp.youtube.com/live2/new-secret');
    expect(resolveStreamDestination(updateStreamServiceSettings(switched, { serverId: 'primary' }))).toBeNull();
  });

  it.each([1, 2])('preserves version %i credentials when the keychain cannot decrypt them', async (version) => {
    const { directory, store } = await createStore();
    const file = path.join(directory, 'stream-settings.json');
    if (version === 1) {
      await writeFile(file, JSON.stringify({
        version: 1, service: 'youtube', serverId: 'primary', customServer: '',
        streamKeyEncoding: 'safe-storage', streamKey: Buffer.from('enc:old-key').toString('base64'),
      }));
    } else {
      await store.save(updateStreamServiceSettings(createDefaultStreamServiceSettings(), { streamKey: 'saved-key' }));
    }
    const original = await readFile(file, 'utf8');
    const reopened = new StreamSettingsStore(directory, safeStorage);
    vi.mocked(safeStorage.decryptString).mockImplementationOnce(() => { throw new Error('Keychain temporarily locked'); });
    const loaded = await reopened.load();
    await expect(reopened.save(updateStreamServiceSettings(loaded, { service: 'twitch', streamKey: 'new-key' })))
      .rejects.toThrow(/could not be unlocked/);
    expect(await readFile(file, 'utf8')).toBe(original);
    const recovered = await reopened.load();
    expect(version === 1 ? recovered.legacyKeyNeedsReentry : getStreamKey(recovered)).toBe(version === 1 ? true : 'saved-key');
    await expect(reopened.save(recovered)).resolves.toBeDefined();
  });

  it('checks existing credentials before a save even when load was not called', async () => {
    const { directory, store } = await createStore();
    await store.save(updateStreamServiceSettings(createDefaultStreamServiceSettings(), { streamKey: 'saved-key' }));
    const file = path.join(directory, 'stream-settings.json');
    const original = await readFile(file, 'utf8');
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
    const reopened = new StreamSettingsStore(directory, safeStorage);
    await expect(reopened.save(createDefaultStreamServiceSettings())).rejects.toThrow(/could not be unlocked/);
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('keeps an existing encrypted record when encryption becomes unavailable before saving', async () => {
    const { directory, store } = await createStore();
    await store.save(updateStreamServiceSettings(createDefaultStreamServiceSettings(), { streamKey: 'saved-key' }));
    const loaded = await store.load();
    const file = path.join(directory, 'stream-settings.json');
    const original = await readFile(file, 'utf8');
    vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
    await expect(store.save(updateStreamServiceSettings(loaded, { service: 'twitch', streamKey: 'new-key' })))
      .rejects.toThrow(/could not be unlocked/);
    expect(await readFile(file, 'utf8')).toBe(original);
  });
});
