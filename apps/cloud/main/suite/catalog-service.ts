// Fetches and caches the LumaCast suite's GitHub release catalog. The catalog
// is one repository-wide release list shared by every managed app (each
// release's tag prefix says which app it belongs to; @lumacast/suite's
// `parseReleaseCatalog` does that split), so one CatalogService instance
// serves the whole suite. The raw list is cached to disk so the UI has
// something to render before the first fetch completes, and keeps showing it
// if a later fetch fails (offline, rate-limited, GitHub down).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  parseReleaseCatalog,
  parseUpdateMetadata,
  suiteApp,
  SUITE_REPOSITORY,
  updateMetadataFileNameFor,
  type AppRelease,
  type GitHubRelease,
  type HostPlatform,
  type SuiteAppId,
  type UpdateMetadata,
} from '@lumacast/suite';
import type { CatalogStatus } from '../../shared/desktop-api';
import { describeError, noopLog, type AppLog } from '../app-log';
import { assertApiUrl, assertSuiteRepositoryUrl, fetchAllowlisted } from './github-allowlist';
import { requestBytes } from './network';

const GITHUB_RELEASES_URL = `https://api.github.com/repos/${SUITE_REPOSITORY.owner}/${SUITE_REPOSITORY.repo}/releases?per_page=100`;
// A generous but finite bound: at 100 releases/page this covers 1000
// releases, and it keeps a misbehaving or malicious Link header from causing
// an unbounded fetch loop.
const MAX_PAGES = 10;
// Far above what 100 releases or one updater file take, and small enough to hold in memory.
const MAX_PAGE_BYTES = 32 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;

// Structural validation of the parts of the GitHub REST release shape Cloud
// reads; everything else GitHub returns is stripped. This is deliberately
// looser than a full schema of the API response — Cloud only ever reads
// these fields.
const githubAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
  size: z.number(),
});

const githubReleaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.string().nullable(),
  html_url: z.string(),
  // Shown in the Versions dialog. Optional so a cache written before notes
  // were kept still loads (its releases simply have no notes).
  body: z.string().nullable().optional(),
  assets: z.array(githubAssetSchema),
});

const githubReleaseListSchema = z.array(githubReleaseSchema);

const cacheFileSchema = z.object({
  fetchedAt: z.string(),
  releases: githubReleaseListSchema,
});

export interface CatalogServiceOptions {
  /** Where the raw release list is cached, e.g. `<userData>/catalog-cache.json`. */
  cachePath: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Sent as the `User-Agent` header, e.g. `LumaCloud/0.1.0`. */
  userAgent: string;
  log?: AppLog;
  /** The waits between tries at one request; injectable for tests. */
  retryDelaysMs?: readonly number[];
}

/**
 * Every URL a release carries must be on the allowlist AND pinned to the suite
 * repository (a different owner/repo is a tampered cache, even on github.com). A release list whose
 * asset or page URLs point elsewhere is a tampered cache or response: it is
 * rejected whole rather than filtered, so nothing downstream can be tricked
 * into trusting a partial catalog.
 */
function assertReleaseUrlsTrusted(releases: ReadonlyArray<z.infer<typeof githubReleaseSchema>>): void {
  for (const release of releases) {
    assertSuiteRepositoryUrl(release.html_url);
    for (const asset of release.assets) assertSuiteRepositoryUrl(asset.browser_download_url);
  }
}

function githubAuthToken(): string | undefined {
  return process.env.GITHUB_TOKEN || process.env.LUMACLOUD_GITHUB_TOKEN || undefined;
}

function requestHeaders(userAgent: string, accept: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: accept, 'User-Agent': userAgent };
  const token = githubAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** Extracts the `rel="next"` URL from a GitHub `Link` response header, if any. */
function nextPageUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (match && match[2] === 'next') return match[1];
  }
  return null;
}

export class CatalogService {
  status: CatalogStatus = 'idle';
  fetchedAt: string | null = null;
  error: string | null = null;

  private releases: GitHubRelease[] = [];
  // Distinguishes "no data has ever loaded" (releasesFor -> null) from "the
  // catalog is genuinely empty" (releasesFor -> []); `releases.length === 0`
  // cannot tell those apart.
  private hasData = false;

  private readonly cachePath: string;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly userAgent: string;
  private readonly log: AppLog;
  private readonly retryDelaysMs: readonly number[] | undefined;
  private refreshing: Promise<void> | null = null;

  constructor(opts: CatalogServiceOptions) {
    this.cachePath = opts.cachePath;
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.userAgent = opts.userAgent;
    this.log = opts.log ?? noopLog;
    this.retryDelaysMs = opts.retryDelaysMs;
  }

