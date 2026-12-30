import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { youtubeStreamProfile, youtubeStreamSettings, type StreamOutputSettings, type YouTubeAccount, type YouTubeBroadcast, type YouTubeLiveDetails, type YouTubeLiveNotice, type YouTubeStreamDetails, type YouTubeStreamDraft, type YouTubeStreamOptions, type YouTubeStreamPart } from '@lumacast/stream-model';
import type { StreamOutput } from './stream-output';
import { EncryptedAuthFile, base64Url, createPkce, completeBrowserSignIn, type OAuthTokens } from './oauth-support';
import type { SignInBrand } from './sign-in-page';
import { electronSecureStorage, type SecureStorage } from './secure-storage';
import { createBroadcastBody, hasStarted, readPrivacy, readStreamDraft, updateBroadcastBody, updateVideoBody, type YouTubeBroadcastResource, type YouTubeVideoDetailsResource } from './youtube-stream-setup';
import type { YouTubeThumbnailStore } from './youtube-thumbnails';

const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_THUMBNAIL_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';
const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const MAX_OAUTH_WAIT_MS = 5 * 60 * 1000;
const START_TIMEOUT_MS = 30_000;
const COMPLETION_TIMEOUT_MS = 8_000;
/** YouTube is asked often while an answer is likely, then less: three minutes in all, half a minute for one that starts itself. */
const EAGER_ATTEMPTS = 40;
const MONITOR_ATTEMPTS = 147;
const SELF_START_ATTEMPTS = 47;
const monitorInterval = (attempt: number): number => attempt < EAGER_ATTEMPTS ? 500 : 1500;
/** Every request counts towards the daily limit all copies of LumaCast share, a transition as much as fifty others. */
const transitionInterval = (count: number): number => Math.min(5000, 1500 * count);
const OUTAGE_CHECK_INTERVAL_MS = 10_000;
const GONE_CHECK_INTERVAL_MS = 3000;
const SETUP_TIMEOUT_MS = 30_000;
const DETAILS_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const BROADCAST_ID = /^[A-Za-z0-9_-]{6,128}$/;
const BROADCAST_PARTS = 'id,snippet,status,contentDetails';

interface StoredYouTubeAuth {
  tokens: OAuthTokens;
  account: YouTubeAccount;
}

interface YouTubeApiErrorBody {
  error?: { message?: string; errors?: Array<{ reason?: string }> };
}

interface YouTubeStreamResource {
  id?: string;
  status?: {
    streamStatus?: string;
    healthStatus?: {
      status?: string;
      configurationIssues?: Array<{
        type?: string;
        reason?: string;
        severity?: string;
        description?: string;
      }>;
    };
  };
  cdn?: { frameRate?: string; resolution?: string; ingestionInfo?: { rtmpsIngestionAddress?: string; streamName?: string } };
}

interface YouTubeVideoResource {
  id?: string;
  snippet?: { title?: string };
  statistics?: { viewCount?: string | number };
  liveStreamingDetails?: { concurrentViewers?: string | number };
  status?: { uploadStatus?: string; failureReason?: string; rejectionReason?: string };
}

function optionalText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : null;
}

function apiCount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
  const count = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function liveHealth(value: unknown): YouTubeLiveDetails['health'] {
  if (value === 'good') return 'excellent';
  if (value === 'ok') return 'warning';
  if (value === 'bad') return 'error';
  return 'waiting';
}

function displayIssueType(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase());
}

function streamHealthNotices(stream: YouTubeStreamResource | undefined): YouTubeLiveNotice[] {
  const issues = stream?.status?.healthStatus?.configurationIssues ?? [];
  const notices: YouTubeLiveNotice[] = [];
  for (const issue of issues) {
    if (issue.severity !== 'info' && issue.severity !== 'warning' && issue.severity !== 'error') continue;
    const type = optionalText(issue.type, 100);
    const description = optionalText(issue.description, 1000) ?? optionalText(issue.reason, 180);
    if (!type || !description) continue;
    notices.push({ severity: issue.severity, title: optionalText(issue.reason, 180) ?? displayIssueType(type), description, type });
  }
  return notices;
}

function videoStatusNotice(video: YouTubeVideoResource | undefined): YouTubeLiveNotice | null {
  const status = video?.status;
  if (!status) return null;
  if (status.uploadStatus === 'rejected') {
    const reason = optionalText(status.rejectionReason, 100);
    return {
      severity: 'error',
      title: 'Video rejected',
      description: reason ? `YouTube rejected this video for ${displayIssueType(reason).toLowerCase()}.` : 'YouTube rejected this video.',
      type: `rejected${reason ? `:${reason}` : ''}`,
    };
  }
  if (status.uploadStatus === 'failed') {
    const reason = optionalText(status.failureReason, 100);
    return {
      severity: 'error',
      title: 'Video upload failed',
      description: reason ? `YouTube reported a video upload failure: ${displayIssueType(reason).toLowerCase()}.` : 'YouTube reported a video upload failure.',
      type: `failed${reason ? `:${reason}` : ''}`,
    };
  }
  return null;
}

function emptyLiveDetails(): YouTubeLiveDetails {
  return { title: null, currentViewers: null, viewCount: null, health: 'waiting', notices: [] };
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

// Google's token endpoint returns string errors, unlike the YouTube Data API.
// Never echo the provider's free-form description, which can contain credentials.
function googleTokenError(body: GoogleTokenResponse | null, status: number, phase: 'exchange' | 'refresh'): Error {
  const reason = body?.error;
  let detail: string;
  if (reason === 'invalid_request' && /client_secret is missing/i.test(body?.error_description ?? '')) {
    detail = 'missing client secret';
  } else if (reason === 'invalid_client' || reason === 'unauthorized_client' || reason === 'invalid_grant'
    || reason === 'invalid_request' || reason === 'redirect_uri_mismatch' || reason === 'access_denied') {
    detail = reason;
  } else if (status === 200 && body?.access_token) {
    detail = 'missing refresh token';
  } else {
    detail = 'unexpected response';
  }
  const message = `Google token ${phase} failed (${status}, ${detail}).`;
  return status >= 500 ? new YouTubeRequestError(message, status, '') : new Error(message);
}

/** Refusals that pass by themselves, for example while YouTube still prepares the stream. */
const PASSING_REASONS = new Set(['errorStreamInactive', 'invalidTransition', 'errorExecutingTransition', 'backendError', 'internalError', 'rateLimitExceeded', 'userRequestsExceedRateLimit']);

class YouTubeRequestError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string) { super(message); }

  /** Whether the same request can work a moment later. */
  get passing(): boolean { return this.status >= 500 || this.status === 429 || PASSING_REASONS.has(this.reason); }
}

