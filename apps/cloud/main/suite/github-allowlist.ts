// The only network destinations LumaCloud talks to: GitHub's REST API, the
// github.com release pages/asset redirector, and the two hosts GitHub serves
// release assets from. Every URL that reaches `fetch` — including `Link:
// rel="next"` pagination, release asset URLs read from a (possibly cached)
// catalog, and every redirect hop — passes through here first. A URL outside
// the list is treated as tampering, never as a soft failure.
//
// The GitHub token is a credential for the API only. It is attached by
// `fetchAllowlisted` to requests whose host is `api.github.com` and stripped
// from every other hop, so a redirect or a hostile catalog entry cannot
// carry it elsewhere.

import { SUITE_REPOSITORY } from '@lumacast/suite';

export const API_HOST = 'api.github.com';
const WEB_HOST = 'github.com';

/** `/repos/<owner>/<repo>/` — the only API path prefix Cloud calls. */
export const API_REPO_PREFIX = `/repos/${SUITE_REPOSITORY.owner}/${SUITE_REPOSITORY.repo}/`;
/** `/<owner>/<repo>/releases/` — release pages and asset downloads. */
export const WEB_RELEASES_PREFIX = `/${SUITE_REPOSITORY.owner}/${SUITE_REPOSITORY.repo}/releases/`;

export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  API_HOST,
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

export class UntrustedUrlError extends Error {
  readonly code = 'untrusted-url';
  constructor(readonly url: string, reason: string) {
    super(`Refusing to use untrusted URL (${reason}): ${url}`);
    this.name = 'UntrustedUrlError';
  }
}

/** Parses `raw` and throws unless it is an https URL on an allowed host. */
export function assertAllowedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UntrustedUrlError(raw, 'not a URL');
  }
  if (url.protocol !== 'https:') throw new UntrustedUrlError(raw, 'not https');
  if (url.username || url.password) throw new UntrustedUrlError(raw, 'embedded credentials');
  if (url.port !== '') throw new UntrustedUrlError(raw, 'explicit port');
  if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) throw new UntrustedUrlError(raw, 'host not allowed');
  return url;
}

export function isAllowedUrl(raw: string): boolean {
  try {
    assertAllowedUrl(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Throws unless `raw` is an https URL on the API host under the suite
 * repository's `/repos/<owner>/<repo>/` path (pagination targets).
 */
export function assertApiUrl(raw: string): URL {
  const url = assertAllowedUrl(raw);
  if (url.hostname.toLowerCase() !== API_HOST) throw new UntrustedUrlError(raw, 'not the API host');
  if (!hasPathPrefix(url, API_REPO_PREFIX)) throw new UntrustedUrlError(raw, 'not the suite repository');
  return url;
}

function hasPathPrefix(url: URL, prefix: string): boolean {
  // URL has already resolved dot segments; also reject encoded traversal.
  return url.pathname.startsWith(prefix) && !/%2e|%2f|%5c/i.test(url.pathname);
}

/**
 * Host-allowed AND pinned to the suite repository. A request's first URL
 * (catalog API, release page, asset download — including URLs read from a
 * cached catalog) must pass this; only redirect hops, which GitHub chooses,
 * are checked by host alone. A URL on the CDN hosts is never a valid start.
 */
export function assertSuiteRepositoryUrl(raw: string): URL {
  const url = assertAllowedUrl(raw);
  const host = url.hostname.toLowerCase();
  if (host === API_HOST) {
    if (!hasPathPrefix(url, API_REPO_PREFIX)) throw new UntrustedUrlError(raw, 'not the suite repository');
  } else if (host === WEB_HOST) {
    if (!hasPathPrefix(url, WEB_RELEASES_PREFIX)) throw new UntrustedUrlError(raw, 'not the suite repository');
  } else {
    throw new UntrustedUrlError(raw, 'not a suite repository URL');
  }
  return url;
}

function withoutAuthorization(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) return result;
  const entries =
    headers instanceof Headers
      ? [...headers.entries()]
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers);
  for (const [key, value] of entries) {
    if (key.toLowerCase() !== 'authorization') result[key] = value;
  }
  return result;
}

function authorizationOf(headers: HeadersInit | undefined): string | undefined {
  if (!headers) return undefined;
  const entries =
    headers instanceof Headers
      ? [...headers.entries()]
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers);
  for (const [key, value] of entries) {
    if (key.toLowerCase() === 'authorization') return value;
  }
  return undefined;
}

/**
 * `fetch` that only ever contacts allowed hosts. The first URL must be pinned
 * to the suite repository. Redirects are followed by
 * hand so each hop is validated; `Authorization` survives only on
 * `api.github.com` hops.
 */
export async function fetchAllowlisted(
  fetchFn: typeof globalThis.fetch,
  rawUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  const authorization = authorizationOf(init.headers);
  const baseHeaders = withoutAuthorization(init.headers);
  let current = assertSuiteRepositoryUrl(rawUrl);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const headers = { ...baseHeaders };
    if (authorization && current.hostname.toLowerCase() === API_HOST) headers.Authorization = authorization;
    const response = await fetchFn(current.toString(), { ...init, headers, redirect: 'manual' });
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers?.get('location');
    if (!location) throw new Error(`Redirect from ${current.toString()} had no Location header`);
    current = assertAllowedUrl(new URL(location, current).toString());
  }
  throw new Error(`Too many redirects fetching ${rawUrl}`);
}
