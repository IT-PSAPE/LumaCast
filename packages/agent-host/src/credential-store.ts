import fs from 'node:fs';
import path from 'node:path';
import type { AgentCredentialStatus, AgentProviderId } from '@lumacast/agent-model';
import { AGENT_PROVIDER_IDS } from '@lumacast/agent-model';
import { registerSecretForRedaction } from '@lumacast/desktop';

const CREDENTIALS_FILE = 'agent-credentials.json';
const CREDENTIALS_VERSION = 1;

interface StoredCredentialsFile {
  version: 1;
  keys: Partial<Record<AgentProviderId, string>>;
  /** Last 4 characters of each key, stored in plaintext so Settings can show them without decrypting. Absent in files written before hints were persisted. */
  hints?: Partial<Record<AgentProviderId, string>>;
  /** Keys the provider refused when they were last used. Absent in older files. */
  rejected?: Partial<Record<AgentProviderId, boolean>>;
}

/** What is known about each stored key without decrypting it. */
type AgentStoredKeyStatus = Pick<AgentCredentialStatus, 'provider' | 'hasKey' | 'keyHint' | 'keyRejected'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStoredCredentialsFile(value: unknown): value is StoredCredentialsFile {
  if (!isRecord(value)) return false;
  if (value.version !== CREDENTIALS_VERSION) return false;
  if (!isRecord(value.keys)) return false;
  const keysValid = Object.entries(value.keys).every(([provider, encoded]) => {
    return (AGENT_PROVIDER_IDS as readonly string[]).includes(provider) && typeof encoded === 'string';
  });
  if (!keysValid) return false;
  const recordOf = (field: unknown, type: 'string' | 'boolean') =>
    field === undefined || (isRecord(field) && Object.values(field).every((entry) => typeof entry === type));
  return recordOf(value.hints, 'string') && recordOf(value.rejected, 'boolean');
}

/** The subset of Electron's `safeStorage` this store needs, so tests can inject a fake instead of the real OS keychain. */
export type AgentSafeStorage = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

/**
 * Stores LLM provider API keys at `<userData>/agent-credentials.json`,
 * encrypted at rest via Electron's `safeStorage` (OS keychain-backed) and
 * never written in plaintext. `safeStorage` is injected through the
 * constructor rather than imported directly so tests can exercise this
 * store with a fake, and so this file stays a thin Electron-facing shim
 * rather than a place native keychain behavior gets re-implemented.
 *
 * Every key that is set or successfully read is also handed to
 * `registerSecretForRedaction` (`@lumacast/desktop`) so it never shows
 * up verbatim in logs.
 *
 * Decryption is lazy: nothing is decrypted at construction or by `status()`,
 * because on macOS `decryptString` can block the main process on a Keychain
 * prompt, and that must never delay the window appearing. A key is decrypted
 * on its first real use (`getKey`). The last-4 hint is not secret enough to
 * need the keychain, so it is persisted in plaintext beside the encrypted key
 * and `status()` reads it straight from the file.
 */
export class AgentCredentialStore {
  private readonly filePath: string;
  private readonly safeStorage: AgentSafeStorage;

  constructor(userDataPath: string, safeStorage: AgentSafeStorage) {
    this.filePath = path.join(userDataPath, CREDENTIALS_FILE);
    this.safeStorage = safeStorage;
  }

  setKey(provider: AgentProviderId, apiKey: string): void {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure storage is unavailable on this system');
    }
    registerSecretForRedaction(apiKey);

    const file = this.readFile();
    const encrypted = this.safeStorage.encryptString(apiKey);
    file.keys[provider] = encrypted.toString('base64');
    file.hints = { ...file.hints, [provider]: apiKey.slice(-4) };
    if (file.rejected) delete file.rejected[provider];
    this.writeFile(file);
  }

  getKey(provider: AgentProviderId): string | null {
    const file = this.readFile();
    const encoded = file.keys[provider];
    if (!encoded) return null;

    try {
      const decrypted = this.safeStorage.decryptString(Buffer.from(encoded, 'base64'));
      registerSecretForRedaction(decrypted);
      // Backfill the hint for files written before hints were persisted.
      if (!file.hints?.[provider]) {
        file.hints = { ...file.hints, [provider]: decrypted.slice(-4) };
        this.writeFile(file);
      }
      return decrypted;
    } catch (error) {
      console.warn(`[AgentCredentialStore] Failed to decrypt stored key for ${provider}:`, error);
      return null;
    }
  }

  deleteKey(provider: AgentProviderId): void {
    const file = this.readFile();
    if (!(provider in file.keys) && !file.hints?.[provider]) return;
    delete file.keys[provider];
    if (file.hints) delete file.hints[provider];
    if (file.rejected) delete file.rejected[provider];
    this.writeFile(file);
  }

  /**
   * Remembers whether the provider accepted a key. A result for a key that has
   * since been replaced says nothing about the one that is stored now.
   */
  setKeyRejected(provider: AgentProviderId, apiKey: string, rejected: boolean): void {
    if ((this.readFile().rejected?.[provider] ?? false) === rejected) return;
    if (this.getKey(provider) !== apiKey) return;
    // Read again: `getKey` can write the hint of an older file.
    const file = this.readFile();
    file.rejected = { ...file.rejected, [provider]: rejected };
    this.writeFile(file);
  }

  /** Reads only the file: never decrypts, so it cannot trigger a Keychain prompt. `keyHint` is null only for a key saved before hints were persisted, until it is next used. */
  status(): AgentStoredKeyStatus[] {
    const file = this.readFile();
    return AGENT_PROVIDER_IDS.map((provider) => {
      if (!file.keys[provider]) return { provider, hasKey: false, keyHint: null, keyRejected: false };
      return { provider, hasKey: true, keyHint: file.hints?.[provider] ?? null, keyRejected: file.rejected?.[provider] ?? false };
    });
  }

  private readFile(): StoredCredentialsFile {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
    } catch {
      return { version: CREDENTIALS_VERSION, keys: {} };
    }
    if (!isStoredCredentialsFile(parsed)) {
      console.warn('[AgentCredentialStore] Invalid credentials file, treating as empty');
      return { version: CREDENTIALS_VERSION, keys: {} };
    }
    return parsed;
  }

  private writeFile(file: StoredCredentialsFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(file, null, 2), 'utf-8');
    fs.renameSync(tempPath, this.filePath);
  }
}