function parseApiError(body: unknown, status: number): YouTubeRequestError {
  const apiError = body && typeof body === 'object' ? (body as YouTubeApiErrorBody).error : undefined;
  const reason = apiError?.errors?.[0]?.reason ?? '';
  const failure = (message: string) => new YouTubeRequestError(message, status, reason);
  switch (reason) {
    case 'liveStreamingNotEnabled':
    case 'livePermissionBlocked':
      return failure('This YouTube channel is not enabled for live streaming. Check channel eligibility in YouTube Studio.');
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
      return failure('LumaCast has reached its daily YouTube limit. Try again tomorrow, or stream with a stream key.');
    case 'concurrentBroadcastsExceedLimit':
    case 'sharedIngestionBroadcastsExceedLimit':
      return failure('This channel already has as many live streams as YouTube allows. End one in YouTube Studio, then try again.');
    case 'errorStreamInactive':
      return failure('YouTube has not received video yet. Check the encoder connection, then try again.');
  }
  // Only these say something about the account. YouTube also answers 403 when a stream is in the wrong state.
  if (status === 401 || (status === 403 && (!reason || /^(?:forbidden|insufficient\w*|authError|accessNotConfigured|channelClosed|channelSuspended)$/.test(reason)))) {
    return failure('YouTube denied access. Reconnect the account or check its live streaming eligibility.');
  }
  const text = typeof apiError?.message === 'string' ? apiError.message.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 180) : '';
  return failure(`YouTube refused the request: ${text || reason || status}`);
}

/** Whether it is over, which YouTube never takes back. */
function isOver(state: string | undefined): boolean {
  return state === 'complete' || state === 'revoked';
}

function ignoreRedundantTransition(error: unknown): void {
  if (!(error instanceof YouTubeRequestError) || error.reason !== 'redundantTransition') throw error;
}

function broadcastSummary(resource: YouTubeBroadcastResource): YouTubeBroadcast {
  const id = resource.id;
  if (!id) throw new Error('YouTube returned a stream without an ID.');
  const thumbnails = resource.snippet?.thumbnails;
  return {
    id,
    title: resource.snippet?.title ?? 'Untitled stream',
    description: resource.snippet?.description ?? '',
    scheduledStartTime: resource.snippet?.scheduledStartTime ?? '',
    status: resource.status?.lifeCycleStatus ?? 'created',
    privacy: readPrivacy(resource.status?.privacyStatus),
    thumbnailUrl: thumbnails?.high?.url ?? thumbnails?.medium?.url ?? thumbnails?.default?.url ?? '',
  };
}

