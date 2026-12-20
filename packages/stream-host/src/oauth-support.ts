import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { SecureStorage } from './secure-storage';

/** Pieces of the loopback PKCE sign-in that the YouTube and Zoom services share. */

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type AuthorizationResult = { code: string; redirectUri: string } | { error: Error };

export function base64Url(value: Buffer): string {
  return value.toString('base64url');
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  return { verifier, challenge: base64Url(createHash('sha256').update(verifier, 'ascii').digest()) };
}

export function secureEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.byteLength === rightBytes.byteLength && timingSafeEqual(leftBytes, rightBytes);
}

export function writeOAuthResponse(response: ServerResponse, statusCode: number, message: string): void {
  response.writeHead(statusCode, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`<!doctype html><html><head><meta charset="utf-8"><title>Sign-in</title></head><body><p>${message}</p><p>You can return to the app.</p></body></html>`);
}

/**
 * Runs a one-shot 127.0.0.1 callback server, opens the provider's authorization URL in the system browser and settles
 * with the code (or the error) the provider's `handleCallback` reports. Aborting `signal` closes the server.
 */
export function receiveAuthorizationCode(options: {
  provider: string;
  authorizationUrl: (redirectUri: string) => string;
  openExternal: (url: string) => Promise<void>;
  handleCallback: (request: IncomingMessage, response: ServerResponse, complete: (result: AuthorizationResult) => void) => void;
  signal: AbortSignal;
}): Promise<{ code: string; redirectUri: string; response: ServerResponse }> {
  const { provider, signal } = options;
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      if (settled) { response.writeHead(410).end(); return; }
      // A provider can defer the browser response until the account has actually been saved.
      options.handleCallback(request, response, (result) => finish(result, response));
    });
    let settled = false;
    function finish(result: AuthorizationResult, response?: ServerResponse): void {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      server.close();
      if ('error' in result) reject(result.error);
      else if (response) resolve({ ...result, response });
      else reject(new Error('Missing sign-in callback.'));
    }
    function onAbort(): void {
      finish({ error: signal.reason instanceof Error ? signal.reason : new Error(`${provider} sign-in was cancelled.`) });
    }
    const fail = (error: unknown, fallback: string) => finish({ error: error instanceof Error ? error : new Error(fallback) });
    server.on('error', (error) => finish({ error }));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    try {
      server.listen(0, '127.0.0.1', () => {
        if (settled) return;
        const address = server.address();
        if (!address || typeof address === 'string') { finish({ error: new Error('Could not open a secure local sign-in callback.') }); return; }
        const redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
        try {
          void options.openExternal(options.authorizationUrl(redirectUri))
            .catch((error: unknown) => fail(error, `Could not open the system browser for ${provider} sign-in.`));
        } catch (error) {
          fail(error, `Could not open the system browser for ${provider} sign-in.`);
        }
      });
    } catch (error) {
      fail(error, 'Could not open a secure local sign-in callback.');
    }
  });
}

/** `{ version: 1, encrypted }` envelope holding the encrypted account and tokens on disk. */
export class EncryptedAuthFile<T extends { tokens: OAuthTokens }> {
  constructor(
    private readonly directory: string,
    private readonly filePath: string,
    private readonly secureStorage: SecureStorage,
    private readonly isValid: (value: T) => boolean,
    private readonly providerName: string,
  ) {}

  async load(signal?: AbortSignal): Promise<T | null> {
    signal?.throwIfAborted();
    try {
      const raw = JSON.parse(await readFile(this.filePath, { encoding: 'utf8', signal })) as { version?: number; encrypted?: unknown };
      signal?.throwIfAborted();
      if (raw.version !== 1 || typeof raw.encrypted !== 'string' || !raw.encrypted) return null;
      // On macOS even checking availability can open a Keychain prompt.
      if (!this.secureStorage.isEncryptionAvailable()) return null;
      const value = JSON.parse(this.secureStorage.decryptString(Buffer.from(raw.encrypted, 'base64'))) as T;
      if (!value?.tokens?.accessToken || !value.tokens.refreshToken || !Number.isFinite(value.tokens.expiresAt) || !this.isValid(value)) return null;
      return value;
    } catch { signal?.throwIfAborted(); return null; }
  }

  /** `checkpoint` throws when the caller's sign-in was cancelled or superseded; it runs before and after the encrypted write. */
  async save(value: T, checkpoint: () => void): Promise<void> {
    checkpoint();
    if (!this.secureStorage.isEncryptionAvailable()) throw new Error(`Secure credential storage became unavailable. Reconnect ${this.providerName} after enabling OS secure storage.`);
    await mkdir(this.directory, { recursive: true });
    const temporary = `${this.filePath}.${randomBytes(8).toString('hex')}.tmp`;
    const record = { version: 1, encrypted: this.secureStorage.encryptString(JSON.stringify(value)).toString('base64') };
    try {
      await writeFile(temporary, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
      checkpoint();
      await rename(temporary, this.filePath);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }

  remove(): Promise<void> {
    return rm(this.filePath, { force: true });
  }
}
