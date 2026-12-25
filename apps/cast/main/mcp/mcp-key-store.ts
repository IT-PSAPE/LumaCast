import fs from 'node:fs';
import path from 'node:path';
import type { AgentSafeStorage } from '@lumacast/agent-host';
import { registerSecretForRedaction } from '@lumacast/desktop';

const KEY_FILE = 'mcp-key.json';
const KEY_FILE_VERSION = 1;

/**
 * Stores the one key outside apps connect with at `<userData>/mcp-key.json`,
 * encrypted through `safeStorage` the same way `AgentCredentialStore` keeps
 * provider keys.
 *
 * The key is only decrypted to copy it for the person. The running server
 * checks requests against `AgentConfig.mcp.keyHash`, so neither launching
 * LumaCast nor turning the server on can raise a Keychain prompt.
 */
export class McpKeyStore {
  private readonly filePath: string;

  constructor(userDataPath: string, private readonly safeStorage: AgentSafeStorage) {
    this.filePath = path.join(userDataPath, KEY_FILE);
  }

  /** `null` when no key has been made yet. Throws when there is one but it cannot be read. */
  getKey(): string | null {
    const encoded = this.readFile();
    if (encoded === null) return null;
    this.requireSecureStorage();
    let key: string;
    try {
      key = this.safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    } catch (error) {
      console.warn('[McpKeyStore] Failed to decrypt the stored key:', error);
      throw new Error('LumaCast couldn’t unlock its key for other apps. Reset the key, then copy the instruction again.', { cause: error });
    }
    registerSecretForRedaction(key);
    return key;
  }

  setKey(key: string): void {
    this.requireSecureStorage();
    registerSecretForRedaction(key);
    const encrypted = this.safeStorage.encryptString(key).toString('base64');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    // `mode` only applies to a new file, so a leftover one must go first.
    fs.rmSync(tempPath, { force: true });
    fs.writeFileSync(tempPath, JSON.stringify({ version: KEY_FILE_VERSION, key: encrypted }, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tempPath, this.filePath);
  }

  private requireSecureStorage(): void {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is unavailable on this system');
  }

  private readFile(): string | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
    } catch {
      return null;
    }
    const file = parsed as { version?: unknown; key?: unknown } | null;
    if (file?.version === KEY_FILE_VERSION && typeof file.key === 'string') return file.key;
    console.warn('[McpKeyStore] Invalid key file, treating as empty');
    return null;
  }
}