  /** Loads the on-disk cache, if any. Never throws; a bad cache is ignored. */
  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.cachePath, 'utf8');
    } catch {
      return;
    }

    try {
      const cached = cacheFileSchema.parse(JSON.parse(text));
      assertReleaseUrlsTrusted(cached.releases);
      this.releases = cached.releases;
      this.fetchedAt = cached.fetchedAt;
      this.hasData = true;
      this.status = 'ready';
    } catch (error) {
      console.error('[catalog-service] invalid or tampered catalog cache, ignoring', error);
    }
  }

  /**
   * Fetches the full release list from GitHub, following `Link: rel="next"`
   * pagination. On success, replaces the in-memory catalog and cache. On
   * failure, leaves both untouched and reports `error` — the UI keeps
   * whatever it had (including a cache loaded from a previous run). A call
   * during a refresh joins it.
   */
  refresh(): Promise<void> {
    this.refreshing ??= this.runRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async runRefresh(): Promise<void> {
    this.status = 'loading';
    try {
      const releases = await this.fetchAllReleases();
      this.releases = releases;
      this.fetchedAt = new Date().toISOString();
      this.hasData = true;
      this.error = null;
      this.status = 'ready';
    } catch (error) {
      this.status = 'error';
      this.error = error instanceof Error ? error.message : String(error);
      this.log.error('catalog.refresh-failed', describeError(error));
      return;
    }
    // The catalog itself is fine without its cache.
    await this.persistCache().catch((error: unknown) => {
      this.log.error('catalog.cache-failed', describeError(error));
    });
  }

  private async fetchAllReleases(): Promise<GitHubRelease[]> {
    const collected: unknown[] = [];
    let url: string | null = GITHUB_RELEASES_URL;
    let page = 0;

    while (url && page < MAX_PAGES) {
      page += 1;
      const { bytes, headers } = await this.request(url, {
        accept: 'application/vnd.github+json',
        what: 'The GitHub releases request',
        maxBytes: MAX_PAGE_BYTES,
      });
      const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(body)) {
        throw new Error('GitHub releases response was not an array');
      }
      collected.push(...body);
      const next = nextPageUrl(headers.get('link'));
      if (next) assertApiUrl(next);
      url = next;
    }

    const releases = githubReleaseListSchema.parse(collected);
    assertReleaseUrlsTrusted(releases);
    return releases;
  }

  private request(url: string, options: { accept: string; what: string; maxBytes: number; signal?: AbortSignal }) {
    return requestBytes({
      request: (signal) => fetchAllowlisted(this.fetchFn, url, { headers: requestHeaders(this.userAgent, options.accept), signal }),
      what: options.what,
      maxBytes: options.maxBytes,
      signal: options.signal,
      delaysMs: this.retryDelaysMs,
    });
  }

  private async persistCache(): Promise<void> {
    await mkdir(path.dirname(this.cachePath), { recursive: true });
    const tmp = `${this.cachePath}.tmp`;
    await writeFile(tmp, JSON.stringify({ fetchedAt: this.fetchedAt, releases: this.releases }));
    await rename(tmp, this.cachePath);
  }

  /** Every installable release for `app`, newest first; null before any data has loaded. */
  releasesFor(app: SuiteAppId): AppRelease[] | null {
    if (!this.hasData) return null;
    return parseReleaseCatalog(this.releases, suiteApp(app));
  }

  /** Downloads and parses a release's updater metadata file for `platform`. */
  async metadataFor(release: AppRelease, platform: HostPlatform, signal?: AbortSignal): Promise<UpdateMetadata> {
    const fileName = updateMetadataFileNameFor(platform);
    const asset = release.assets.find((candidate) => candidate.name === fileName);
    if (!asset) {
      throw new Error(`Release ${release.tag} has no ${fileName} asset for ${platform}`);
    }

    // Read as bytes so a signed manifest can vouch for the file's exact
    // digest, then decode for parsing.
    const { bytes } = await this.request(asset.browser_download_url, {
      accept: 'application/octet-stream',
      what: `Downloading ${fileName}`,
      maxBytes: MAX_METADATA_BYTES,
      signal,
    });
    const metadata = parseUpdateMetadata(new TextDecoder().decode(bytes));
    return { ...metadata, sourceSha512: createHash('sha512').update(bytes).digest('base64') };
  }

  /**
   * Downloads one asset of `release` (a manifest or signature), bounded by
   * `maxBytes`; null when the release does not carry it.
   */
  async fetchReleaseAsset(release: AppRelease, name: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | null> {
    const asset = release.assets.find((candidate) => candidate.name === name);
    if (!asset) return null;
    if (asset.size > maxBytes) throw new Error(`Release asset ${name} is larger than ${maxBytes} bytes`);
    const { bytes } = await this.request(asset.browser_download_url, {
      accept: 'application/octet-stream',
      what: `Downloading ${name}`,
      maxBytes,
      signal,
    });
    return bytes;
  }
}
