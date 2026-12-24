import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createDefaultStreamServiceSettings, type StreamServiceSettings, type YouTubePrivacy,
  STREAM_SERVICES, getStreamService, type StreamServiceId, isStreamKeyDestination, MAX_CUSTOM_STREAM_SERVER_LENGTH,
  updateStreamServiceSettings,
} from '@lumacast/stream-model';
import { decodeRemembered, decodeYouTubeStreamDraft, decodeZoomMeetingSetup } from './ipc-validation';
import { electronSecureStorage, type SecureStorage } from './secure-storage';

interface PersistedStreamServiceSettings {
  version: 2;
  service: StreamServiceId;
  serverId: string;
  /** Custom URLs may contain a key or passphrase, so they are encrypted too. */
  encryptedCredentials: string;
  legacyKeyNeedsReentry: boolean;
  youtube: StreamServiceSettings['youtube'];
  zoom: StreamServiceSettings['zoom'];
}

interface StreamCredentials {
  customServer: string;
  streamKeys: Record<string, string>;
}

function clampString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function normalizePrivacy(value: unknown): YouTubePrivacy {
  return value === 'public' || value === 'unlisted' || value === 'private' ? value : 'unlisted';
}

function decodeKeys(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const keys: Record<string, string> = {};
  let customFound = false;
  for (const [destination, key] of Object.entries(value)) {
    if (!isStreamKeyDestination(destination) || typeof key !== 'string' || !key) continue;
    if (destination.startsWith('custom:')) {
      if (customFound) continue;
      customFound = true;
    }
    keys[destination] = key.slice(0, 512);
  }
  return keys;
}

/** Normalize non-secret settings without assigning keys to fallback destinations. */
function decodeStreamServiceSettings(value: unknown, keys: Record<string, string>): StreamServiceSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const service = STREAM_SERVICES.find((preset) => preset.id === raw.service)?.id ?? 'youtube';
  const preset = getStreamService(service);
  const serverId = preset.servers.some((server) => server.id === raw.serverId)
    ? raw.serverId as string : preset.servers[0]?.id ?? '';
  const youtubeRaw = raw.youtube && typeof raw.youtube === 'object' && !Array.isArray(raw.youtube) ? raw.youtube as Record<string, unknown> : {};
  const zoomRaw = raw.zoom && typeof raw.zoom === 'object' && !Array.isArray(raw.zoom) ? raw.zoom as Record<string, unknown> : {};
  const settings: StreamServiceSettings = {
    service, serverId, customServer: typeof raw.customServer === 'string' && raw.customServer.length <= MAX_CUSTOM_STREAM_SERVER_LENGTH ? raw.customServer : '',
    streamKey: '', streamKeyDestination: '', streamKeys: decodeKeys(keys),
    legacyKeyNeedsReentry: raw.legacyKeyNeedsReentry === true,
    youtube: {
      title: clampString(youtubeRaw.title, 100),
      description: clampString(youtubeRaw.description, 5000),
      privacy: normalizePrivacy(youtubeRaw.privacy),
      broadcastId: clampString(youtubeRaw.broadcastId, 128),
      scheduledStartTime: clampString(youtubeRaw.scheduledStartTime, 64),
      lastStream: decodeRemembered(youtubeRaw.lastStream, decodeYouTubeStreamDraft),
    },
    zoom: {
      selectedMeetingId: clampString(zoomRaw.selectedMeetingId, 32),
      topic: clampString(zoomRaw.topic, 200),
      startTime: clampString(zoomRaw.startTime, 64),
      durationMinutes: typeof zoomRaw.durationMinutes === 'number' && Number.isInteger(zoomRaw.durationMinutes)
        ? Math.max(1, Math.min(1440, zoomRaw.durationMinutes)) : 60,
      lastMeeting: decodeRemembered(zoomRaw.lastMeeting, decodeZoomMeetingSetup),
    },
  };
  return updateStreamServiceSettings(settings, {});
}

/** The settings file itself is damaged (as opposed to ciphertext we merely cannot decrypt right now). */
class CorruptSettingsError extends Error {}

