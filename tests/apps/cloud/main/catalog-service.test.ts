import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitHubRelease } from '@lumacast/suite';
import { CatalogService } from '../../../../apps/cloud/main/suite/catalog-service';

const PAGE_1_URL = 'https://api.github.com/repos/IT-PSAPE/LumaCast/releases?per_page=100';
const PAGE_2_URL = 'https://api.github.com/repos/IT-PSAPE/LumaCast/releases?per_page=100&page=2';

const RELEASE_1_2_0: GitHubRelease = {
  tag_name: 'cast-v1.2.0',
  draft: false,
  prerelease: false,
  published_at: '2026-02-01T00:00:00.000Z',
  html_url: 'https://github.com/IT-PSAPE/LumaCast/releases/tag/cast-v1.2.0',
  assets: [
    { name: 'latest-mac.yml', browser_download_url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/latest-mac.yml', size: 300 },
    { name: 'LumaCast-1.2.0-arm64-mac.zip', browser_download_url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/1.2.0.zip', size: 1000 },
  ],
};

const RELEASE_1_1_0: GitHubRelease = {
  tag_name: 'cast-v1.1.0',
  draft: false,
  prerelease: false,
  published_at: '2026-01-01T00:00:00.000Z',
  html_url: 'https://github.com/IT-PSAPE/LumaCast/releases/tag/cast-v1.1.0',
  assets: [
    { name: 'latest-mac.yml', browser_download_url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/1.1.0/latest-mac.yml', size: 300 },
    { name: 'LumaCast-1.1.0-arm64-mac.zip', browser_download_url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/1.1.0.zip', size: 900 },
  ],
};

function jsonResponse(body: unknown, link?: string): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: (name: string) => (name.toLowerCase() === 'link' ? (link ?? null) : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function textResponse(body: string): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    json: async () => JSON.parse(body),
    text: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  } as unknown as Response;
}

function pagedFetch(): typeof globalThis.fetch {
  return (async (input: unknown) => {
    const url = String(input);
    if (url === PAGE_1_URL) {
      return jsonResponse([RELEASE_1_2_0], `<${PAGE_2_URL}>; rel="next"`);
    }
    if (url === PAGE_2_URL) {
      return jsonResponse([RELEASE_1_1_0]);
    }
    throw new Error(`unexpected URL: ${url}`);
  }) as typeof globalThis.fetch;
}

let dir: string;
let cachePath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lumacloud-catalog-'));
  cachePath = path.join(dir, 'catalog-cache.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('apps/cloud CatalogService', () => {
  it('is idle with no data before anything loads', () => {
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test' });
    expect(catalog.status).toBe('idle');
    expect(catalog.releasesFor('cast')).toBeNull();
  });

  it('follows Link: rel="next" pagination and merges every page', async () => {
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: pagedFetch() });
    await catalog.refresh();

    expect(catalog.status).toBe('ready');
    expect(catalog.error).toBeNull();
    expect(catalog.fetchedAt).not.toBeNull();

    const releases = catalog.releasesFor('cast');
    expect(releases).not.toBeNull();
    expect(releases!.map((release) => release.version)).toEqual(['1.2.0', '1.1.0']);
  });

  it('writes the merged catalog to the cache file', async () => {
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: pagedFetch() });
    await catalog.refresh();

    const cached = JSON.parse(await readFile(cachePath, 'utf8'));
    expect(cached.fetchedAt).toBe(catalog.fetchedAt);
    expect(cached.releases).toHaveLength(2);
    expect(cached.releases.map((r: GitHubRelease) => r.tag_name).sort()).toEqual(['cast-v1.1.0', 'cast-v1.2.0']);
  });

  it('loads a previously written cache without any fetch', async () => {
    const first = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: pagedFetch() });
    await first.refresh();

    const second = new CatalogService({
      cachePath,
      userAgent: 'LumaCloud/test',
      fetch: (() => {
        throw new Error('load() must not fetch');
      }) as unknown as typeof globalThis.fetch,
    });
    await second.load();

    expect(second.status).toBe('ready');
    expect(second.releasesFor('cast')?.map((r) => r.version)).toEqual(['1.2.0', '1.1.0']);
  });

  it('keeps the existing catalog and reports the error when a refresh fails', async () => {
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: pagedFetch() });
    await catalog.refresh();
    const fetchedAtBeforeFailure = catalog.fetchedAt;

    const failing = new CatalogService({
      cachePath,
      userAgent: 'LumaCloud/test',
      fetch: (async () => {
        throw new Error('network down');
      }) as unknown as typeof globalThis.fetch,
    });
    await failing.load();
    await failing.refresh();

    expect(failing.status).toBe('error');
    expect(failing.error).toContain('network down');
    // The cache loaded before the failed refresh is untouched.
    expect(failing.fetchedAt).toBe(fetchedAtBeforeFailure);
    expect(failing.releasesFor('cast')?.map((r) => r.version)).toEqual(['1.2.0', '1.1.0']);
  });

  it('metadataFor records the SHA-512 of the metadata file bytes for the signed manifest to vouch for', async () => {
    const yaml = 'version: 1.2.0\nfiles:\n  - url: a\n    sha512: ' + 'A'.repeat(86) + '==\n    size: 1\npath: a\nsha512: ' + 'A'.repeat(86) + '==\n';
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: (async () => textResponse(yaml)) as typeof globalThis.fetch });
    const release = { app: 'cast' as const, version: '1.2.0', tag: 'cast-v1.2.0', legacy: false, publishedAt: null, notesUrl: RELEASE_1_2_0.html_url, assets: RELEASE_1_2_0.assets };
    const metadata = await catalog.metadataFor(release, 'darwin');
    expect(metadata.sourceSha512).toBe(createHash('sha512').update(yaml).digest('base64'));
  });

  it('fetchReleaseAsset returns an asset the release carries, null for one it does not, and refuses an oversized one', async () => {
    const asset = { name: 'suite-manifest.json', browser_download_url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.2.0/suite-manifest.json', size: 5 };
    const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: (async () => textResponse('hello')) as typeof globalThis.fetch });
    const release = { app: 'cast' as const, version: '1.2.0', tag: 'cast-v1.2.0', legacy: false, publishedAt: null, notesUrl: RELEASE_1_2_0.html_url, assets: [asset] };
    expect(new TextDecoder().decode((await catalog.fetchReleaseAsset(release, 'suite-manifest.json', 100))!)).toBe('hello');
    expect(await catalog.fetchReleaseAsset(release, 'suite-manifest.json.sig', 100)).toBeNull();
    await expect(catalog.fetchReleaseAsset(release, 'suite-manifest.json', 4)).rejects.toThrow(/larger than/);
  });

  it('metadataFor downloads and parses the release update-metadata asset', async () => {
    const yaml = [
      'version: 1.2.0',
      'files:',
      '  - url: LumaCast-1.2.0-arm64-mac.zip',
      '    sha512: ' + 'A'.repeat(86) + '==',
      '    size: 1000',
      'path: LumaCast-1.2.0-arm64-mac.zip',
      'sha512: ' + 'A'.repeat(86) + '==',
      "releaseDate: '2026-02-01T00:00:00.000Z'",
      '',
    ].join('\n');

    const catalog = new CatalogService({
      cachePath,
      userAgent: 'LumaCloud/test',
      fetch: (async (input: unknown) => {
        expect(String(input)).toBe('https://github.com/IT-PSAPE/LumaCast/releases/download/latest-mac.yml');
        return textResponse(yaml);
      }) as typeof globalThis.fetch,
    });

    const release = {
      app: 'cast' as const,
      version: '1.2.0',
      tag: 'cast-v1.2.0',
      legacy: false,
      publishedAt: RELEASE_1_2_0.published_at,
      notesUrl: RELEASE_1_2_0.html_url,
      assets: RELEASE_1_2_0.assets,
    };

    const metadata = await catalog.metadataFor(release, 'darwin');
    expect(metadata.version).toBe('1.2.0');
    expect(metadata.files).toEqual([
      { url: 'LumaCast-1.2.0-arm64-mac.zip', sha512: 'A'.repeat(86) + '==', size: 1000 },
    ]);
    expect(metadata.sha512).toBe('A'.repeat(86) + '==');
  });

  describe('network trust', () => {
    const withToken = async (run: () => Promise<void>) => {
      const previous = process.env.GITHUB_TOKEN;
      process.env.GITHUB_TOKEN = 'secret-token';
      try {
        await run();
      } finally {
        if (previous === undefined) delete process.env.GITHUB_TOKEN;
        else process.env.GITHUB_TOKEN = previous;
      }
    };

    it('sends the token to api.github.com only, never to a release asset host', async () => {
      await withToken(async () => {
        const seen: Array<{ url: string; auth: string | undefined }> = [];
        const fetchFn = (async (input: unknown, init?: RequestInit) => {
          const url = String(input);
          seen.push({ url, auth: (init?.headers as Record<string, string>).Authorization });
          return url.startsWith('https://api.github.com')
            ? jsonResponse([RELEASE_1_2_0])
            : textResponse('version: 1.2.0\nfiles:\n  - url: a\n    sha512: ' + 'A'.repeat(86) + '==\n    size: 1\npath: a\nsha512: ' + 'A'.repeat(86) + '==\n');
        }) as typeof globalThis.fetch;
        const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: fetchFn });
        await catalog.refresh();
        const release = catalog.releasesFor('cast')![0]!;
        await catalog.metadataFor(release, 'darwin');
        expect(seen[0]).toEqual({ url: PAGE_1_URL, auth: 'Bearer secret-token' });
        expect(seen[1]!.url).toContain('https://github.com/');
        expect(seen[1]!.auth).toBeUndefined();
      });
    });

    it('refuses to follow a Link header to another host (and never sends the token there)', async () => {
      await withToken(async () => {
        const urls: string[] = [];
        const fetchFn = (async (input: unknown) => {
          urls.push(String(input));
          return jsonResponse([RELEASE_1_2_0], '<https://evil.example.com/releases?page=2>; rel="next"');
        }) as typeof globalThis.fetch;
        const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: fetchFn });
        await catalog.refresh();
        expect(catalog.status).toBe('error');
        expect(catalog.error).toMatch(/untrusted URL/);
        expect(urls).toEqual([PAGE_1_URL]);
      });
    });

    it('refuses a Link header that points at an allowed host that is not the API', async () => {
      const fetchFn = (async () =>
        jsonResponse([RELEASE_1_2_0], '<https://github.com/IT-PSAPE/LumaCast/releases?page=2>; rel="next"')) as unknown as typeof globalThis.fetch;
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: fetchFn });
      await catalog.refresh();
      expect(catalog.status).toBe('error');
    });

    it('rejects a fetched catalog whose asset URL is on an unknown host', async () => {
      const tampered = {
        ...RELEASE_1_2_0,
        assets: [{ name: 'x.zip', browser_download_url: 'https://evil.example.com/x.zip', size: 1 }],
      };
      const fetchFn = (async () => jsonResponse([tampered])) as unknown as typeof globalThis.fetch;
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: fetchFn });
      await catalog.refresh();
      expect(catalog.status).toBe('error');
      expect(catalog.releasesFor('cast')).toBeNull();
    });

    it('treats a cache pointing at another repository on github.com as tampering', async () => {
      const foreign = {
        ...RELEASE_1_2_0,
        assets: [
          {
            name: 'LumaCast-1.2.0-arm64-mac.zip',
            browser_download_url: 'https://github.com/attacker/LumaCast/releases/download/cast-v1.2.0/LumaCast-1.2.0-arm64-mac.zip',
            size: 1,
          },
        ],
      };
      await writeFile(cachePath, JSON.stringify({ fetchedAt: '2026-01-01T00:00:00.000Z', releases: [foreign] }));
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test' });
      await catalog.load();
      expect(catalog.status).toBe('idle');
      expect(catalog.releasesFor('cast')).toBeNull();
    });

    it('rejects a fetched catalog whose asset URL is in another repository', async () => {
      const foreign = {
        ...RELEASE_1_2_0,
        html_url: 'https://github.com/attacker/LumaCast/releases/tag/cast-v1.2.0',
      };
      const fetchFn = (async () => jsonResponse([foreign])) as unknown as typeof globalThis.fetch;
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: fetchFn });
      await catalog.refresh();
      expect(catalog.status).toBe('error');
      expect(catalog.error).toMatch(/suite repository/);
    });

    it('treats a cache with an unknown host as tampering and ignores it whole', async () => {
      const tampered = {
        fetchedAt: '2026-01-01T00:00:00.000Z',
        releases: [
          RELEASE_1_2_0,
          { ...RELEASE_1_1_0, assets: [{ name: 'x', browser_download_url: 'http://github.com/x', size: 1 }] },
        ],
      };
      await writeFile(cachePath, JSON.stringify(tampered));
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test' });
      await catalog.load();
      expect(catalog.status).toBe('idle');
      expect(catalog.releasesFor('cast')).toBeNull();
    });

    it('ignores a cache that does not match the schema', async () => {
      await writeFile(cachePath, JSON.stringify({ fetchedAt: 1, releases: 'nope' }));
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test' });
      await catalog.load();
      expect(catalog.status).toBe('idle');
    });

    it('rejects a metadata asset URL on an unknown host', async () => {
      const catalog = new CatalogService({ cachePath, userAgent: 'LumaCloud/test', fetch: (async () => {
        throw new Error('must not fetch');
      }) as unknown as typeof globalThis.fetch });
      await expect(
        catalog.metadataFor(
          {
            app: 'cast',
            version: '1.2.0',
            tag: 'cast-v1.2.0',
            legacy: false,
            publishedAt: null,
            notesUrl: RELEASE_1_2_0.html_url,
            assets: [{ name: 'latest-mac.yml', browser_download_url: 'https://evil.example.com/latest-mac.yml', size: 1 }],
          },
          'darwin',
        ),
      ).rejects.toThrow(/untrusted URL/);
    });
  });
});
