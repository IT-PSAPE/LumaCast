import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, net, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import {
  createNavigationPolicy,
  describeUrlSchemeForLogging,
  isTrustedRendererUrl,
  resolveDevServerOrigin,
} from '@lumacast/desktop';
import {
  resolveManagedMedia,
  type ManagedMediaFailure,
  type ManagedMediaUse,
} from './media-capability';
import { mediaLibraryFileNameOfPath } from './media-source-path';

/** The only remote entry the app may load, and only in an unpackaged build. */
export function getDevServerUrl(): string | null {
  const configured = process.env.ELECTRON_RENDERER_URL;
  if (app.isPackaged || !configured) return null;
  // Loopback, credential-free http(s) only; the shared resolver owns the rule.
  if (resolveDevServerOrigin(configured) === null) return null;
  return new URL(configured).toString();
}

type IpcEvent = IpcMainEvent | IpcMainInvokeEvent;
type CastMediaRequest = Pick<Request, 'method' | 'referrer' | 'url'> & {
  headers: Headers | Record<string, string>;
};

function readHeaderValue(request: CastMediaRequest, name: string): string | null {
  if (request.headers instanceof Headers) {
    return request.headers.get(name);
  }

  const target = name.toLowerCase();
  for (const [headerName, headerValue] of Object.entries(request.headers)) {
    if (headerName.toLowerCase() !== target) continue;
    return headerValue;
  }
  return null;
}

function guessContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp4': return 'video/mp4';
    case '.webm': return 'video/webm';
    case '.mov': return 'video/quicktime';
    case '.m4v': return 'video/x-m4v';
    case '.mp3': return 'audio/mpeg';
    case '.wav': return 'audio/wav';
    case '.m4a': return 'audio/mp4';
    case '.aac': return 'audio/aac';
    case '.ogg': return 'audio/ogg';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.webp': return 'image/webp';
    default: return 'application/octet-stream';
  }
}

function parseSingleByteRange(rangeHeader: string, fileSize: number): { start: number; end: number } | null {
  // No byte range can be satisfied by an empty file, including a suffix range.
  if (fileSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;

  if (!rawStart && !rawEnd) return null;

  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null;
    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= fileSize) return null;

  if (!rawEnd) {
    return { start, end: fileSize - 1 };
  }

  const end = Number(rawEnd);
  if (!Number.isInteger(end) || end < start) return null;
  return { start, end: Math.min(end, fileSize - 1) };
}

// The packaged renderer is always loaded from this process's own build
// output (see loadRendererView in apps/cast/main/index.ts, which resolves the same
// way from its own __dirname). Bundling packs every apps/cast/main module into one
// out/main/index.js, so __dirname here is identical to index.ts's at
// runtime. Comparing for exact equality (rather than a path suffix) is
// required: a suffix check like `endsWith('/renderer/index.html')` would
// wrongly match an attacker-controlled path such as
// `/tmp/attacker/renderer/index.html`, which is a real local-file escape.
const PACKAGED_RENDERER_INDEX_PATH = path.normalize(path.join(__dirname, '../renderer/index.html'));

function isTrustedAppUrl(value: string): boolean {
  const devServerUrl = getDevServerUrl();
  return isTrustedRendererUrl(value, {
    packagedRendererFile: PACKAGED_RENDERER_INDEX_PATH,
    devServerOrigin: devServerUrl === null ? null : resolveDevServerOrigin(devServerUrl),
  });
}

export function isTrustedWebContentsUrl(value: string): boolean {
  return isTrustedAppUrl(value);
}

// Explicit allow-list of external HTTPS destinations the app may open via
// shell.openExternal from the window-open handler (issue #158). This is the
// one place the list may be extended: add an entry here, only for an https:
// destination the app deliberately links to (e.g. a Help-menu "learn more"
// item).
// Never populate this list from renderer input, IPC payloads, or anything
// else outside this source file.
const APPROVED_EXTERNAL_ORIGINS: readonly string[] = [
  // apps/cast/main/application-menu.ts Help menu "Learn more" item.
  'https://github.com',
  // Renderer "Get NDI Tools" action shown when the NDI runtime cannot be loaded
  // (features/playback/ndi-outputs-gate.tsx).
  'https://ndi.video',
  // "Get a key from…" in Settings › Assistant, one per provider
  // (renderer/screens/settings/assistant/provider-copy.ts).
  'https://platform.claude.com',
  'https://platform.openai.com',
  'https://aistudio.google.com',
  'https://opencode.ai',
  'https://console.groq.com',
  'https://openrouter.ai',
];

// Matched by origin (scheme + host + port), not by full URL: approving an
// origin approves shell.openExternal for any path/query under that origin,
// not just the exact URL the app currently opens.
const navigationPolicy = createNavigationPolicy({ approvedExternalOrigins: APPROVED_EXTERNAL_ORIGINS });
export const isApprovedExternalUrl = navigationPolicy.isApprovedExternalUrl;

// Denial logging reports only the URL's scheme (never a file: path).
export { describeUrlSchemeForLogging };