/** Validate decrypted credentials; any failure means the stored data is malformed, not locked. */
function decodeStoredCredentials(plaintext: string): StreamCredentials {
  let credentials: unknown;
  try { credentials = JSON.parse(plaintext); } catch { throw new CorruptSettingsError('invalid credentials'); }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) throw new CorruptSettingsError('invalid credentials');
  const raw = credentials as Record<string, unknown>;
  if (typeof raw.customServer !== 'string' || raw.customServer.length > MAX_CUSTOM_STREAM_SERVER_LENGTH
    || !raw.streamKeys || typeof raw.streamKeys !== 'object' || Array.isArray(raw.streamKeys)) {
    throw new CorruptSettingsError('invalid credentials');
  }
  const entries = Object.entries(raw.streamKeys);
  if (entries.length > 6 || entries.filter(([destination]) => destination.startsWith('custom:')).length > 1
    || entries.some(([destination, key]) => !isStreamKeyDestination(destination) || typeof key !== 'string' || key.length > 512)) {
    throw new CorruptSettingsError('invalid credentials');
  }
  return { customServer: raw.customServer, streamKeys: raw.streamKeys as Record<string, string> };
}

/** Thrown after a save when the stream key could only be kept in memory. */
export class StreamKeyNotPersistedError extends Error {
  constructor() {
    super('Secure storage is unavailable on this system, so the stream key or custom server URL was not saved to disk. It is kept for this session only. Enter it again after restarting.');
    this.name = 'StreamKeyNotPersistedError';
  }
}

/** Existing encrypted credentials could not be read, so replacing them is unsafe. */
export class StreamCredentialsLockedError extends Error {
  constructor() {
    super('Saved stream credentials could not be unlocked. Changes to streaming destinations apply only to this session. Unlock the system keychain and restart the app before saving.');
    this.name = 'StreamCredentialsLockedError';
  }
}

/**
 * Stores streaming destinations at <dataDirectory>/stream-settings.json.
 * Keys and custom URLs are encrypted with Electron safeStorage. Without encryption they remain
 * in memory for this session and are never written to disk. Shared version 1
 * keys require re-entry because their intended destination is unknown.
 */
export class StreamSettingsStore {
  private readonly filePath: string;
  private saveQueue: Promise<void> = Promise.resolve();
  private sessionCredentials: StreamCredentials | null = null;
  private credentialsChecked = false;
  private credentialsLocked = false;
  private hasStoredCredentials = false;

  constructor(private readonly dataDirectory: string, private readonly secureStorage: SecureStorage = electronSecureStorage) {
    this.filePath = path.join(dataDirectory, 'stream-settings.json');
  }

