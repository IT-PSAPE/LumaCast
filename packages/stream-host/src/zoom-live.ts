import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ZoomAccount, ZoomMeeting, ZoomMeetingDraft } from '@lumacast/stream-model';
import { electronSecureStorage, type SecureStorage } from './secure-storage';

const ZOOM_AUTH = 'https://zoom.us/oauth/authorize';
const ZOOM_TOKEN = 'https://zoom.us/oauth/token';
const ZOOM_API = 'https://api.zoom.us/v2';
const ZOOM_SCOPES = ['meeting:read:list_meetings', 'meeting:write:meeting', 'user:read:user', 'user:read:zak'];
const MAX_OAUTH_WAIT_MS = 5 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 20_000;

interface OAuthTokens { accessToken: string; refreshToken: string; expiresAt: number; }
interface StoredZoomAccount { version: 1; encrypted: string; }
interface StoredZoomAuth { tokens: OAuthTokens; account: ZoomAccount; }
interface ZoomApiError { code?: number; message?: string; }
interface ZoomMeetingResource { id?: number | string; topic?: string; start_time?: string; duration?: number; status?: string; }

function base64Url(value: Buffer): string { return value.toString('base64url'); }

export function createZoomPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  return { verifier, challenge: base64Url(createHash('sha256').update(verifier, 'ascii').digest()) };
}

function secureEquals(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function writeOAuthResponse(response: ServerResponse, message: string): void {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`<!doctype html><html><head><meta charset="utf-8"><title>Sign-in</title></head><body><p>${message}</p><p>You can return to the app.</p></body></html>`);
}

function parseZoomError(value: unknown, status: number): Error {
  const body = value && typeof value === 'object' ? value as ZoomApiError : {};
  if (status === 401 || body.code === 124) return new Error('Zoom denied access. Reconnect the account and confirm the app has the required meeting scopes.');
  if (status === 403) return new Error('Zoom denied this request. Check the account plan, app scopes, and Meeting SDK app review status.');
  return new Error(typeof body.message === 'string' ? `Zoom request failed: ${body.message.slice(0, 180)}` : `Zoom request failed (${status}).`);
}

function meetingSummary(resource: ZoomMeetingResource): ZoomMeeting {
  if (resource.id === undefined || resource.id === null) throw new Error('Zoom returned a meeting without an ID.');
  return {
    id: String(resource.id),
    topic: resource.topic ?? 'Untitled meeting',
    startTime: resource.start_time ?? '',
    durationMinutes: typeof resource.duration === 'number' ? resource.duration : 0,
    status: resource.status ?? 'scheduled',
  };
}

function createMeetingBody(draft: ZoomMeetingDraft): Record<string, unknown> {
  const topic = draft.topic.trim();
  const start = Date.parse(draft.startTime);
  if (!topic || topic.length > 200) throw new Error('Enter a meeting name between 1 and 200 characters.');
  if (!Number.isFinite(start) || start < Date.now() - 60_000) throw new Error('Choose a meeting start time in the future.');
  if (!Number.isInteger(draft.durationMinutes) || draft.durationMinutes < 1 || draft.durationMinutes > 1440) throw new Error('Meeting duration must be between 1 and 1,440 minutes.');
  return {
    topic,
    type: 2,
    start_time: new Date(start).toISOString(),
    duration: draft.durationMinutes,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}

// A transport or filesystem operation may ignore its signal. Observe its result
// while allowing the caller to settle as soon as the operation is cancelled.
function abortableZoomOperation<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener('abort', onAbort); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    task.then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, (error: unknown) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    if (signal.aborted) onAbort();
  });
}

async function withZoomProviderDeadline<T>(parent: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) onAbort();
  else parent?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('Zoom request timed out. Check your internet connection and try again.')), PROVIDER_TIMEOUT_MS);
  try {
    controller.signal.throwIfAborted();
    return await abortableZoomOperation(operation(controller.signal), controller.signal);
  } finally {
    clearTimeout(timeout);
    parent?.removeEventListener('abort', onAbort);
  }
}