export function assertTrustedIpcSender(event: IpcEvent): void {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!senderWindow || senderWindow.isDestroyed()
    || senderWindow.webContents !== event.sender || event.sender.isDestroyed()) {
    throw new Error('IPC sender is not attached to an application window');
  }

  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('IPC sender is not the application window main frame');
  }

  const topLevelUrl = event.sender.getURL();
  if (!isTrustedAppUrl(topLevelUrl)) {
    throw new Error('Untrusted IPC sender URL');
  }

  if (!isTrustedAppUrl(event.senderFrame.url)) {
    throw new Error('Untrusted IPC frame URL');
  }
}

function extractTrustedReferrer(request: CastMediaRequest): string {
  const headerValue = readHeaderValue(request, 'referer');
  const candidate = typeof headerValue === 'string' && headerValue
    ? headerValue
    : request.referrer;
  return candidate ?? '';
}

export type CastMediaDenialReason = 'method-not-allowed' | 'untrusted-referrer' | ManagedMediaFailure;

export type CastMediaResolution =
  | { ok: true; filePath: string }
  | { ok: false; reason: CastMediaDenialReason };

/**
 * The intended media use, as the platform reports it. Chromium sets
 * `Sec-Fetch-Dest` from the element that issued the fetch (`image` for
 * `<img>`/`new Image()`, `video` for `<video>`, `audio` for `<audio>`), which
 * is the only trustworthy statement of intent available here — the renderer
 * cannot forge it and main cannot infer it from the id.
 *
 * Anything else (`empty` for `fetch()`, or the header being absent, which
 * happens for cross-scheme fetches) yields null, meaning "resolve as
 * declared": the grant's own use applies and no cross-family check runs.
 * Failing closed on an absent header would break media loading on every
 * platform where Chromium omits it for this non-standard scheme.
 */
function intendedUseFromRequest(request: CastMediaRequest): ManagedMediaUse | null {
  const destination = readHeaderValue(request, 'sec-fetch-dest');
  if (destination === 'image' || destination === 'video' || destination === 'audio') {
    return destination;
  }
  return null;
}

/**
 * Resolves a `cast-media:` request to a filesystem path (issue #159).
 *
 * The URL now carries a managed media id, never a path: the renderer can only
 * fetch a file main has already granted it a capability for, and the id space
 * is checked (shape, revocation, declared use) before any filesystem access.
 * Requests whose URL still carries an encoded path — the pre-#159 form, and
 * the shape a compromised renderer would construct to read an arbitrary file —
 * fail as `malformed-id`.
 */
export function resolveTrustedCastMediaRequest(request: CastMediaRequest): CastMediaResolution {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return { ok: false, reason: 'method-not-allowed' };
  }

  // Chromium strips Referer for cross-scheme fetches by default (e.g. file:// →
  // cast-media://), so a missing referrer is normal in packaged builds. Only
  // reject when a referrer is present and points somewhere we don't trust.
  // Every request still needs an unrevoked capability for its media use.
  const referrer = extractTrustedReferrer(request);
  if (referrer && !isTrustedAppUrl(referrer)) {
    return { ok: false, reason: 'untrusted-referrer' };
  }

  const resolved = resolveManagedMedia(request.url, intendedUseFromRequest(request));
  if (!resolved.ok) {
    return { ok: false, reason: resolved.reason };
  }

  return { ok: true, filePath: resolved.filePath };
}

export function createForbiddenResponse(message = 'Forbidden'): Response {
  return withCorsHeaders(new Response(message, {
    status: 403,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  }));
}

export function createNotFoundResponse(message = 'Not found'): Response {
  return withCorsHeaders(new Response(message, {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  }));
}

// Allow MediaElementAudioSourceNode to read audio off cast-media:// URLs
// without tainting to silence. Pairs with crossOrigin='anonymous' on the
// renderer's <audio>/<video> elements.
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD',
  'access-control-allow-headers': 'range',
  'access-control-expose-headers': 'accept-ranges, cache-control, content-length, content-range, content-type, etag, last-modified',
} as const;

function withCorsHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

const statPromiseByPath = new Map<string, Promise<fs.Stats>>();

function statLocalFile(filePath: string): Promise<fs.Stats> {
  const existing = statPromiseByPath.get(filePath);
  if (existing) return existing;
  const statPromise = fs.promises.stat(filePath).finally(() => {
    if (statPromiseByPath.get(filePath) === statPromise) {
      statPromiseByPath.delete(filePath);
    }
  });
  statPromiseByPath.set(filePath, statPromise);
  return statPromise;
}

function buildEntityTag(stats: fs.Stats): string {
  return `W/"${stats.size}-${Math.trunc(stats.mtimeMs)}"`;
}

const MEDIA_CACHE_HEADERS = {
  'accept-ranges': 'bytes',
  'cache-control': 'private, max-age=0, must-revalidate',
} as const;

interface MediaFileHeaders extends Record<string, string> {
  'content-type': string;
  etag: string;
}