  async load(): Promise<StreamServiceSettings> {
    let credentialsLocked = false;
    let hasStoredCredentials = false;
    try {
      const bytes = await readFile(this.filePath);
      if (bytes.length > 256 * 1024) throw new CorruptSettingsError('too large');
      let parsed: unknown;
      try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new CorruptSettingsError('not valid JSON'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CorruptSettingsError('not an object');
      const record = parsed as Record<string, unknown>;
      let keys: Record<string, string> = {};
      if (record.version === 2) {
        let customServer = '';
        hasStoredCredentials = Boolean(record.encryptedCredentials);
        if (typeof record.encryptedCredentials !== 'string') {
          throw new CorruptSettingsError('malformed credentials');
        } else if (record.encryptedCredentials) {
          let plaintext: string | null = null;
          try {
            if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure storage unavailable.');
            plaintext = this.secureStorage.decryptString(Buffer.from(record.encryptedCredentials, 'base64'));
          } catch {
            // Retain the opaque ciphertext on disk until it can be read; the keychain may only be locked.
            credentialsLocked = true;
          }
          if (plaintext !== null) {
            const credentials = decodeStoredCredentials(plaintext);
            keys = decodeKeys(credentials.streamKeys);
            customServer = clampString(credentials.customServer, 2048);
          }
        }
        const credentials = this.sessionCredentials ?? { customServer, streamKeys: keys };
        return decodeStreamServiceSettings({ ...record, customServer: credentials.customServer }, credentials.streamKeys);
      } else if (record.version === 1) {
        hasStoredCredentials = Boolean(record.customServer || record.streamKey);
        // Never truncate a URL that may contain an embedded key.
        if (typeof record.customServer === 'string' && record.customServer.length > MAX_CUSTOM_STREAM_SERVER_LENGTH) credentialsLocked = true;
        // The old shared key has no trustworthy destination, even when the
        // selected service looks valid. Never expose it as a usable key.
        if (record.streamKeyEncoding === 'safe-storage' && record.streamKey) {
          try {
            if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure storage unavailable.');
            this.secureStorage.decryptString(Buffer.from(String(record.streamKey), 'base64'));
          } catch {
            credentialsLocked = true;
          }
        }
        return decodeStreamServiceSettings({ ...record, legacyKeyNeedsReentry: Boolean(record.streamKey) }, {});
      } else throw new CorruptSettingsError('unknown version');
    } catch (error) {
      if (error instanceof CorruptSettingsError) {
        hasStoredCredentials = false;
        // If the file cannot be moved aside, keep the store locked rather than overwrite it.
        credentialsLocked = !(await this.moveCorruptFileAside(error.message));
      } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') credentialsLocked = true;
      return createDefaultStreamServiceSettings();
    } finally {
      this.credentialsLocked = credentialsLocked;
      this.hasStoredCredentials = hasStoredCredentials;
      this.credentialsChecked = true;
    }
  }

  private async moveCorruptFileAside(reason: string): Promise<boolean> {
    const target = `${this.filePath}.unreadable-${Date.now()}`;
    try {
      await rename(this.filePath, target);
      console.warn(`Stream settings were unreadable (${reason}); moved to ${target} and reset to defaults.`);
      return true;
    } catch (error) {
      // A concurrent load already moved it.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      console.warn(`Stream settings were unreadable (${reason}) and could not be moved aside.`, error);
      return false;
    }
  }

  async save(value: unknown): Promise<StreamServiceSettings> {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<StreamServiceSettings> : {};
    if (typeof raw.customServer === 'string' && raw.customServer.length > MAX_CUSTOM_STREAM_SERVER_LENGTH) {
      throw new Error('Server URL must be 2,048 characters or fewer.');
    }
    const keys = decodeKeys(raw.streamKeys);
    if (typeof raw.streamKeyDestination === 'string' && isStreamKeyDestination(raw.streamKeyDestination) && typeof raw.streamKey === 'string') {
      if (raw.streamKey) keys[raw.streamKeyDestination] = raw.streamKey.slice(0, 512);
      else delete keys[raw.streamKeyDestination];
    }
    const settings = decodeStreamServiceSettings(value, keys);
    const saving = this.saveQueue.then(async () => {
      // The host may receive a save before the renderer has loaded settings.
      if (!this.credentialsChecked) await this.load();
      if (this.credentialsLocked) throw new StreamCredentialsLockedError();
      return this.persist(settings);
    });
    this.saveQueue = saving.then(() => undefined, () => undefined);
    const persisted = await saving;
    if (!persisted) throw new StreamKeyNotPersistedError();
    return settings;
  }

  private async persist(settings: StreamServiceSettings): Promise<boolean> {
    await mkdir(this.dataDirectory, { recursive: true });
    const keys = { ...settings.streamKeys };
    if (settings.streamKey && settings.streamKeyDestination) keys[settings.streamKeyDestination] = settings.streamKey;
    const credentials: StreamCredentials = { customServer: settings.customServer, streamKeys: keys };
    const hasCredentials = Boolean(settings.customServer || Object.keys(keys).length);
    const canPersist = !hasCredentials || this.secureStorage.isEncryptionAvailable();
    if (!canPersist && this.hasStoredCredentials) throw new StreamCredentialsLockedError();
    const encryptedCredentials = hasCredentials && canPersist
      ? this.secureStorage.encryptString(JSON.stringify(credentials)).toString('base64') : '';
    this.sessionCredentials = canPersist ? null : credentials;
    const payload: PersistedStreamServiceSettings = {
      version: 2, service: settings.service, serverId: settings.serverId,
      encryptedCredentials, legacyKeyNeedsReentry: settings.legacyKeyNeedsReentry, youtube: settings.youtube, zoom: settings.zoom,
    };
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(payload), 'utf8');
      await rename(temporaryPath, this.filePath);
      this.hasStoredCredentials = Boolean(encryptedCredentials);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
    return canPersist;
  }
}