function buildIngestDestination(address: string, streamName: string): string {
  let url: URL | null = null;
  try { url = new URL(address); } catch { /* Refused below. */ }
  // YouTube may leave out the port, which is always 443.
  if (!url || url.protocol !== 'rtmps:' || (url.port && url.port !== '443') || !url.hostname.toLowerCase().endsWith('.youtube.com')) {
    throw new Error(`LumaCast cannot stream to the address YouTube gave: ${address.slice(0, 120)}`);
  }
  if (/[\u0000-\u001f\u007f/#?]/.test(streamName)) throw new Error('LumaCast cannot use the stream key YouTube gave.');
  url.port = '443';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${encodeURIComponent(streamName)}`;
  return url.toString();
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const timeout = setTimeout(finish, milliseconds);
    function finish(): void {
      clearTimeout(timeout);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

// Some injected transports and filesystem operations do not observe an abort.
// Settle the caller promptly while still observing the underlying promise.
function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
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

export class YouTubeLiveService {
  private readonly authStore: EncryptedAuthFile<StoredYouTubeAuth>;
  private readonly transitionMonitors = new Map<string, AbortController>();
  private readonly broadcastsByOutput = new Map<string, string>();
  /** Broadcasts that are over. YouTube's list can lag behind, and the host may learn it before anyone asks. */
  private readonly endedBroadcasts = new Set<string>();
  /** The last output and its broadcast, kept after it stopped: the renderer asks to stop what the host already ended. */
  private last: { outputId: string; broadcastId: string } | null = null;
  /** Outputs whose stream has been seen live since they started. */
  private readonly live = new Set<string>();
  /** Outputs connected to YouTube. */
  private readonly connected = new Set<string>();
  /** Outputs that took up a stream that was live already. Until they send to it themselves, it is not theirs to end. */
  private readonly joining = new Set<string>();
  /** Outputs that wait for the start time, with what ends the wait and what tells of it. */
  private readonly waiting = new Map<string, { end: () => void; report: () => void }>();
  private readonly broadcastWatches = new Map<string, AbortController>();
  private readonly transitionAttempts = new Set<string>();
  private readonly pendingStarts = new Set<AbortController>();
  private readonly stoppingByOutput = new Map<string, Promise<boolean>>();
  private readonly failedStops = new Set<string>();
  private connectTask: Promise<YouTubeAccount> | null = null;
  private connectController: AbortController | null = null;
  private disconnectTask: Promise<void> | null = null;
  private authGeneration = 0;
  private authWrites: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    private readonly output: StreamOutput,
    private readonly clientId: string,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly fetcher: typeof fetch = fetch,
    private readonly secureStorage: SecureStorage = electronSecureStorage,
    private readonly options: SignInBrand & { clientSecret?: string; tokenEndpoint?: string } = {},
    private readonly thumbnails?: YouTubeThumbnailStore,
  ) {
    this.authStore = new EncryptedAuthFile(dataDirectory, path.join(dataDirectory, 'youtube-auth.json'), secureStorage, (value) => Boolean(value.account?.channelId), 'YouTube');
  }

  async getAccount(): Promise<YouTubeAccount | null> {
    if (this.disconnectTask) return null;
    const generation = this.authGeneration;
    const stored = await this.authStore.load();
    return generation === this.authGeneration ? stored?.account ?? null : null;
  }

  connect(): Promise<YouTubeAccount> {
    if (this.connectTask) return this.connectTask;
    const generation = ++this.authGeneration;
    const controller = new AbortController();
    this.connectController = controller;
    const timeout = setTimeout(() => controller.abort(new Error('YouTube sign-in timed out. Try connecting again.')), MAX_OAUTH_WAIT_MS);
    const authorization = this.disconnectTask
      ? this.disconnectTask.then(() => {
        controller.signal.throwIfAborted();
        return this.authorize(controller.signal, generation);
      })
      : this.authorize(controller.signal, generation);
    const task = abortable(authorization, controller.signal).finally(() => {
      clearTimeout(timeout);
      if (this.connectTask === task) {
        this.connectTask = null;
        this.connectController = null;
      }
    });
    this.connectTask = task;
    return task;
  }

  disconnect(): Promise<void> {
    if (this.connectController) {
      this.connectController.abort(new Error('YouTube sign-in was cancelled.'));
      this.connectController = null;
      this.connectTask = null;
      this.authGeneration += 1;
    }
    if (this.disconnectTask) return this.disconnectTask;
    this.authGeneration += 1;
    const task = this.finishDisconnect().finally(() => {
      if (this.disconnectTask === task) this.disconnectTask = null;
    });
    this.disconnectTask = task;
    return task;
  }

  private async finishDisconnect(): Promise<void> {
    const stored = await this.withAuthWrite(async () => {
      const current = await this.authStore.load();
      await this.authStore.remove();
      return current;
    });
    if (!stored) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), COMPLETION_TIMEOUT_MS);
    try {
      await abortable(this.fetcher(GOOGLE_REVOKE, {
        method: 'POST', signal: controller.signal,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: stored.tokens.refreshToken }),
      }), controller.signal);
    } catch { /* Local credentials are already removed. */ }
    finally { clearTimeout(timeout); }
  }

  /** The streams that can be sent to: the ones to come, and one still open, which can be taken up again after a crash. */
  async listBroadcasts(): Promise<YouTubeBroadcast[]> {
    // One after the other, so that an expired sign-in is renewed once.
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    const active = await this.listBroadcastsBy('active', signal);
    const upcoming = await this.listBroadcastsBy('upcoming', signal);
    return [...active, ...upcoming.filter(({ id }) => !active.some((broadcast) => broadcast.id === id))]
      .filter(({ id, status }) => !isOver(status) && !this.endedBroadcasts.has(id));
  }

  private async listBroadcastsBy(broadcastStatus: 'active' | 'upcoming', signal: AbortSignal): Promise<YouTubeBroadcast[]> {
    const generation = this.authGeneration;
    const broadcasts: YouTubeBroadcast[] = [];
    let pageToken = '';
    const seenPageTokens = new Set<string>();
    while (true) {
      const params = new URLSearchParams({ part: 'id,snippet,status,contentDetails', broadcastStatus, broadcastType: 'all', maxResults: '50' });
      if (pageToken) params.set('pageToken', pageToken);
      const result = await this.apiRequest<{ items?: YouTubeBroadcastResource[]; nextPageToken?: string }>(`liveBroadcasts?${params}`, { signal });
      this.assertAuthGeneration(generation);
      broadcasts.push(...(result.items ?? []).map(broadcastSummary));
      const nextPageToken = result.nextPageToken ?? '';
      if (!nextPageToken) break;
      if (seenPageTokens.has(nextPageToken)) throw new Error('YouTube returned a repeated stream page token.');
      seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    }
    return broadcasts;
  }

  async getLiveDetails(broadcastIdValue: unknown): Promise<YouTubeLiveDetails> {
    if (typeof broadcastIdValue !== 'string' || !BROADCAST_ID.test(broadcastIdValue)) throw new Error('Select a valid YouTube stream.');
    const generation = this.authGeneration;
    const broadcastId = broadcastIdValue;
    // Without a limit a connection that went silent keeps the viewers and health on screen from ever changing again.
    const signal = AbortSignal.timeout(DETAILS_TIMEOUT_MS);
    const broadcastParams = new URLSearchParams({ id: broadcastId, part: 'id,snippet,status,contentDetails' });
    const broadcastResponse = await this.apiRequest<{ items?: YouTubeBroadcastResource[] }>(`liveBroadcasts?${broadcastParams}`, { signal });
    this.assertAuthGeneration(generation);
    const broadcast = broadcastResponse.items?.find((item) => item.id === broadcastId);
    // Somebody can end it in YouTube Studio, which leaves this output sending to nobody.
    for (const [outputId, outputBroadcastId] of this.broadcastsByOutput) {
      if (outputBroadcastId !== broadcastId) continue;
      if (isOver(broadcast?.status?.lifeCycleStatus)) this.endedByYouTube(outputId, broadcastId);
      else if (!broadcast && this.live.has(outputId) && !this.broadcastWatches.has(outputId)) this.watchBroadcast(outputId, broadcastId, false);
    }
    if (!broadcast) return emptyLiveDetails();

    const videoParams = new URLSearchParams({ id: broadcastId, part: 'id,snippet,statistics,liveStreamingDetails,status' });
    const streamId = broadcast.contentDetails?.boundStreamId;
    const [videoResponse, streamResponse] = await Promise.all([
      this.apiRequest<{ items?: YouTubeVideoResource[] }>(`videos?${videoParams}`, { signal }),
      streamId
        ? this.apiRequest<{ items?: YouTubeStreamResource[] }>(`liveStreams?${new URLSearchParams({ id: streamId, part: 'id,status' })}`, { signal })
        : Promise.resolve(undefined),
    ]);
    this.assertAuthGeneration(generation);
    const video = videoResponse.items?.find((item) => item.id === broadcastId);
    const stream = streamId ? streamResponse?.items?.find((item) => item.id === streamId) : undefined;
    const notices = streamHealthNotices(stream);
    const statusNotice = videoStatusNotice(video);
    if (statusNotice) notices.push(statusNotice);

    return {
      title: optionalText(video?.snippet?.title, 300) ?? optionalText(broadcast.snippet?.title, 300),
      currentViewers: apiCount(video?.liveStreamingDetails?.concurrentViewers),
      viewCount: apiCount(video?.statistics?.viewCount),
      health: liveHealth(stream?.status?.healthStatus?.status),
      notices,
    };
  }

  /** The categories for the channel's country, and its playlists. */
  async getStreamOptions(): Promise<YouTubeStreamOptions> {
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    const channels = await this.apiRequest<{ items?: Array<{ snippet?: { country?: string } }> }>('channels?part=snippet&mine=true', { signal });
    const region = channels.items?.[0]?.snippet?.country ?? new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).region ?? 'US';
    const [categories, playlists] = await Promise.all([
      this.apiRequest<{ items?: Array<{ id?: string; snippet?: { title?: string; assignable?: boolean } }> }>(
        `videoCategories?${new URLSearchParams({ part: 'snippet', regionCode: region })}`, { signal }),
      this.listPlaylists(signal),
    ]);
    return {
      categories: (categories.items ?? []).flatMap(({ id, snippet }) => id && snippet?.title && snippet.assignable ? [{ id, title: snippet.title }] : []),
      playlists,
    };
  }

  private async listPlaylists(signal: AbortSignal): Promise<YouTubeStreamOptions['playlists']> {
    const playlists: YouTubeStreamOptions['playlists'] = [];
    let pageToken = '';
    // Ten pages is 500 playlists, more than a list to pick from can use.
    for (let page = 0; page < 10; page += 1) {
      const params = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: '50', ...(pageToken ? { pageToken } : {}) });
      const result = await this.apiRequest<{ items?: Array<{ id?: string; snippet?: { title?: string } }>; nextPageToken?: string }>(`playlists?${params}`, { signal });
      playlists.push(...(result.items ?? []).flatMap(({ id, snippet }) => id && snippet?.title ? [{ id, title: snippet.title }] : []));
      pageToken = result.nextPageToken ?? '';
      if (!pageToken) break;
    }
    return playlists;
  }

  async createBroadcast(draft: YouTubeStreamDraft): Promise<YouTubeBroadcast> {
    const body = createBroadcastBody(draft);
    return broadcastSummary(await this.apiRequest<YouTubeBroadcastResource>(
      `liveBroadcasts?part=${BROADCAST_PARTS}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(SETUP_TIMEOUT_MS) },
    ));
  }

  /** Each part stands alone, so one refusal does not stop the others. Every part can be applied again safely. */
  async applyStreamParts(broadcastIdValue: unknown, draft: YouTubeStreamDraft, parts: readonly YouTubeStreamPart[], previousPlaylistId = ''): Promise<YouTubeStreamPart[]> {
    const broadcastId = this.requireBroadcastId(broadcastIdValue);
    const failed: YouTubeStreamPart[] = [];
    for (const part of parts) {
      try {
        if (part === 'details') await this.applyVideoDetails(broadcastId, draft);
        else if (part === 'thumbnail') await this.uploadThumbnail(broadcastId, draft.thumbnailId);
        else await this.moveToPlaylist(broadcastId, draft.playlistId, previousPlaylistId);
      } catch (error) {
        console.warn(`YouTube did not set the stream's ${part}.`, error instanceof Error ? error.message : '');
        failed.push(part);
      }
    }
    return failed;
  }

  async getStream(broadcastIdValue: unknown, playlistId: string): Promise<YouTubeStreamDetails> {
    const broadcastId = this.requireBroadcastId(broadcastIdValue);
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    const [broadcast, video, playlistItem] = await Promise.all([
      this.readBroadcast(broadcastId, signal),
      this.readVideoDetails(broadcastId, signal),
      // A playlist deleted since is no reason to refuse the edit.
      playlistId ? this.findPlaylistItem(playlistId, broadcastId, signal).catch(() => null) : null,
    ]);
    return {
      draft: readStreamDraft(broadcast, video, playlistItem ? playlistId : ''),
      started: hasStarted(broadcast),
      thumbnailUrl: broadcastSummary(broadcast).thumbnailUrl,
    };
  }

  async updateBroadcast(broadcastIdValue: unknown, draft: YouTubeStreamDraft): Promise<YouTubeBroadcast> {
    const broadcastId = this.requireBroadcastId(broadcastIdValue);
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    // YouTube is asked again rather than trusting what the dialog opened with: the stream may have gone live since.
    const body = updateBroadcastBody(await this.readBroadcast(broadcastId, signal), draft);
    return broadcastSummary(await this.apiRequest<YouTubeBroadcastResource>(
      `liveBroadcasts?part=${BROADCAST_PARTS}`, { method: 'PUT', body: JSON.stringify(body), signal },
    ));
  }

  private requireBroadcastId(value: unknown): string {
    if (typeof value !== 'string' || !BROADCAST_ID.test(value)) throw new Error('Select a valid YouTube stream.');
    return value;
  }

  private async readBroadcast(broadcastId: string, signal: AbortSignal): Promise<YouTubeBroadcastResource> {
    const result = await this.apiRequest<{ items?: YouTubeBroadcastResource[] }>(`liveBroadcasts?${new URLSearchParams({ id: broadcastId, part: BROADCAST_PARTS })}`, { signal });
    const broadcast = result.items?.[0];
    if (!broadcast) throw new Error('The selected YouTube stream could not be found. Refresh the stream list.');
    return broadcast;
  }

  private async readVideoDetails(broadcastId: string, signal: AbortSignal): Promise<YouTubeVideoDetailsResource | undefined> {
    const params = new URLSearchParams({ id: broadcastId, part: 'id,snippet,status,paidProductPlacementDetails' });
    return (await this.apiRequest<{ items?: YouTubeVideoDetailsResource[] }>(`videos?${params}`, { signal })).items?.[0];
  }

  private async applyVideoDetails(broadcastId: string, draft: YouTubeStreamDraft): Promise<void> {
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    const current = await this.readVideoDetails(broadcastId, signal);
    if (!current) throw new Error('YouTube has not created the video yet.');
    const body = updateVideoBody(current, draft);
    if (body) await this.apiRequest('videos?part=snippet,status,paidProductPlacementDetails', { method: 'PUT', body: JSON.stringify(body), signal });
  }

  private async uploadThumbnail(broadcastId: string, thumbnailId: string): Promise<void> {
    const thumbnail = await this.thumbnails?.get(thumbnailId);
    if (!thumbnail) throw new Error('The thumbnail is no longer available.');
    await this.apiRequest(`${YOUTUBE_THUMBNAIL_UPLOAD}?${new URLSearchParams({ videoId: broadcastId, uploadType: 'media' })}`, {
      method: 'POST',
      headers: { 'content-type': thumbnail.mimeType },
      body: new Uint8Array(thumbnail.bytes),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    // The upload worked; losing next week's copy is not a failure of this stream.
    await this.thumbnails?.remember(thumbnail).catch(() => undefined);
  }

  private async findPlaylistItem(playlistId: string, broadcastId: string, signal: AbortSignal): Promise<string | null> {
    const params = new URLSearchParams({ part: 'id', playlistId, videoId: broadcastId });
    return (await this.apiRequest<{ items?: Array<{ id?: string }> }>(`playlistItems?${params}`, { signal })).items?.[0]?.id ?? null;
  }

  private async moveToPlaylist(broadcastId: string, playlistId: string, previousPlaylistId: string): Promise<void> {
    const signal = AbortSignal.timeout(SETUP_TIMEOUT_MS);
    if (playlistId && !(await this.findPlaylistItem(playlistId, broadcastId, signal))) {
      await this.apiRequest('playlistItems?part=snippet', {
        method: 'POST', signal,
        body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId: broadcastId } } }),
      });
    }
    if (!previousPlaylistId || previousPlaylistId === playlistId) return;
    const previous = await this.findPlaylistItem(previousPlaylistId, broadcastId, signal);
    if (previous) await this.apiRequest(`playlistItems?${new URLSearchParams({ id: previous })}`, { method: 'DELETE', signal });
  }

  async startBroadcast(broadcastIdValue: unknown, settings: StreamOutputSettings): Promise<string> {
    if (typeof broadcastIdValue !== 'string' || !BROADCAST_ID.test(broadcastIdValue)) throw new Error('Select a valid YouTube stream.');
    if (this.pendingStarts.size || [...this.broadcastsByOutput.keys()].some((id) => !this.failedStops.has(id) || this.stoppingByOutput.has(id))) {
      throw new Error('A YouTube stream is already active or still stopping.');
    }
    const controller = new AbortController();
    this.pendingStarts.add(controller);
    const timeout = setTimeout(() => controller.abort(new Error('YouTube stream start timed out. Try again.')), START_TIMEOUT_MS);
    try {
      return await abortable(this.prepareBroadcast(broadcastIdValue, settings, controller.signal), controller.signal);
    } finally {
      clearTimeout(timeout);
      this.pendingStarts.delete(controller);
    }
  }

  private async prepareBroadcast(broadcastId: string, settings: StreamOutputSettings, signal: AbortSignal): Promise<string> {
    // Retry any failed completion before starting another broadcast.
    for (const id of this.failedStops) {
      await this.stopStreaming(id);
      signal.throwIfAborted();
    }
    const broadcastResponse = await this.apiRequest<{ items?: YouTubeBroadcastResource[] }>(`liveBroadcasts?${new URLSearchParams({ id: broadcastId, part: 'id,snippet,status,contentDetails' })}`, { signal });
    signal.throwIfAborted();
    const broadcast = broadcastResponse.items?.[0];
    if (!broadcast || !broadcast.id) throw new Error('The selected YouTube stream could not be found. Refresh the stream list.');
    if (isOver(broadcast.status?.lifeCycleStatus)) {
      this.endedBroadcasts.add(broadcastId);
      throw new Error('This YouTube stream has already ended.');
    }

    const boundStreamId = broadcast.contentDetails?.boundStreamId;
    // A stream key deleted in YouTube Studio leaves its stream bound to nothing, which gets a new one here.
    const bound = boundStreamId
      ? (await this.apiRequest<{ items?: YouTubeStreamResource[] }>(`liveStreams?${new URLSearchParams({ id: boundStreamId, part: 'id,cdn,status' })}`, { signal })).items?.[0]
      : undefined;
    signal.throwIfAborted();
    const stream = bound?.id ? bound : await this.createBoundStream(broadcast, settings, signal);
    if (stream.cdn?.frameRate === '60fps' && settings.height < 720) {
      throw new Error('This YouTube stream requires at least 720p for 60fps ingest. Select a higher output resolution or another stream.');
    }
    const destination = this.ingestDestination(stream);
    const outputId = this.output.start(destination, this.youtubeSettings(settings, stream.cdn?.frameRate), 'youtube', 'external',
      (connected) => this.connectionChanged(outputId, broadcastId, connected));
    this.broadcastsByOutput.set(outputId, broadcastId);
    if (broadcast.status?.lifeCycleStatus === 'live') this.joining.add(outputId);
    this.last = { outputId, broadcastId };
    this.monitorTransition(outputId, broadcastId, stream.id!, broadcast.snippet?.scheduledStartTime ?? '', broadcast.contentDetails);
    return outputId;
  }

  private async createBoundStream(broadcast: YouTubeBroadcastResource, settings: StreamOutputSettings, signal: AbortSignal): Promise<YouTubeStreamResource> {
    const { cdnFrameRate: frameRate, resolution } = youtubeStreamProfile(settings);
    const stream = await this.apiRequest<YouTubeStreamResource>('liveStreams?part=id,snippet,cdn,contentDetails', {
      method: 'POST',
      signal,
      body: JSON.stringify({ snippet: { title: `${broadcast.snippet?.title ?? 'LumaCast'} ingest` }, cdn: { frameRate, ingestionType: 'rtmp', resolution }, contentDetails: { isReusable: false } }),
    });
    signal.throwIfAborted();
    if (!stream.id) throw new Error('YouTube did not create an ingest stream.');
    const bindParams = new URLSearchParams({ part: 'id,snippet,contentDetails', id: broadcast.id!, streamId: stream.id });
    await this.apiRequest(`liveBroadcasts/bind?${bindParams}`, { method: 'POST', signal });
    signal.throwIfAborted();
    return stream;
  }

  /** Ends the output and its broadcast. Resolves with whether that broadcast is over, so that it is not offered again. */
  stopStreaming(id: string): Promise<boolean> {
    const stopping = this.stoppingByOutput.get(id);
    if (stopping) return stopping;
    this.transitionMonitors.get(id)?.abort();
    this.transitionMonitors.delete(id);
    this.broadcastWatches.get(id)?.abort();
    this.broadcastWatches.delete(id);
    const task = this.finishStopping(id).then(() => {
      this.broadcastsByOutput.delete(id);
      this.transitionAttempts.delete(id);
      this.failedStops.delete(id);
      this.live.delete(id);
      this.connected.delete(id);
      this.joining.delete(id);
      return this.last?.outputId === id && this.endedBroadcasts.has(this.last.broadcastId);
    }).catch((error: unknown) => {
      if (this.broadcastsByOutput.has(id)) this.failedStops.add(id);
      throw error;
    }).finally(() => {
      this.stoppingByOutput.delete(id);
    });
    this.stoppingByOutput.set(id, task);
    return task;
  }

  private async finishStopping(id: string): Promise<void> {
    const broadcastId = this.broadcastsByOutput.get(id);
    // Its viewers have seen the end, whether or not YouTube can be told right now.
    if (broadcastId && this.live.has(id)) this.endedBroadcasts.add(broadcastId);
    const results = await Promise.allSettled([
      this.output.stop(id),
      ...(broadcastId && !this.joining.has(id) ? [this.completeBroadcastWithDeadline(broadcastId, this.transitionAttempts.has(id))] : []),
    ]);
    const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'YouTube stream could not be stopped. Check YouTube Studio.');
  }

  private connectionChanged(outputId: string, broadcastId: string, connected: boolean): void {
    if (connected) this.connected.add(outputId);
    else this.connected.delete(outputId);
    // Before it is live, whoever is waiting for YouTube notices.
    if (this.live.has(outputId)) this.watchBroadcast(outputId, broadcastId, !connected);
    else if (connected) {
      const waiting = this.waiting.get(outputId);
      if (waiting) waiting.report();
      else this.reportProgress(outputId, 'Sending video to YouTube');
    }
  }

  /**
   * YouTube takes a dropped stream up again when video returns, unless somebody has ended it in the meantime. Looks
   * now and then while the connection is lost, or once.
   */
  private watchBroadcast(outputId: string, broadcastId: string, repeatedly: boolean): void {
    this.broadcastWatches.get(outputId)?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.broadcastWatches.set(outputId, controller);
    void (async () => {
      do {
        if (repeatedly) await wait(OUTAGE_CHECK_INTERVAL_MS, signal);
        if (signal.aborted) return;
        const over = await this.readBroadcastState(broadcastId, signal).then((state) => state === null || isOver(state), () => false);
        if (signal.aborted) return;
        if (over) { this.endedByYouTube(outputId, broadcastId); return; }
      } while (repeatedly);
      this.broadcastWatches.delete(outputId);
    })();
  }

  /** Null when the broadcast is gone. */
  private async readBroadcastState(broadcastId: string, signal: AbortSignal): Promise<string | undefined | null> {
    const read = () => this.apiRequest<{ items?: YouTubeBroadcastResource[] }>(`liveBroadcasts?${new URLSearchParams({ id: broadcastId, part: 'id,status' })}`, { signal });
    let result = await read();
    // One answer without it may be a hiccup, and a stream that is ended for that cannot be started again.
    if (result.items?.length === 0) {
      await wait(GONE_CHECK_INTERVAL_MS, signal);
      result = await read();
    }
    return result.items?.length === 0 ? null : result.items?.[0]?.status?.lifeCycleStatus;
  }

  private endedByYouTube(outputId: string, broadcastId: string): void {
    this.endedBroadcasts.add(broadcastId);
    this.failOutput(outputId, 'The stream has ended. It was ended on YouTube.');
  }

  private reportProgress(outputId: string, message: string): void {
    try { this.output.reportStatus(outputId, { state: 'connecting', message }); }
    catch { /* The encoder may already have stopped. */ }
  }

  private failOutput(outputId: string, message: string): void {
    try { this.output.reportStatus(outputId, { state: 'error', message }); }
    catch { /* The encoder may already have stopped. */ }
    void this.stopStreaming(outputId).catch(() => undefined);
  }

  get isStarting(): boolean { return this.pendingStarts.size > 0; }

  cancelPendingStart(): void {
    for (const controller of this.pendingStarts) controller.abort(new Error('YouTube stream start was cancelled.'));
  }

  /** Lets go of what is running without ending it on YouTube: a stream whose page crashed can be taken up again. */
  leaveOpen(): void {
    this.cancelPendingStart();
    for (const id of this.broadcastsByOutput.keys()) {
      // The operator has already ended this one.
      if (this.failedStops.has(id) || this.stoppingByOutput.has(id)) continue;
      this.transitionMonitors.get(id)?.abort();
      this.transitionMonitors.delete(id);
      this.broadcastWatches.get(id)?.abort();
      this.broadcastWatches.delete(id);
      this.broadcastsByOutput.delete(id);
      this.transitionAttempts.delete(id);
      this.live.delete(id);
      this.connected.delete(id);
      this.joining.delete(id);
    }
  }

  async stopAll(): Promise<void> {
    this.cancelPendingStart();
    this.connectController?.abort(new Error('YouTube sign-in was cancelled.'));
    this.connectController = null;
    this.connectTask = null;
    for (const controller of this.transitionMonitors.values()) controller.abort();
    this.transitionMonitors.clear();
    const results = await Promise.allSettled([...this.broadcastsByOutput.keys()].map((id) => this.stopStreaming(id)));
    const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'YouTube streams could not all be stopped. Check YouTube Studio.');
  }

  private async authorize(signal: AbortSignal, generation: number): Promise<YouTubeAccount> {
    if (!this.clientId) throw new Error('YouTube account connection is not configured. Set LUMACAST_GOOGLE_CLIENT_ID and rebuild the app.');
    if (!this.secureStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this device, so YouTube cannot be connected safely.');
    const { verifier, challenge } = createPkce();
    const state = base64Url(randomBytes(32));
    return completeBrowserSignIn({
      provider: 'YouTube',
      brand: this.options,
      state,
      signal,
      openExternal: this.openExternal,
      authorizationUrl: (redirectUri) => {
        const url = new URL(GOOGLE_AUTH);
        url.search = new URLSearchParams({ client_id: this.clientId, redirect_uri: redirectUri, response_type: 'code', scope: YOUTUBE_SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' }).toString();
        return url.toString();
      },
    }, (code, redirectUri) => abortable(this.connectChannel(code, redirectUri, verifier, signal, generation), signal));
  }

  private async requestTokens(phase: 'exchange' | 'refresh', parameters: Record<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const form = new URLSearchParams({ client_id: this.clientId, ...parameters });
    // A machine with its own credential talks directly to Google. Never
    // forward that credential to a hosted endpoint, even if both are set.
    const { clientSecret, tokenEndpoint } = this.options;
    if (clientSecret) form.set('client_secret', clientSecret);
    const response = await this.fetcher(clientSecret || !tokenEndpoint ? GOOGLE_TOKEN : tokenEndpoint, {
      method: 'POST', signal, redirect: 'error',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    signal?.throwIfAborted();
    const body = await this.readJson<GoogleTokenResponse>(response);
    signal?.throwIfAborted();
    if (!response.ok || typeof body?.access_token !== 'string' || !body.access_token
      || (phase === 'exchange' && (typeof body.refresh_token !== 'string' || !body.refresh_token))) {
      throw googleTokenError(body, response.status, phase);
    }
    return { ...body, access_token: body.access_token };
  }

  private async connectChannel(code: string, redirectUri: string, verifier: string, signal: AbortSignal, generation: number): Promise<YouTubeAccount> {
    const tokenBody = await this.requestTokens('exchange', {
      code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri,
    }, signal);
    const tokens: OAuthTokens = { accessToken: tokenBody.access_token, refreshToken: tokenBody.refresh_token!, expiresAt: Date.now() + Math.max(60, tokenBody.expires_in ?? 3600) * 1000 };
    const channels = await this.apiRequest<{ items?: Array<{ id?: string; snippet?: { title?: string } }> }>('channels?part=id,snippet&mine=true', { signal }, tokens);
    signal.throwIfAborted();
    const channel = channels.items?.[0];
    if (!channel?.id) throw new Error('The connected Google account has no YouTube channel.');
    const account = { channelId: channel.id, channelTitle: channel.snippet?.title ?? 'YouTube channel' };
    await this.withAuthWrite(async () => {
      await this.saveAuth({ tokens, account }, generation, signal);
      this.assertAuthGeneration(generation);
      this.authGeneration += 1;
    });
    signal.throwIfAborted();
    return account;
  }

  private async apiRequest<T>(pathOrUrl: string, init: RequestInit = {}, suppliedTokens?: OAuthTokens): Promise<T> {
    const signal = init.signal ?? undefined;
    const generation = this.authGeneration;
    signal?.throwIfAborted();
    const stored = suppliedTokens ? null : await this.getUsableAuth(generation, signal);
    const firstTokens = suppliedTokens ?? stored?.tokens;
    if (!firstTokens) throw new Error('Connect a YouTube account first.');
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${YOUTUBE_API}/${pathOrUrl}`;
    const send = (accessToken: string) => {
      signal?.throwIfAborted();
      this.assertAuthGeneration(generation);
      return this.fetcher(url, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}), authorization: `Bearer ${accessToken}` } });
    };
    let response = await send(firstTokens.accessToken);
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (response.status === 401 && stored) {
      const refreshed = await this.refreshTokens(stored, generation, signal);
      response = await send(refreshed.tokens.accessToken);
      signal?.throwIfAborted();
    }
    const body = await this.readJson<T>(response);
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!response.ok) throw parseApiError(body, response.status);
    return body;
  }

  private async readJson<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;
    // Outside the try: a connection that drops here is a network failure, not a bad answer.
    const text = await response.text();
    try { return JSON.parse(text) as T; }
    catch {
      // An outage answers with a page. The status says what happened.
      if (!response.ok) return undefined as T;
      throw new Error(`The YouTube service returned an invalid response (${response.status}).`);
    }
  }

  private async getUsableAuth(generation: number, signal?: AbortSignal): Promise<StoredYouTubeAuth> {
    if (this.disconnectTask) await this.disconnectTask;
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    const stored = await this.authStore.load();
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    if (!stored) throw new Error('Connect a YouTube account first.');
    if (stored.tokens.expiresAt > Date.now() + 60_000) return stored;
    return this.refreshTokens(stored, generation, signal);
  }

  private async refreshTokens(current: StoredYouTubeAuth, generation: number, signal?: AbortSignal): Promise<StoredYouTubeAuth> {
    signal?.throwIfAborted();
    this.assertAuthGeneration(generation);
    const body = await this.requestTokens('refresh', { refresh_token: current.tokens.refreshToken, grant_type: 'refresh_token' }, signal);
    const next = { accessToken: body.access_token, refreshToken: body.refresh_token ?? current.tokens.refreshToken, expiresAt: Date.now() + Math.max(60, body.expires_in ?? 3600) * 1000 };
    return this.withAuthWrite(async () => {
      signal?.throwIfAborted();
      this.assertAuthGeneration(generation);
      const stored = await this.authStore.load();
      signal?.throwIfAborted();
      this.assertAuthGeneration(generation);
      if (!stored || stored.account.channelId !== current.account.channelId) throw new Error('The YouTube account changed. Try again.');
      // Another refresh may already have replaced these credentials.
      if (stored.tokens.accessToken !== current.tokens.accessToken || stored.tokens.refreshToken !== current.tokens.refreshToken) return stored;
      const updated = { tokens: next, account: stored.account };
      await this.saveAuth(updated, generation, signal);
      return updated;
    });
  }

  private saveAuth(value: StoredYouTubeAuth, generation: number, signal?: AbortSignal): Promise<void> {
    return this.authStore.save(value, () => {
      signal?.throwIfAborted();
      this.assertAuthGeneration(generation);
    });
  }

  private assertAuthGeneration(generation: number): void {
    if (generation !== this.authGeneration) throw new Error('The YouTube account changed. Try again.');
  }

  private withAuthWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.authWrites.then(operation);
    this.authWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  private ingestDestination(stream: YouTubeStreamResource): string {
    const info = stream.cdn?.ingestionInfo;
    if (!info?.rtmpsIngestionAddress || !info.streamName) throw new Error('This YouTube stream does not accept RTMPS video. Choose another stream.');
    return buildIngestDestination(info.rtmpsIngestionAddress, info.streamName);
  }

  private youtubeSettings(settings: StreamOutputSettings, boundFrameRate?: string): StreamOutputSettings {
    // YouTube recommends a two second keyframe interval and allows at most four.
    return { ...youtubeStreamSettings(settings, boundFrameRate), keyframeIntervalSeconds: Math.min(settings.keyframeIntervalSeconds, 4) };
  }

  private async completeBroadcastWithDeadline(broadcastId: string, transitionAttempted: boolean): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('YouTube broadcast completion timed out. Check YouTube Studio.')), COMPLETION_TIMEOUT_MS);
    try {
      await abortable(this.completeBroadcastIfLive(broadcastId, transitionAttempted, controller.signal), controller.signal);
    } finally { clearTimeout(timeout); }
  }

  private async completeBroadcastIfLive(broadcastId: string, transitionAttempted: boolean, signal: AbortSignal): Promise<void> {
    while (true) {
      signal.throwIfAborted();
      const state = await this.readBroadcastState(broadcastId, signal);
      // A broadcast deleted in YouTube Studio has nothing left to end.
      if (state === null || isOver(state)) { this.endedBroadcasts.add(broadcastId); return; }
      if (!state) throw new Error('YouTube broadcast status could not be checked. Check YouTube Studio.');
      if (state === 'live' || state === 'testing') {
        const params = new URLSearchParams({ part: 'id,status', id: broadcastId, broadcastStatus: 'complete' });
        await this.apiRequest(`liveBroadcasts/transition?${params}`, { method: 'POST', signal }).catch(ignoreRedundantTransition);
        this.endedBroadcasts.add(broadcastId);
        return;
      }
      // A transition may already have reached YouTube before its request was aborted.
      if (state !== 'liveStarting' && state !== 'testStarting' && !(transitionAttempted && (state === 'ready' || state === 'created'))) return;
      await wait(500, signal);
    }
  }

  /** Goes live now with a stream that waits for its start time. Nothing happens when it no longer waits. */
  goLiveNow(outputId: string): void {
    this.waiting.get(outputId)?.end();
  }

  private async waitForStart(outputId: string, startsAt: number, signal: AbortSignal): Promise<void> {
    const wanted = new AbortController();
    const stop = AbortSignal.any([signal, wanted.signal]);
    const report = () => this.output.reportStatus(outputId, { state: 'connecting', startsAt });
    this.waiting.set(outputId, { end: () => wanted.abort(), report });
    try {
      report();
      while (startsAt > Date.now() && !stop.aborted) {
        await wait(Math.min(10_000, startsAt - Date.now()), stop);
      }
    } finally {
      this.waiting.delete(outputId);
    }
  }

  private monitorTransition(outputId: string, broadcastId: string, streamId: string, scheduledStartTime: string, contentDetails: YouTubeBroadcastResource['contentDetails']): void {
    const monitorStreamEnabled = contentDetails?.monitorStream?.enableMonitorStream !== false;
    // YouTube starts this stream itself once video arrives. Starting it here as well would race that.
    const startsItself = contentDetails?.enableAutoStart === true;
    const controller = new AbortController();
    const { signal } = controller;
    this.transitionMonitors.set(outputId, controller);
    // Video is already on its way, so one failed request must not end the stream. The last failure is
    // reported only when YouTube never gets there.
    let lastFailure: unknown = null;
    const tolerate = async <T>(request: Promise<T>): Promise<T | undefined> => {
      try {
        const result = await request;
        lastFailure = null;
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof YouTubeRequestError ? error.passing : error instanceof TypeError)) throw error;
        lastFailure = error;
        return undefined;
      }
    };
    const transition = async (target: 'testing' | 'live') => {
      this.transitionAttempts.add(outputId);
      const params = new URLSearchParams({ part: 'id,status', id: broadcastId, broadcastStatus: target });
      await this.apiRequest(`liveBroadcasts/transition?${params}`, { method: 'POST', signal }).catch(ignoreRedundantTransition).catch((error: unknown) => {
        // YouTube refused, so there is no start under way that a stop would have to wait for.
        if (error instanceof YouTubeRequestError && error.status < 500) this.transitionAttempts.delete(outputId);
        throw error;
      });
    };
    const startedAt = Date.now();
    const milestones: string[] = [];
    const reached = (what: string) => milestones.push(`${what} ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    void (async () => {
      try {
        const streamUrl = `liveStreams?${new URLSearchParams({ id: streamId, part: 'id,status' })}`;
        for (let attempt = 0; ; attempt += 1) {
          if (attempt >= MONITOR_ATTEMPTS) throw lastFailure ?? new Error('YouTube did not detect an incoming video stream. Check the encoder connection and try again.');
          const result = await tolerate(this.apiRequest<{ items?: YouTubeStreamResource[] }>(streamUrl, { signal }));
          if (signal.aborted) return;
          if (result?.items?.[0]?.status?.streamStatus === 'active') break;
          await wait(monitorInterval(attempt), signal);
          if (signal.aborted) return;
        }
        reached('YouTube has video after');
        const scheduledAt = startsItself ? NaN : Date.parse(scheduledStartTime);
        if (scheduledAt > Date.now()) {
          await this.waitForStart(outputId, scheduledAt, signal);
          if (signal.aborted) return;
        }
        let asked: { target: string; count: number; next: number; refusal: unknown } = { target: '', count: 0, next: 0, refusal: null };
        for (let attempt = 0; ; attempt += 1) {
          if (attempt >= MONITOR_ATTEMPTS) throw asked.refusal ?? lastFailure ?? new Error('YouTube did not finish starting the stream. Check YouTube Studio and try again.');
          const state = await tolerate(this.readBroadcastState(broadcastId, signal));
          if (signal.aborted) return;
          if (state === 'live' && (!this.joining.has(outputId) || this.connected.has(outputId))) break;
          if (state === null || isOver(state)) {
            this.endedBroadcasts.add(broadcastId);
            throw new Error('YouTube ended or revoked this stream before it went live.');
          }
          // One that should start itself gets a while to do so before it is started from here.
          if (state && state !== 'live' && state !== 'liveStarting' && state !== 'testStarting' && !(startsItself && attempt < SELF_START_ATTEMPTS)) {
            const target = monitorStreamEnabled && state !== 'testing' ? 'testing' : 'live';
            if (asked.target !== target) asked = { target, count: 0, next: 0, refusal: null };
            if (Date.now() >= asked.next) {
              this.reportProgress(outputId, 'YouTube is starting the stream');
              asked.count += 1;
              asked.next = Date.now() + transitionInterval(asked.count);
              await tolerate(transition(target));
              asked.refusal = lastFailure;
              if (signal.aborted) return;
            }
          }
          await wait(monitorInterval(attempt), signal);
          if (signal.aborted) return;
        }
        reached('live after');
        // What part of the wait was YouTube's own is the first question when going live feels slow.
        console.info(`[stream] youtube: ${milestones.join(', ')}`);
        this.live.add(outputId);
        this.joining.delete(outputId);
        this.output.reportStatus(outputId, { state: 'live' });
      } catch (error) {
        if (controller.signal.aborted) return;
        this.failOutput(outputId, error instanceof Error ? error.message : 'YouTube could not start the selected stream.');
      } finally {
        if (this.transitionMonitors.get(outputId) === controller) this.transitionMonitors.delete(outputId);
      }
    })();
  }
}
