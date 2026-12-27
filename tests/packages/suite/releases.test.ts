import { describe, expect, it } from 'vitest';
import { compareVersions, isSafeArtifactName, parseReleaseCatalog, selectInstallArtifact, SUITE_APP_IDS, suiteApp } from '@lumacast/suite';
import type { AppRelease, GitHubRelease, UpdateMetadata } from '@lumacast/suite';

it('lists LumaCloud first, then the apps it manages', () => {
  expect(SUITE_APP_IDS).toEqual(['cloud', 'cast', 'flux', 'recast']);
});

describe('release selection', () => {
  it('orders Flux revisions while rejecting revisions for stable-only apps', () => {
    expect(compareVersions('1.2.3+2', '1.2.3', suiteApp('flux').versionScheme)).toBeGreaterThan(0);
    expect(() => compareVersions('1.2.3+2', '1.2.3', suiteApp('cast').versionScheme)).toThrow();
  });

  it('refuses unsafe names and mismatched installer sizes', () => {
    for (const name of ['../installer.exe', 'folder\\installer.exe', 'C:installer.exe', 'bad\u0000.exe']) {
      expect(isSafeArtifactName(name)).toBe(false);
    }
    const name = 'LumaCast-1.2.3-x64-win.exe';
    const release: AppRelease = {
      app: 'cast', version: '1.2.3', tag: 'cast-v1.2.3', legacy: false,
      publishedAt: null, notesUrl: '', notes: null, assets: [{ name, size: 20, browser_download_url: 'https://example.invalid/installer' }],
    };
    const metadata: UpdateMetadata = {
      version: '1.2.3', path: name, sha512: 'digest', releaseDate: null,
      files: [{ url: name, size: 21, sha512: 'digest' }],
    };
    expect(() => selectInstallArtifact({ app: suiteApp('cast'), release, metadata, platform: 'win32', arch: 'x64' }))
      .toThrow(/size mismatch/);
  });
});

describe('release notes', () => {
  const release = (tag: string, body?: string | null): GitHubRelease => ({
    tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-18T10:00:00Z',
    html_url: `https://github.com/IT-PSAPE/LumaCast/releases/tag/${tag}`, body,
    assets: ['LumaCast-0.1.27-arm64-mac.zip', 'latest-mac.yml'].map((name) => ({ name, browser_download_url: `https://example.invalid/${name}`, size: 1 })),
  });

  it('keeps each release body as its notes, and none for an empty or missing body', () => {
    const releases = parseReleaseCatalog([
      release('cast-v0.1.27', '## What\'s new\n\n- Faster start-up\n'),
      release('cast-v0.1.26', '   '),
      release('cast-v0.1.20'),
    ], suiteApp('cast'));
    expect(releases.map((entry) => entry.notes)).toEqual(["## What's new\n\n- Faster start-up", null, null]);
  });

  it('cuts an oversized body', () => {
    const [entry] = parseReleaseCatalog([release('cast-v0.1.27', 'x'.repeat(50_000))], suiteApp('cast'));
    expect(entry?.notes?.length).toBe(10_001);
    expect(entry?.notes?.endsWith('…')).toBe(true);
  });
});

it('does not offer the retired Recast, released under the first v tags, as a LumaCast version', () => {
  const release = (tag: string, installer: string): GitHubRelease => ({
    tag_name: tag, draft: false, prerelease: false, published_at: '2026-04-20T10:00:00Z', html_url: 'https://github.com/x',
    assets: [installer, 'latest.yml'].map((name) => ({ name, browser_download_url: `https://example.invalid/${name}`, size: 1 })),
  });
  const releases = parseReleaseCatalog([release('v0.1.5', 'LumaCast-0.1.5-x64-win.exe'), release('v0.1.4', 'Recast-0.1.4-x64-win.exe')], suiteApp('cast'));
  expect(releases.map((entry) => entry.version)).toEqual(['0.1.5']);
});
