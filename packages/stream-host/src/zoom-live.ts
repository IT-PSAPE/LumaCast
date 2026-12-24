import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { ZoomAccount, ZoomMeeting, ZoomMeetingDetails, ZoomMeetingSetup, ZoomMeetingUpdate } from '@lumacast/stream-model';
import { EncryptedAuthFile, base64Url, createPkce, completeBrowserSignIn, type OAuthTokens } from './oauth-support';
import type { SignInBrand } from './sign-in-page';
import { electronSecureStorage, type SecureStorage } from './secure-storage';
import { createMeetingBody, readMeetingSetup, remainingOccurrences, updateMeetingBody, type ZoomMeetingResource } from './zoom-meeting-setup';

const ZOOM_AUTH = 'https://zoom.us/oauth/authorize';
const ZOOM_TOKEN = 'https://zoom.us/oauth/token';
const ZOOM_API = 'https://api.zoom.us/v2';
const EDIT_SCOPES = ['meeting:read:meeting', 'meeting:update:meeting'];
const ZOOM_SCOPES = ['meeting:read:list_meetings', 'meeting:write:meeting', ...EDIT_SCOPES, 'user:read:user', 'user:read:zak'];
const MEETING_ID = /^\d{9,15}$/;
const MAX_OAUTH_WAIT_MS = 5 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 20_000;

interface StoredZoomAuth { tokens: OAuthTokens; account: ZoomAccount; }
interface ZoomApiError { code?: number; message?: string; }

/** Carries the status so a caller can say what a refusal means for the thing it asked. */
class ZoomRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function parseZoomError(value: unknown, status: number): Error {
  const body = value && typeof value === 'object' ? value as ZoomApiError : {};
  if (status === 401 || body.code === 124) return new ZoomRequestError('Zoom denied access. Reconnect the account and confirm the app has the required meeting scopes.', status);
  if (status === 403) return new ZoomRequestError('Zoom denied this request. Check the account plan, app scopes, and Meeting SDK app review status.', status);
  return new ZoomRequestError(typeof body.message === 'string' ? `Zoom request failed: ${body.message.slice(0, 180)}` : `Zoom request failed (${status}).`, status);
}

/** Only a Zoom address is worth copying for people to open. */
function joinUrl(value: unknown): string {
  try {
    const url = new URL(typeof value === 'string' ? value : '');
    return url.protocol === 'https:' && /(^|\.)(zoom\.us|zoomgov\.com|zoom\.com)$/.test(url.hostname) ? url.toString() : '';
  } catch { return ''; }
}

/** Zoom lists a repeating meeting once per date under the same ID. The nearest one stands for it. */
function nearestOfEach(meetings: ZoomMeeting[]): ZoomMeeting[] {
  const byId = new Map<string, ZoomMeeting>();
  for (const meeting of meetings) {
    const known = byId.get(meeting.id);
    if (!known || Date.parse(meeting.startTime) < Date.parse(known.startTime)) byId.set(meeting.id, meeting);
  }
  return [...byId.values()];
}

