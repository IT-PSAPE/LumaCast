// @vitest-environment node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createNavigationPolicy,
  createSecureWebPreferences,
  describeUrlSchemeForLogging,
  isTrustedRendererUrl,
  resolveDevServerOrigin,
} from '../../../../packages/desktop/src/navigation-policy';

const file = path.resolve('/app/out/renderer/index.html');
const opts = { packagedRendererFile: file, devServerOrigin: 'http://localhost:5173' };

describe('createSecureWebPreferences', () => {
  it('is fully sandboxed and isolated', () => {
    expect(createSecureWebPreferences('/p.js')).toEqual({
      preload: '/p.js', sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true,
      allowRunningInsecureContent: false, experimentalFeatures: false,
    });
  });

  it('without a preload path returns the same posture with no preload key', () => {
    const { preload: _preload, ...expected } = createSecureWebPreferences('/p.js');
    const prefs = createSecureWebPreferences();
    expect(prefs).toEqual(expected);
    expect(prefs).not.toHaveProperty('preload');
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  });
});

describe('resolveDevServerOrigin', () => {
  it.each(['http://localhost:5173', 'http://127.0.0.1:1/x', 'http://[::1]:3000'])('trusts loopback %s', (u) => {
    expect(resolveDevServerOrigin(u)).toBe(new URL(u).origin);
  });
  it.each([undefined, null, '', 'nope', 'ftp://localhost', 'http://evil.com', 'http://u:p@localhost:1', 'file:///x'])('rejects %s', (u) => {
    expect(resolveDevServerOrigin(u as string | null | undefined)).toBeNull();
  });
});

describe('isTrustedRendererUrl', () => {
  it('trusts only the exact packaged file', () => {
    expect(isTrustedRendererUrl(pathToFileURL(file).href, opts)).toBe(true);
    expect(isTrustedRendererUrl(pathToFileURL('/tmp/attacker/out/renderer/index.html').href, opts)).toBe(false);
    expect(isTrustedRendererUrl('file://user:pw@/app/out/renderer/index.html', opts)).toBe(false);
  });
  it('trusts only the exact dev origin', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/a', opts)).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/a', opts)).toBe(false);
    expect(isTrustedRendererUrl('http://localhost:5173/a', { ...opts, devServerOrigin: null })).toBe(false);
    expect(isTrustedRendererUrl('http://u:p@localhost:5173/', opts)).toBe(false);
  });
  it.each(['', 'javascript:alert(1)', 'data:text/html,x', 'blob:http://localhost:5173/x', 'garbage'])('denies %s', (u) => {
    expect(isTrustedRendererUrl(u, opts)).toBe(false);
  });
});

describe('createNavigationPolicy', () => {
  it('denies everything by default', () => {
    const p = createNavigationPolicy();
    expect(p.isApprovedExternalUrl('https://github.com/x')).toBe(false);
    expect(p.isAllowedPopupUrl('about:blank')).toBe(false);
  });
  it('allows https approved origins by origin match only', () => {
    const p = createNavigationPolicy({ approvedExternalOrigins: ['https://github.com'], allowedPopupUrls: ['about:blank'] });
    expect(p.isApprovedExternalUrl('https://github.com/IT-PSAPE/LumaCast/releases')).toBe(true);
    expect(p.isApprovedExternalUrl('http://github.com/x')).toBe(false);
    expect(p.isApprovedExternalUrl('https://github.com.evil.com/')).toBe(false);
    expect(p.isApprovedExternalUrl('https://u:p@github.com/')).toBe(false);
    expect(p.isApprovedExternalUrl('')).toBe(false);
    expect(p.isApprovedExternalUrl('bad')).toBe(false);
    expect(p.isAllowedPopupUrl('about:blank')).toBe(true);
    expect(p.isAllowedPopupUrl('about:blank#x')).toBe(false);
  });
  it('refuses non-https or credentialed allow-list entries', () => {
    expect(() => createNavigationPolicy({ approvedExternalOrigins: ['http://x.com'] })).toThrow(/https/);
    expect(() => createNavigationPolicy({ approvedExternalOrigins: ['https://u:p@x.com'] })).toThrow(/credentials/);
  });
});

describe('describeUrlSchemeForLogging', () => {
  it('returns only the scheme', () => {
    expect(describeUrlSchemeForLogging('file:///secret/path')).toBe('file:');
    expect(describeUrlSchemeForLogging('x')).toBe('unparseable');
  });
});
