import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecordingPreferencesStore } from '../../../packages/stream-host/src/recording-preferences-store';
import { StreamCredentialsLockedError, StreamSettingsStore } from '../../../packages/stream-host/src/stream-settings-store';
import { YouTubeLiveService } from '../../../packages/stream-host/src/youtube-live';
import { ZoomLiveService } from '../../../packages/stream-host/src/zoom-live';

vi.mock('electron', () => ({ safeStorage: {} }));

const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`enc:${value}`),
  decryptString: (value: Buffer) => {
    const text = value.toString();
    if (!text.startsWith('enc:')) throw new Error('cannot decrypt');
    return text.slice(4);
  },
};

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'stream-settings-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

it('opens Channels without accessing the keychain when no accounts are stored', async () => {
  const storage = { ...secureStorage, isEncryptionAvailable: vi.fn(() => false) };
  const youtube = new YouTubeLiveService(directory, {} as never, 'youtube', vi.fn(), vi.fn(), storage);
  const zoom = new ZoomLiveService(directory, 'zoom', vi.fn(), vi.fn(), storage);
  expect(await youtube.getAccount()).toBeNull();
  expect(await zoom.getAccount()).toBeNull();
  expect(storage.isEncryptionAvailable).not.toHaveBeenCalled();

  await expect(zoom.connect()).rejects.toThrow('Secure credential storage is unavailable');
  expect(storage.isEncryptionAvailable).toHaveBeenCalledOnce();
});

it('requests a Zoom access key for the connected user with the user:read:zak endpoint', async () => {
  const encoded = secureStorage.encryptString(JSON.stringify({
    account: { userId: 'host' },
    tokens: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3_600_000 },
  }));
  await writeFile(path.join(directory, 'zoom-auth.json'), JSON.stringify({ version: 1, encrypted: encoded.toString('base64') }));
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ token: 'test-zak' }));
  const zoom = new ZoomLiveService(directory, 'zoom', vi.fn(), request, secureStorage);
  await expect(zoom.getZak(undefined, 'another-user')).rejects.toThrow('account changed');
  expect(request).not.toHaveBeenCalled();
  expect(await zoom.getZak(undefined, 'host')).toBe('test-zak');
  expect(request).toHaveBeenCalledExactlyOnceWith('https://api.zoom.us/v2/users/me/zak', expect.objectContaining({
    headers: { authorization: 'Bearer test-access' },
  }));
});

const files = async (prefix: string) => (await readdir(directory)).filter((name) => name.startsWith(prefix));
const v2 = (encryptedCredentials: unknown) => JSON.stringify({ version: 2, service: 'youtube', serverId: '', encryptedCredentials });

const corruptSettings: Record<string, string> = {
  'invalid JSON': '{nope',
  'a non-object record': '[]',
  'an unknown version': JSON.stringify({ version: 9 }),
  'non-string credentials': v2(42),
  'credentials of the wrong shape': v2(Buffer.from('enc:{"customServer":1}').toString('base64')),
  'a too-large file': ' '.repeat(64 * 1024 + 1),
};

for (const [name, contents] of Object.entries(corruptSettings)) {
  it(`recovers stream settings from ${name}`, async () => {
    const file = path.join(directory, 'stream-settings.json');
    await writeFile(file, contents);
    const store = new StreamSettingsStore(directory, secureStorage);

    expect((await store.load()).streamKeys).toEqual({});
    const [aside] = await files('stream-settings.json.unreadable-');
    expect(await readFile(path.join(directory, aside!), 'utf8')).toBe(contents);

    await store.save({ service: 'twitch', streamKeys: { 'twitch:default': 'live_key' }, streamKeyDestination: 'twitch:default', streamKey: 'live_key' });
    expect((await new StreamSettingsStore(directory, secureStorage).load()).streamKey).toBe('live_key');
  });
}

it('keeps stream settings locked and untouched when credentials cannot be decrypted', async () => {
  const file = path.join(directory, 'stream-settings.json');
  const contents = v2(Buffer.from('opaque').toString('base64'));
  await writeFile(file, contents);
  const store = new StreamSettingsStore(directory, secureStorage);

  await store.load();
  await expect(store.save({ service: 'twitch' })).rejects.toBeInstanceOf(StreamCredentialsLockedError);
  expect(await readFile(file, 'utf8')).toBe(contents);
  expect(await files('stream-settings.json.unreadable-')).toEqual([]);

  const unavailable = new StreamSettingsStore(directory, { ...secureStorage, isEncryptionAvailable: () => false });
  await unavailable.load();
  await expect(unavailable.save({ service: 'twitch' })).rejects.toBeInstanceOf(StreamCredentialsLockedError);
  expect(await files('stream-settings.json.unreadable-')).toEqual([]);
});

const corruptPreferences: Record<string, string> = {
  'invalid JSON': '{nope',
  'a too-large file': ' '.repeat(16 * 1024 + 1),
  'an invalid record': JSON.stringify({ version: 1, directory: 'relative/path', filenameFormat: '%CCYY' }),
};

for (const [name, contents] of Object.entries(corruptPreferences)) {
  it(`recovers recording preferences from ${name}`, async () => {
    await writeFile(path.join(directory, 'recording-preferences.json'), contents);
    const store = new RecordingPreferencesStore(directory);

    const defaults = await store.load();
    expect(store.knownDirectory).toBe('');
    const [aside] = await files('recording-preferences.json.unreadable-');
    expect(await readFile(path.join(directory, aside!), 'utf8')).toBe(contents);

    const folder = path.join(directory, 'recordings');
    await store.update({ directory: folder });
    expect(await new RecordingPreferencesStore(directory).load()).toEqual({ ...defaults, directory: folder });
  });
}

it('recovers when two loads find the same corrupt file at once', async () => {
  await writeFile(path.join(directory, 'stream-settings.json'), '{nope');
  await writeFile(path.join(directory, 'recording-preferences.json'), '{nope');
  const settings = new StreamSettingsStore(directory, secureStorage);
  await Promise.all([settings.load(), settings.load()]);
  await settings.save({ service: 'twitch' });
  const preferences = new RecordingPreferencesStore(directory);
  await expect(Promise.all([preferences.load(), preferences.load()])).resolves.toHaveLength(2);
});