/**
 * A library file is named after its contents, so its name is its version. In a session the
 * same file can come from the host first and from this disk a moment later: a player that
 * asks for the next range must not take that for a different file, so neither answer has a date.
 */
function buildLibraryFileHeaders(fileName: string): MediaFileHeaders {
  return { ...MEDIA_CACHE_HEADERS, 'content-type': guessContentType(fileName), etag: `"${fileName.slice(0, 64)}"` };
}

function buildLocalFileHeaders(filePath: string, stats: fs.Stats): MediaFileHeaders {
  const libraryFile = mediaLibraryFileNameOfPath(filePath);
  if (libraryFile) return buildLibraryFileHeaders(libraryFile);
  return {
    ...MEDIA_CACHE_HEADERS,
    'content-type': guessContentType(filePath),
    etag: buildEntityTag(stats),
    'last-modified': stats.mtime.toUTCString(),
  };
}

function requestMatchesIfNoneMatch(request: CastMediaRequest | undefined, etag: string): boolean {
  const ifNoneMatch = request ? readHeaderValue(request, 'if-none-match') : null;
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === '*' || value === etag);
}

function requestAllowsRange(request: CastMediaRequest | undefined, etag: string, lastModified: string | undefined): boolean {
  const ifRange = request ? readHeaderValue(request, 'if-range') : null;
  if (!ifRange) return true;
  if (ifRange.startsWith('W/')) return false;
  if (ifRange === etag || ifRange === lastModified) return true;
  if (!lastModified) return false;
  const parsed = Date.parse(ifRange);
  if (Number.isNaN(parsed)) return false;
  return parsed >= Date.parse(lastModified);
}

export async function fetchLocalFileResponse(filePath: string, request?: CastMediaRequest): Promise<Response> {
  const range = request ? readHeaderValue(request, 'range') : null;
  const method = request?.method ?? 'GET';
  const stats = await statLocalFile(filePath);
  const baseHeaders = buildLocalFileHeaders(filePath, stats);

  if (requestMatchesIfNoneMatch(request, baseHeaders.etag)) {
    return withCorsHeaders(new Response(null, {
      status: 304,
      headers: baseHeaders,
    }));
  }

  const effectiveRange = method !== 'HEAD' && range && requestAllowsRange(request, baseHeaders.etag, baseHeaders['last-modified'])
    ? range
    : null;

  if (effectiveRange) {
    const resolvedRange = parseSingleByteRange(effectiveRange, stats.size);

    if (!resolvedRange) {
      return Promise.resolve(withCorsHeaders(new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'content-range': `bytes */${stats.size}`,
        },
      })));
    }

    const { start, end } = resolvedRange;
    const contentLength = end - start + 1;
    const headers = {
      ...baseHeaders,
      'content-length': String(contentLength),
      'content-range': `bytes ${start}-${end}/${stats.size}`,
    };

    if (method === 'HEAD') {
      return Promise.resolve(withCorsHeaders(new Response(null, {
        status: 206,
        headers,
      })));
    }

    const stream = fs.createReadStream(filePath, { start, end });
    return Promise.resolve(withCorsHeaders(new Response(Readable.toWeb(stream) as BodyInit, {
      status: 206,
      headers,
    })));
  }

  if (method === 'HEAD') {
    return withCorsHeaders(new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        'content-length': String(stats.size),
      },
    }));
  }

  const response = await net.fetch(pathToFileURL(filePath).toString(), { method });
  const next = withCorsHeaders(response);
  for (const [name, value] of Object.entries(baseHeaders)) {
    next.headers.set(name, value);
  }
  return next;
}

/** Gets a library file this machine does not have yet from another machine in the session. */
export type FetchMissingMedia = (
  fileName: string,
  request: { method: 'GET' | 'HEAD'; range: string | null },
) => Promise<Response | null>;

/** Like `fetchLocalFileResponse`, but plays a library file that is still being copied straight from the host. */
export async function fetchMediaResponse(filePath: string, request: CastMediaRequest, fetchMissing: FetchMissingMedia): Promise<Response> {
  try {
    return await fetchLocalFileResponse(filePath, request);
  } catch (error) {
    const fileName = mediaLibraryFileNameOfPath(filePath);
    if (!fileName || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

    const headers = buildLibraryFileHeaders(fileName);
    if (requestMatchesIfNoneMatch(request, headers.etag)) {
      return withCorsHeaders(new Response(null, { status: 304, headers }));
    }
    const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
    const range = method === 'GET' && requestAllowsRange(request, headers.etag, undefined) ? readHeaderValue(request, 'range') : null;
    const remote = await fetchMissing(fileName, { method, range });
    if (!remote) throw error;
    if (remote.status !== 200 && remote.status !== 206 && remote.status !== 416) {
      await remote.body?.cancel().catch(() => {});
      throw error;
    }
    for (const name of ['content-length', 'content-range']) {
      const value = remote.headers.get(name);
      if (value) headers[name] = value;
    }
    return withCorsHeaders(new Response(method === 'HEAD' || remote.status === 416 ? null : remote.body, { status: remote.status, headers }));
  }
}