export class ZoomLiveService {
  private readonly authFile: string;
  private connectTask: Promise<ZoomAccount> | null = null;
  private connectController: AbortController | null = null;
  private disconnectTask: Promise<void> | null = null;
  private authGeneration = 0;
  private authController = new AbortController();
  private authWrites: Promise<void> = Promise.resolve();

  constructor(
    private readonly dataDirectory: string,
    private readonly publicClientId: string,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly fetcher: typeof fetch = fetch,
    private readonly secureStorage: SecureStorage = electronSecureStorage,
    private readonly confidentialClientId = '',
    private readonly clientSecret = '',
  ) {
    this.authFile = path.join(dataDirectory, 'zoom-auth.json');
  }

  async getAccount(signal?: AbortSignal): Promise<ZoomAccount | null> {
    if (this.disconnectTask) return null;
    const generation = this.authGeneration;
    const stored = await this.loadAuth(signal);
    signal?.throwIfAborted();
    return generation === this.authGeneration ? stored?.account ?? null : null;
  }

  /** Main-process-only Meeting SDK app key; never return this through renderer IPC. */
  getSdkPublicAppKey(): string {
    if (!this.publicClientId) throw new Error('Zoom Meeting SDK is not configured. Set LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID and rebuild the app.');
    return this.publicClientId;
  }

  connect(): Promise<ZoomAccount> {
    if (this.connectTask) return this.connectTask;
    const generation = this.authGeneration;
    const controller = new AbortController();
    this.connectController = controller;
    const timeout = setTimeout(() => controller.abort(new Error('Zoom sign-in timed out. Try connecting again.')), MAX_OAUTH_WAIT_MS);
    const authorization = (async () => {
      if (this.disconnectTask) await this.disconnectTask;
      controller.signal.throwIfAborted();
      return this.authorize(controller.signal, generation);
    })();
    const task = abortableZoomOperation(authorization, controller.signal).finally(() => {
      clearTimeout(timeout);
      if (this.connectTask === task) { this.connectTask = null; this.connectController = null; }
    });
    this.connectTask = task;
    return task;
  }

  disconnect(): Promise<void> {
    if (this.connectController) {
      this.connectController.abort(new Error('Zoom sign-in was cancelled.'));
      this.connectController = null;
      this.connectTask = null;
    }
    if (this.disconnectTask) return this.disconnectTask;
    this.invalidateAuth();
    // Zoom's token revocation endpoint requires a client secret. A public desktop
    // PKCE client must never ship that secret, so remove only this device's copy.
    const task = this.withAuthWrite(() => rm(this.authFile, { force: true })).finally(() => {
      if (this.disconnectTask === task) this.disconnectTask = null;
    });
    this.disconnectTask = task;
    return task;
  }

  async listMeetings(): Promise<ZoomMeeting[]> {
    return withZoomProviderDeadline(this.authController.signal, async (signal) => {
      const meetings: ZoomMeeting[] = [];
      let nextPageToken = '';
      const seenPageTokens = new Set<string>();
      while (true) {
        signal.throwIfAborted();
        const params = new URLSearchParams({ type: 'upcoming', page_size: '100' });
        if (nextPageToken) params.set('next_page_token', nextPageToken);
        const result = await this.apiRequest<{ meetings?: ZoomMeetingResource[]; next_page_token?: string }>(`users/me/meetings?${params}`, signal);
        meetings.push(...(result.meetings ?? []).map(meetingSummary));
        const token = result.next_page_token ?? '';
        if (!token) break;
        if (seenPageTokens.has(token)) throw new Error('Zoom returned a repeated meeting page token.');
        seenPageTokens.add(token);
        nextPageToken = token;
      }
      return meetings;
    });
  }

  async createMeeting(draft: ZoomMeetingDraft): Promise<ZoomMeeting> {
    const body = createMeetingBody(draft);
    const result = await withZoomProviderDeadline(this.authController.signal, (signal) =>
      this.apiRequest<ZoomMeetingResource>('users/me/meetings', signal, { method: 'POST', body: JSON.stringify(body) }));
    return meetingSummary(result);
  }

