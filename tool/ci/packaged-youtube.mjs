// Opt-in test for a packaged Cast executable. Only deliberately invalid grants
// reach the service. The successful account and broadcasts are local fixtures.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { profileLaunchConfig } from './launch-smoke.mjs';
import { youtubeTokenEndpoint } from '../youtube-sign-in/endpoint.mjs';

const endpoint = youtubeTokenEndpoint(process.env.LUMACAST_YOUTUBE_TOKEN_ORIGIN);
const clientId = process.env.LUMACAST_GOOGLE_CLIENT_ID;
assert(endpoint && clientId && process.argv[2], 'Set the public build variables and specify the packaged executable.');
const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-youtube-'));
const profile = profileLaunchConfig(directory);
const env = { ...process.env, ...profile.env };
if (process.platform === 'darwin') env.HOME = process.env.HOME; // Keep the macOS login keychain available.
for (const key of Object.keys(env)) {
  if (/^LUMACAST_GOOGLE_|^LUMACAST_YOUTUBE_|^ELECTRON_RENDERER_URL$/.test(key)) delete env[key];
}

let instance;
try {
  instance = await electron.launch({ executablePath: path.resolve(process.argv[2]), args: profile.args, env });
  await instance.evaluate(({ app, shell, safeStorage }, { endpoint, clientId }) => {
    if (!app.isPackaged) throw Error('Expected a packaged build');
    if (!safeStorage.isEncryptionAvailable()) throw Error('OS credential storage is unavailable');
    const send = globalThis.fetch;
    const check = globalThis.youtubeTest = { requests: [], callback: null, fixture: false };
    shell.openExternal = async (target) => {
      const url = new URL(target);
      const params = url.searchParams;
      const callback = new URL(params.get('redirect_uri'));
      if (url.origin !== 'https://accounts.google.com' || params.get('client_id') !== clientId
          || params.get('code_challenge_method') !== 'S256' || !params.get('code_challenge') || !params.get('state')
          || callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || callback.pathname !== '/oauth2callback') {
        throw Error('Unexpected OAuth request');
      }
      callback.searchParams.set('state', params.get('state'));
      callback.searchParams.set('code', 'invalid-for-packaging-test');
      check.callback = send(callback, { redirect: 'error' }).then(async (response) => {
        const html = await response.text();
        const title = check.fixture ? 'YouTube connected' : 'Couldn’t connect YouTube';
        return response.status === (check.fixture ? 200 : 400) && html.includes('<title>' + title);
      });
    };
    globalThis.fetch = async (url, options) => {
      if (String(url) === endpoint) {
        const form = new URLSearchParams(options.body);
        if (form.has('client_secret') || form.get('client_id') !== clientId) throw Error('Unexpected client configuration');
        const grant = form.get('grant_type');
        check.requests.push(grant);
        if (!check.fixture) {
          if (grant !== 'authorization_code' || form.get('code') !== 'invalid-for-packaging-test') throw Error('Unexpected live request');
          return send(url, options);
        }
        if (grant === 'refresh_token' && form.get('refresh_token') === 'fixture-refresh') {
          return Response.json({ access_token: 'fixture-updated', expires_in: 3600 });
        }
        if (grant === 'authorization_code') {
          return Response.json({ access_token: 'fixture-first', refresh_token: 'fixture-refresh', expires_in: 60 });
        }
        throw Error('Unexpected grant');
      }
      if (check.fixture && String(url).startsWith('https://www.googleapis.com/youtube/v3/')) {
        const resource = new URL(url).pathname.split('/').pop();
        check.requests.push(resource);
        if (resource === 'channels') return Response.json({ items: [{ id: 'local', snippet: { title: 'Fixture channel' } }] });
        if (resource === 'liveBroadcasts' && new Headers(options.headers).get('authorization') === 'Bearer fixture-updated') {
          return Response.json({ items: [] });
        }
        throw Error('Unexpected YouTube request');
      }
      return send(url, options);
    };
  }, { clientId, endpoint });

  const page = await instance.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Channels' }).click();
  const account = page.getByRole('region', { name: 'YouTube account' });
  const connect = account.getByRole('button', { name: 'Connect', exact: true });
  const callbackOK = () => instance.evaluate(() => globalThis.youtubeTest.callback);
  const requests = () => instance.evaluate(() => globalThis.youtubeTest.requests);
  await connect.click();
  await account.getByText(/Google rejected the sign-in code/).waitFor();
  assert(await callbackOK());
  assert.deepEqual(await requests(), ['authorization_code']);
  console.log('Packaged Connect reached the hosted service. Invalid code rejected by Google and shown in Settings.');

  await instance.evaluate(() => { globalThis.youtubeTest.fixture = true; globalThis.youtubeTest.callback = null; });
  await connect.click();
  await account.getByText('Fixture channel').waitFor();
  await account.getByRole('button', { name: 'Disconnect', exact: true }).waitFor();
  assert(await callbackOK());
  // The list takes a second request, which may still be on its way.
  assert.deepEqual((await requests()).slice(0, 5), ['authorization_code', 'authorization_code', 'channels', 'refresh_token', 'liveBroadcasts']);
  const auth = await readFile(path.join(directory, 'stream', 'youtube-auth.json'), 'utf8');
  assert(JSON.parse(auth).encrypted && !auth.includes('fixture-'));
  console.log('Fixture connected. Verified OS storage, refresh and scheduled broadcast lookup.');
} finally {
  // Skip the live-workspace beforeunload dialog, as in launch-smoke.
  if (instance) {
    await instance.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await instance.close().catch(() => {});
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
