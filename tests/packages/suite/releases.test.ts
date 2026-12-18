import { describe, expect, it } from 'vitest';
import { compareVersions, isSafeArtifactName, selectInstallArtifact, suiteApp } from '@lumacast/suite';
import type { AppRelease, UpdateMetadata } from '@lumacast/suite';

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
      publishedAt: null, notesUrl: '', assets: [{ name, size: 20, browser_download_url: 'https://example.invalid/installer' }],
    };
    const metadata: UpdateMetadata = {
      version: '1.2.3', path: name, sha512: 'digest', releaseDate: null,
      files: [{ url: name, size: 21, sha512: 'digest' }],
    };
    expect(() => selectInstallArtifact({ app: suiteApp('cast'), release, metadata, platform: 'win32', arch: 'x64' }))
      .toThrow(/size mismatch/);
  });
});