  async getZak(signal?: AbortSignal, expectedUserId?: string): Promise<string> {
    const parent = signal ? AbortSignal.any([signal, this.authController.signal]) : this.authController.signal;
    const result = await withZoomProviderDeadline(parent, (requestSignal) =>
      this.apiRequest<{ token?: string }>('users/me/token?type=zak', requestSignal, {}, undefined, expectedUserId));
    if (!result.token) throw new Error('Zoom did not return a ZAK for the connected account. Check the user:read:zak app scope.');
    return result.token;
  }

  private async authorize(signal: AbortSignal, generation: number): Promise<ZoomAccount> {
    if (!this.publicClientId) throw new Error('Zoom account connection is not configured. Set LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID and rebuild the app.');
    if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this device, so Zoom cannot be connected safely.');
    const { verifier, challenge } = createZoomPkce();
    const state = base64Url(randomBytes(32));
    const { code, redirectUri } = await this.receiveAuthorizationCode(state, challenge, signal);
    signal.throwIfAborted();
    const useConfidentialClient = Boolean(this.confidentialClientId && this.clientSecret);
    const tokenParameters = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      client_id: useConfidentialClient ? this.confidentialClientId : this.publicClientId,
    });
    const tokenHeaders: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    if (useConfidentialClient) {
      const authorization = Buffer.from(`${this.confidentialClientId}:${this.clientSecret}`, 'utf8').toString('base64');
      tokenHeaders.authorization = `Basic ${authorization}`;
    }
    const { tokens, user } = await withZoomProviderDeadline(signal, async (requestSignal) => {
      const response = await this.fetcher(ZOOM_TOKEN, { method: 'POST', headers: tokenHeaders, body: tokenParameters, signal: requestSignal });
      requestSignal.throwIfAborted();
      const body = await this.readJson<{ access_token?: string; refresh_token?: string; expires_in?: number }>(response);
      requestSignal.throwIfAborted();
      if (!response.ok || !body.access_token || !body.refresh_token) throw parseZoomError(body, response.status);
      const tokens: OAuthTokens = { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000 };
      const user = await this.apiRequest<{ id?: string; display_name?: string; first_name?: string; last_name?: string; email?: string }>('users/me', requestSignal, {}, tokens);
      return { tokens, user };
    });
    signal.throwIfAborted();
    if (!user.id) throw new Error('Zoom did not return a user ID for the connected account.');
    const account: ZoomAccount = {
      userId: user.id,
      displayName: user.display_name || [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Zoom account',
      email: user.email ?? '',
    };
    await this.withAuthWrite(async () => {
      await this.saveAuth({ tokens, account }, generation, signal);
      this.assertAuthGeneration(generation);
      this.invalidateAuth();
    });
    signal.throwIfAborted();
    return account;
  }

  private receiveAuthorizationCode(state: string, challenge: string, signal: AbortSignal): Promise<{ code: string; redirectUri: string }> {
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        this.handleOAuthCallback(request, response, state, finish);
      });
      let settled = false;
      function finish(result: { code: string; redirectUri: string } | { error: Error }): void {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        server.close();
        if ('error' in result) reject(result.error);
        else resolve(result);
      }
      function onAbort(): void { finish({ error: signal.reason instanceof Error ? signal.reason : new Error('Zoom sign-in was cancelled.') }); }
      server.on('error', (error) => finish({ error }));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      server.listen(0, '127.0.0.1', () => {
        if (settled) return;
        const address = server.address();
        if (!address || typeof address === 'string') { finish({ error: new Error('Could not open a secure local sign-in callback.') }); return; }
        const redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
        const url = new URL(ZOOM_AUTH);
        url.search = new URLSearchParams({
          client_id: this.oauthClientId(),
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: ZOOM_SCOPES.join(' '),
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
        }).toString();
        try {
          void this.openExternal(url.toString()).catch((error: unknown) => finish({ error: error instanceof Error ? error : new Error('Could not open the system browser for Zoom sign-in.') }));
        } catch (error) {
          finish({ error: error instanceof Error ? error : new Error('Could not open the system browser for Zoom sign-in.') });
        }
      });
    });
  }

  private handleOAuthCallback(
    request: IncomingMessage,
    response: ServerResponse,
    expectedState: string,
    complete: (result: { code: string; redirectUri: string } | { error: Error }) => void,
  ): void {
    const remoteAddress = request.socket.remoteAddress ?? '';
    if (!remoteAddress.includes('127.0.0.1')) { writeOAuthResponse(response, 'Invalid sign-in response.'); return; }
    let callbackUrl: URL;
    try { callbackUrl = new URL(request.url ?? '/', 'http://127.0.0.1'); }
    catch { writeOAuthResponse(response, 'Invalid sign-in response.'); return; }
    if (request.method !== 'GET' || callbackUrl.pathname !== '/oauth2callback') { response.writeHead(404, { 'cache-control': 'no-store' }); response.end('Not found.'); return; }
    const state = callbackUrl.searchParams.get('state') ?? '';
    const code = callbackUrl.searchParams.get('code') ?? '';
    if (!secureEquals(state, expectedState)) {
      writeOAuthResponse(response, 'Sign-in could not be verified. Return to the app and try again.');
      complete({ error: new Error('Zoom sign-in could not be verified. Try connecting again.') });
      return;
    }
    if (callbackUrl.searchParams.has('error')) {
      writeOAuthResponse(response, 'Zoom sign-in was cancelled.');
      complete({ error: new Error('Zoom sign-in was cancelled.') });
      return;
    }
    if (!code) {
      writeOAuthResponse(response, 'No authorization code was returned.');
      complete({ error: new Error('Zoom did not return an authorization code.') });
      return;
    }
    const port = request.socket.localPort;
    if (!port) { writeOAuthResponse(response, 'Invalid sign-in callback.'); complete({ error: new Error('The Zoom sign-in callback was invalid.') }); return; }
    writeOAuthResponse(response, 'Zoom is connected.');
    complete({ code, redirectUri: `http://127.0.0.1:${port}/oauth2callback` });
  }

  private async apiRequest<T>(pathOrUrl: string, signal: AbortSignal, init: RequestInit = {}, suppliedTokens?: OAuthTokens, expectedUserId?: string): Promise<T> {
    const generation = this.authGeneration;
    signal.throwIfAborted();
    const stored = suppliedTokens ? null : await this.getUsableAuth(generation, signal, expectedUserId);
    const tokens = suppliedTokens ?? stored?.tokens;
    if (!tokens) throw new Error('Connect a Zoom account first.');
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${ZOOM_API}/${pathOrUrl}`;
    const send = (accessToken: string) => {
      signal.throwIfAborted();
      this.assertAuthGeneration(generation);
      return this.fetcher(url, { ...init, signal, headers: { ...(init.headers ?? {}), authorization: `Bearer ${accessToken}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    };
    let response = await send(tokens.accessToken);
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (response.status === 401 && stored) {
      const refreshed = await this.refreshTokens(stored, generation, signal);
      response = await send(refreshed.tokens.accessToken);
    }
    const body = await this.readJson<T>(response);
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!response.ok) throw parseZoomError(body, response.status);
    return body;
  }

  private async readJson<T>(response: Response): Promise<T> {
    try { return await response.json() as T; }
    catch { throw new Error(`Zoom returned an invalid response (${response.status}).`); }
  }

  private async getUsableAuth(generation: number, signal: AbortSignal, expectedUserId?: string): Promise<StoredZoomAuth> {
    if (this.disconnectTask) await this.disconnectTask;
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    const stored = await this.loadAuth(signal);
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!stored) throw new Error('Connect a Zoom account first.');
    if (expectedUserId && stored.account.userId !== expectedUserId) throw new Error('The Zoom account changed. Try again.');
    if (stored.tokens.expiresAt > Date.now() + 60_000) return stored;
    return this.refreshTokens(stored, generation, signal);
  }

  private async refreshTokens(current: StoredZoomAuth, generation: number, signal: AbortSignal): Promise<StoredZoomAuth> {
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    const useConfidentialClient = Boolean(this.confidentialClientId && this.clientSecret);
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    const parameters = new URLSearchParams(useConfidentialClient ? {} : { client_id: this.publicClientId });
    parameters.set('refresh_token', current.tokens.refreshToken);
    parameters.set('grant_type', 'refresh_token');
    if (useConfidentialClient) headers.authorization = `Basic ${Buffer.from(`${this.confidentialClientId}:${this.clientSecret}`, 'utf8').toString('base64')}`;
    const response = await this.fetcher(ZOOM_TOKEN, { method: 'POST', headers, body: parameters, signal });
    signal.throwIfAborted();
    const body = await this.readJson<{ access_token?: string; refresh_token?: string; expires_in?: number }>(response);
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!response.ok || !body.access_token) throw parseZoomError(body, response.status);
    const next: OAuthTokens = {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? current.tokens.refreshToken,
      expiresAt: Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000,
    };
    return this.withAuthWrite(async () => {
      signal.throwIfAborted();
      this.assertAuthGeneration(generation);
      const stored = await this.loadAuth(signal);
      signal.throwIfAborted();
      this.assertAuthGeneration(generation);
      if (!stored || stored.account.userId !== current.account.userId) throw new Error('The Zoom account changed. Try again.');
      // A concurrent refresh may already have replaced these credentials.
      if (stored.tokens.accessToken !== current.tokens.accessToken || stored.tokens.refreshToken !== current.tokens.refreshToken) return stored;
      const updated = { tokens: next, account: stored.account };
      await this.saveAuth(updated, generation, signal);
      return updated;
    });
  }

  private oauthClientId(): string {
    return this.confidentialClientId && this.clientSecret ? this.confidentialClientId : this.publicClientId;
  }

  private async loadAuth(signal?: AbortSignal): Promise<StoredZoomAuth | null> {
    signal?.throwIfAborted();
    if (!this.secureStorage.isEncryptionAvailable()) return null;
    try {
      const raw = JSON.parse(await readFile(this.authFile, { encoding: 'utf8', signal })) as StoredZoomAccount;
      signal?.throwIfAborted();
      if (raw.version !== 1 || typeof raw.encrypted !== 'string') return null;
      const value = JSON.parse(this.secureStorage.decryptString(Buffer.from(raw.encrypted, 'base64'))) as StoredZoomAuth;
      if (!value?.tokens?.accessToken || !value.tokens.refreshToken || !Number.isFinite(value.tokens.expiresAt) || !value.account?.userId) return null;
      return value;
    } catch { signal?.throwIfAborted(); return null; }
  }

  private assertAuthGeneration(generation: number): void {
    if (generation !== this.authGeneration) throw new Error('The Zoom account changed. Try again.');
  }

  private invalidateAuth(): void {
    this.authGeneration += 1;
    const previous = this.authController;
    this.authController = new AbortController();
    previous.abort(new Error('The Zoom account changed. Try again.'));
  }

  private withAuthWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.authWrites.then(operation);
    this.authWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  private async saveAuth(value: StoredZoomAuth, generation: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure credential storage became unavailable. Reconnect Zoom after enabling OS secure storage.');
    await mkdir(this.dataDirectory, { recursive: true });
    const temporary = `${this.authFile}.${randomBytes(8).toString('hex')}.tmp`;
    const record: StoredZoomAccount = { version: 1, encrypted: this.secureStorage.encryptString(JSON.stringify(value)).toString('base64') };
    try {
      await writeFile(temporary, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
      signal.throwIfAborted();
      this.assertAuthGeneration(generation);
      await rename(temporary, this.authFile);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }
}
