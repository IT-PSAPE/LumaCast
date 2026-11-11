import { describe, expect, it } from 'vitest';
import {
  assertAllowedUrl,
  assertApiUrl,
  fetchAllowlisted,
  isAllowedUrl,
  UntrustedUrlError,
} from '../../../../apps/cloud/main/suite/github-allowlist';

type Call = { url: string; headers: Record<string, string>; redirect?: string };

function scriptedFetch(routes: Record<string, { status: number; location?: string }>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
    const route = routes[url];
    if (!route) throw new Error(`unexpected URL ${url}`);
    return {
      ok: route.status < 400,
      status: route.status,
      headers: { get: (name: string) => (name.toLowerCase() === 'location' ? (route.location ?? null) : null) },
    } as unknown as Response;
  }) as typeof globalThis.fetch;
  return { fetchFn, calls };
}

describe('github allowlist', () => {
  it.each([
    'https://api.github.com/repos/IT-PSAPE/LumaCast/releases',
    'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/a.zip',
    'https://objects.githubusercontent.com/x',
    'https://release-assets.githubusercontent.com/x',
  ])('allows %s', (url) => {
    expect(isAllowedUrl(url)).toBe(true);
  });

  it.each([
    'http://api.github.com/x',
    'https://evil.example.com/x',
    'https://api.github.com.evil.com/x',
    'https://githubusercontent.com/x',
    'https://user:pass@github.com/x',
    'https://github.com:8443/x',
    'file:///etc/passwd',
    'not a url',
  ])('rejects %s as untrusted', (url) => {
    expect(() => assertAllowedUrl(url)).toThrow(UntrustedUrlError);
  });

  it('pagination targets must be on api.github.com', () => {
    expect(() => assertApiUrl('https://github.com/x')).toThrow(UntrustedUrlError);
    expect(assertApiUrl('https://api.github.com/x?page=2').hostname).toBe('api.github.com');
  });
});

describe('fetchAllowlisted', () => {
  it('sends Authorization only to api.github.com', async () => {
    const { fetchFn, calls } = scriptedFetch({
      'https://api.github.com/a': { status: 200 },
      'https://github.com/b': { status: 200 },
    });
    await fetchAllowlisted(fetchFn, 'https://api.github.com/a', { headers: { Authorization: 'Bearer t' } });
    await fetchAllowlisted(fetchFn, 'https://github.com/b', { headers: { Authorization: 'Bearer t' } });
    expect(calls[0]!.headers.Authorization).toBe('Bearer t');
    expect(calls[1]!.headers.Authorization).toBeUndefined();
  });

  it('follows redirects by hand, stripping Authorization on the first non-API hop', async () => {
    const { fetchFn, calls } = scriptedFetch({
      'https://api.github.com/asset': { status: 302, location: 'https://objects.githubusercontent.com/blob' },
      'https://objects.githubusercontent.com/blob': { status: 200 },
    });
    const response = await fetchAllowlisted(fetchFn, 'https://api.github.com/asset', {
      headers: { authorization: 'Bearer t', Accept: 'x' },
    });
    expect(response.status).toBe(200);
    expect(calls.map((c) => c.redirect)).toEqual(['manual', 'manual']);
    expect(calls[0]!.headers.Authorization).toBe('Bearer t');
    expect(calls[1]!.headers.Authorization).toBeUndefined();
    expect(Object.keys(calls[1]!.headers).map((k) => k.toLowerCase())).not.toContain('authorization');
    expect(calls[1]!.headers.Accept).toBe('x');
  });

  it('refuses a redirect to a host that is not allowed, without requesting it', async () => {
    const { fetchFn, calls } = scriptedFetch({
      'https://github.com/a': { status: 302, location: 'https://evil.example.com/steal' },
    });
    await expect(fetchAllowlisted(fetchFn, 'https://github.com/a')).rejects.toBeInstanceOf(UntrustedUrlError);
    expect(calls).toHaveLength(1);
  });

  it('refuses an https -> http downgrade redirect', async () => {
    const { fetchFn } = scriptedFetch({ 'https://github.com/a': { status: 301, location: 'http://github.com/a' } });
    await expect(fetchAllowlisted(fetchFn, 'https://github.com/a')).rejects.toBeInstanceOf(UntrustedUrlError);
  });

  it('refuses the initial URL when it is not allowed and never calls fetch', async () => {
    const { fetchFn, calls } = scriptedFetch({});
    await expect(fetchAllowlisted(fetchFn, 'https://evil.example.com/x')).rejects.toBeInstanceOf(UntrustedUrlError);
    expect(calls).toHaveLength(0);
  });

  it('gives up after too many redirects', async () => {
    const { fetchFn } = scriptedFetch({ 'https://github.com/loop': { status: 302, location: 'https://github.com/loop' } });
    await expect(fetchAllowlisted(fetchFn, 'https://github.com/loop')).rejects.toThrow(/Too many redirects/);
  });
});
