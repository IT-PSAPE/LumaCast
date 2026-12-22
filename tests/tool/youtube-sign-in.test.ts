import { expect, it, vi } from 'vitest';
import { handleTokenRequest } from '../../tool/youtube-sign-in/api/token';
import { castReleaseConfiguration } from '../../packages/stream-host/script/cast-release-bundle.mjs';
import { youtubeTokenEndpoint } from '../../tool/youtube-sign-in/endpoint.mjs';

const origin = 'https://signin.example';
const endpoint = origin + '/youtube/token';
const config = { LUMASTREAM_GOOGLE_CLIENT_ID: 'desktop', LUMASTREAM_GOOGLE_CLIENT_SECRET: 'server-only' };
const exchange = {
  client_id: 'desktop', grant_type: 'authorization_code', code: 'fake-code',
  code_verifier: 'a'.repeat(43), redirect_uri: 'http://127.0.0.1:10373/oauth2callback',
};
const request = (body = new URLSearchParams(exchange)) => new Request(endpoint, { method: 'POST', body });

it.each(['win32', 'darwin', 'linux'])('checks the public endpoint before %s CI packaging', (platform) => {
  const env = {
    GITHUB_ACTIONS: 'true', LUMASTREAM_GOOGLE_CLIENT_ID: 'desktop', LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID: 'zoom',
    CAST_RELEASE_BUNDLE_PATH: 'fixture.zip', CAST_RELEASE_BUNDLE_SHA256: 'a'.repeat(64),
  };
  expect(() => castReleaseConfiguration(env, platform, 'x64')).toThrow('LUMACAST_YOUTUBE_TOKEN_ORIGIN');
  expect(castReleaseConfiguration({ ...env, LUMACAST_YOUTUBE_TOKEN_ORIGIN: origin }, platform, 'x64').localPath).toBe('fixture.zip');
  expect(youtubeTokenEndpoint(origin + '/')).toBe(endpoint);
});

it.each(['http://signin.example', 'https://user:password@signin.example', origin + '/path', origin + '?query', origin + '#hash', 'invalid'])(
  'rejects unsafe token destinations', (value) => expect(() => youtubeTokenEndpoint(value)).toThrow('HTTPS origin'),
);

it('refuses invalid request shapes and missing server configuration before contacting Google', async () => {
  const send = vi.fn<typeof fetch>();
  for (const patch of [
    { client_id: 'other' }, { client_secret: 'client-only' }, { grant_type: 'other' },
    { code: '' }, { scope: 'other' }, { code_verifier: 'short' }, { code: 'a'.repeat(17000) },
    { redirect_uri: 'https://example.com/' }, { redirect_uri: 'http://127.0.0.1:65536/oauth2callback' },
  ]) {
    const body = new URLSearchParams(exchange);
    for (const [key, value] of Object.entries(patch)) body.set(key, value);
    expect((await handleTokenRequest(request(body), config, send)).ok).toBe(false);
  }
  const oversized = request();
  expect((await handleTokenRequest(new Request(endpoint, {
    method: 'POST', headers: oversized.headers, body: 'é'.repeat(9000),
  }), config, send)).status).toBe(413);
  const duplicate = new URLSearchParams(exchange);
  duplicate.append('code', 'second');
  expect((await handleTokenRequest(request(duplicate), config, send)).status).toBe(400);
  const browser = request();
  browser.headers.set('origin', 'https://example.com');
  expect((await handleTokenRequest(browser, config, send)).ok).toBe(false);
  expect((await handleTokenRequest(new Request(endpoint), config, send)).status).toBe(405);
  expect((await handleTokenRequest(request(), { ...config, LUMASTREAM_GOOGLE_CLIENT_SECRET: '' }, send)).status).toBe(503);
  expect(send).not.toHaveBeenCalled();
});

it('only returns known errors or token fields and never exposes upstream diagnostics', async () => {
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: 'invalid_grant', error_description: 'private' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ error: 'private' }, { status: 401 }))
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce(Response.json({ access_token: 'example', other: 'private' }));
  for (const error of ['invalid_grant', 'server_error', 'server_error']) {
    const response = await handleTokenRequest(request(), config, send);
    expect(response.ok).toBe(false);
    expect(await response.json()).toEqual({ error });
  }
  expect(await (await handleTokenRequest(request(), config, send)).json()).toEqual({ access_token: 'example' });
});