function meetingSummary(resource: ZoomMeetingResource): ZoomMeeting {
  if (resource.id === undefined || resource.id === null) throw new Error('Zoom returned a meeting without an ID.');
  return {
    id: String(resource.id),
    topic: resource.topic ?? 'Untitled meeting',
    startTime: resource.start_time ?? '',
    durationMinutes: typeof resource.duration === 'number' ? resource.duration : 0,
    status: resource.status ?? 'scheduled',
    joinUrl: joinUrl(resource.join_url),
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
  private readonly authStore: EncryptedAuthFile<StoredZoomAuth>;
  private connectTask: Promise<ZoomAccount> | null = null;
  private connectController: AbortController | null = null;
  private disconnectTask: Promise<void> | null = null;
  private authGeneration = 0;
  private authController = new AbortController();
  private authWrites: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    private readonly publicClientId: string,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly fetcher: typeof fetch = fetch,
    private readonly secureStorage: SecureStorage = electronSecureStorage,
    private readonly confidentialClientId = '',
    private readonly clientSecret = '',
    private readonly brand: SignInBrand = {},
  ) {
    this.authStore = new EncryptedAuthFile(dataDirectory, path.join(dataDirectory, 'zoom-auth.json'), secureStorage, (value) => Boolean(value.account?.userId), 'Zoom');
  }

  async getAccount(signal?: AbortSignal): Promise<ZoomAccount | null> {
    if (this.disconnectTask) return null;
    const generation = this.authGeneration;
    const stored = await this.authStore.load(signal);
    signal?.throwIfAborted();
    if (!stored || generation !== this.authGeneration) return null;
    return { ...stored.account, canEditMeetings: stored.account.canEditMeetings === true };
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
    const task = this.withAuthWrite(() => this.authStore.remove()).finally(() => {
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
      return nearestOfEach(meetings);
    });
  }

  async createMeeting(setup: ZoomMeetingSetup): Promise<ZoomMeeting> {
    const body = createMeetingBody(setup);
    const created = await this.meetingRequest(() => withZoomProviderDeadline(this.authController.signal, (signal) =>
      this.apiRequest<ZoomMeetingResource>('users/me/meetings', signal, { method: 'POST', body: JSON.stringify(body) })));
    return meetingSummary({ ...created, start_time: created.start_time ?? created.occurrences?.[0]?.start_time });
  }

  /** A meeting as Zoom has it now. A repeating one also says what its next date alone is set to. */
  async getMeeting(meetingId: string): Promise<ZoomMeetingDetails> {
    if (!MEETING_ID.test(meetingId)) throw new Error('Select a valid scheduled Zoom meeting.');
    return this.meetingRequest(() => withZoomProviderDeadline(this.authController.signal, async (signal) => {
      const meeting = await this.apiRequest<ZoomMeetingResource>(`meetings/${meetingId}`, signal);
      const remaining = meeting.type === 8 ? remainingOccurrences(meeting) : [];
      const next = remaining[0];
      const setup = readMeetingSetup(meeting, next && { start_time: next.start_time });
      if (!next) return { setup, series: null };
      const occurrenceId = String(next.occurrence_id);
      const occurrence = await this.apiRequest<ZoomMeetingResource>(`meetings/${meetingId}?${new URLSearchParams({ occurrence_id: occurrenceId })}`, signal);
      return {
        // Dates that have passed are gone, so a series counts from its next one.
        setup: { ...setup, endCount: setup.ends === 'count' ? Math.min(setup.endCount, remaining.length) : setup.endCount },
        series: { occurrenceId, count: remaining.length, next: readMeetingSetup({ ...meeting, ...occurrence, recurrence: meeting.recurrence, type: 8 }, next) },
      };
    }));
  }

  async updateMeeting(meetingId: string, update: ZoomMeetingUpdate): Promise<void> {
    if (!MEETING_ID.test(meetingId)) throw new Error('Select a valid scheduled Zoom meeting.');
    const body = updateMeetingBody(update);
    if (!body) return;
    const query = update.occurrenceId === null ? '' : `?${new URLSearchParams({ occurrence_id: update.occurrenceId })}`;
    await this.meetingRequest(() => withZoomProviderDeadline(this.authController.signal, (signal) =>
      this.apiRequest(`meetings/${meetingId}${query}`, signal, { method: 'PATCH', body: JSON.stringify(body) })));
  }

  private async meetingRequest<T>(request: () => Promise<T>): Promise<T> {
    try { return await request(); }
    catch (error) {
      if (error instanceof ZoomRequestError && error.status === 403) throw new Error('This Zoom account is not allowed to schedule meetings. Ask the person who manages it.', { cause: error });
      throw error;
    }
  }

  async getZak(signal?: AbortSignal, expectedUserId?: string): Promise<string> {
    const parent = signal ? AbortSignal.any([signal, this.authController.signal]) : this.authController.signal;
    const result = await withZoomProviderDeadline(parent, (requestSignal) =>
      this.apiRequest<{ token?: string }>('users/me/zak', requestSignal, {}, undefined, expectedUserId));
    if (!result.token) throw new Error('Zoom did not return a ZAK for the connected account. Check the user:read:zak app scope.');
    return result.token;
  }

  private async authorize(signal: AbortSignal, generation: number): Promise<ZoomAccount> {
    if (!this.publicClientId) throw new Error('Zoom account connection is not configured. Set LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID and rebuild the app.');
    if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this device, so Zoom cannot be connected safely.');
    const { verifier, challenge } = createPkce();
    const state = base64Url(randomBytes(32));
    return completeBrowserSignIn({
      provider: 'Zoom',
      brand: this.brand,
      state,
      signal,
      openExternal: this.openExternal,
      authorizationUrl: (redirectUri) => {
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
        return url.toString();
      },
    }, (code, redirectUri) => abortableZoomOperation(this.connectAccount(code, redirectUri, verifier, signal, generation), signal));
  }

  private async connectAccount(code: string, redirectUri: string, verifier: string, signal: AbortSignal, generation: number): Promise<ZoomAccount> {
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
    const { tokens, user, canEditMeetings } = await withZoomProviderDeadline(signal, async (requestSignal) => {
      const response = await this.fetcher(ZOOM_TOKEN, { method: 'POST', headers: tokenHeaders, body: tokenParameters, signal: requestSignal });
      requestSignal.throwIfAborted();
      const body = await this.readJson<{ access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }>(response);
      requestSignal.throwIfAborted();
      if (!response.ok || typeof body?.access_token !== 'string' || !body.access_token.trim()
        || typeof body.refresh_token !== 'string' || !body.refresh_token.trim()
        || (body.expires_in !== undefined && (!Number.isFinite(body.expires_in) || body.expires_in <= 0))) throw parseZoomError(body, response.status);
      const tokens: OAuthTokens = { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000 };
      const user = await this.apiRequest<{ id?: string; display_name?: string; first_name?: string; last_name?: string; email?: string }>('users/me', requestSignal, {}, tokens);
      // Zoom leaves out the scope when it granted all of them.
      const granted = typeof body.scope === 'string' ? body.scope.split(/[\s,]+/) : EDIT_SCOPES;
      return { tokens, user, canEditMeetings: EDIT_SCOPES.every((scope) => granted.includes(scope)) };
    });
    signal.throwIfAborted();
    if (typeof user?.id !== 'string' || !user.id.trim()) throw new Error('Zoom did not return a user ID for the connected account.');
    const account: ZoomAccount = {
      userId: user.id,
      displayName: user.display_name || [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Zoom account',
      email: user.email ?? '',
      canEditMeetings,
    };
    await this.withAuthWrite(async () => {
      await this.saveAuth({ tokens, account }, generation, signal);
      this.assertAuthGeneration(generation);
      this.invalidateAuth();
    });
    signal.throwIfAborted();
    return account;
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
    if (response.status === 204) return undefined as T;
    try { return await response.json() as T; }
    catch { throw new Error(`Zoom returned an invalid response (${response.status}).`); }
  }

  private async getUsableAuth(generation: number, signal: AbortSignal, expectedUserId?: string): Promise<StoredZoomAuth> {
    if (this.disconnectTask) await this.disconnectTask;
    signal.throwIfAborted();
    this.assertAuthGeneration(generation);
    const stored = await this.authStore.load(signal);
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
      const stored = await this.authStore.load(signal);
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

  private saveAuth(value: StoredZoomAuth, generation: number, signal: AbortSignal): Promise<void> {
    return this.authStore.save(value, () => {
      signal.throwIfAborted();
      this.assertAuthGeneration(generation);
    });
  }
}
