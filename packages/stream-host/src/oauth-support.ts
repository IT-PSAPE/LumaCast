import { createServer, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { writeSignInResult, type SignInBrand, type SignInProvider } from './sign-in-page';
import type { SecureStorage } from './secure-storage';

/** Pieces of the loopback PKCE sign-in that the YouTube and Zoom services share. */

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

type AuthorizationResult = { code: string; redirectUri: string } | { error: Error };

export function base64Url(value: Buffer): string {
  return value.toString('base64url');
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  return { verifier, challenge: base64Url(createHash('sha256').update(verifier, 'ascii').digest()) };
}

function secureEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.byteLength === rightBytes.byteLength && timingSafeEqual(leftBytes, rightBytes);
}

interface SignInOptions {
  provider: SignInProvider;
  brand: SignInBrand;
  state: string;
  authorizationUrl: (redirectUri: string) => string;
  openExternal: (url: string) => Promise<void>;
  signal: AbortSignal;
}

/** A valid callback is only the first step. Wait for the provider to verify and save the account. */
export async function completeBrowserSignIn<T>(
  options: SignInOptions,
  connect: (code: string, redirectUri: string) => Promise<T>,
): Promise<T> {
  const { provider, brand, signal } = options;
  const { code, redirectUri, response } = await receiveAuthorizationCode(options);
  try {
    signal.throwIfAborted();
    const account = await connect(code, redirectUri);
    signal.throwIfAborted();
    writeSignInResult(response, provider, 'connected', brand);
    return account;
  } catch (error) {
    writeSignInResult(response, provider, 'failed', brand, error);
    throw error;
  }
}

function receiveAuthorizationCode(options: SignInOptions): Promise<{ code: string; redirectUri: string; response: ServerResponse }> {
  const { provider, brand, signal } = options;
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      if (settled) { response.writeHead(410).end(); return; }
      if (request.socket.remoteAddress !== '127.0.0.1') { writeSignInResult(response, provider, 'failed', brand); return; }
      let callback: URL;
      try { callback = new URL(request.url ?? '/', 'http://127.0.0.1'); }
      catch { writeSignInResult(response, provider, 'failed', brand); return; }
      if (request.method !== 'GET' || callback.pathname !== '/oauth2callback') {
        response.writeHead(404, { 'cache-control': 'no-store' }).end('Not found.');
        return;
      }
      const rejectCallback = (message: string, cancelled = false) => {
        writeSignInResult(response, provider, cancelled ? 'cancelled' : 'failed', brand);
        finish({ error: new Error(message) });
      };
      const invalid = `${provider} sign-in could not be verified. Try connecting again.`;
      if (!secureEquals(callback.searchParams.get('state') ?? '', options.state)) return rejectCallback(invalid);
      if (callback.searchParams.has('error')) {
        const cancelled = callback.searchParams.get('error') === 'access_denied';
        return rejectCallback(cancelled ? `${provider} sign-in was cancelled.` : invalid, cancelled);
      }
      const code = callback.searchParams.get('code');
      if (!code) return rejectCallback(`${provider} did not return an authorization code.`);
      const port = request.socket.localPort;
      if (!port) return rejectCallback(`The ${provider} sign-in callback was invalid.`);
      finish({ code, redirectUri: `http://127.0.0.1:${port}/oauth2callback` }, response);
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
