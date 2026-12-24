import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ZoomLiveService } from '../../../packages/stream-host/src/zoom-live';

vi.mock('electron', () => ({ safeStorage: {} }));

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'zoom-sign-in-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const granted = () => Response.json({ access_token: 'access-example', refresh_token: 'refresh-example', expires_in: 3600 });
const profile = () => Response.json({ id: 'user-example', display_name: 'Private Name', email: 'private@example.org' });

async function setup(allowSave = true) {
  const fetcher = vi.fn<typeof fetch>();
  let onOpen!: (url: string) => void;
  const opened = new Promise<string>((resolve) => { onOpen = resolve; });
  const service = new ZoomLiveService(directory, 'example-id', async (url) => onOpen(url), fetcher, {
    isEncryptionAvailable: vi.fn().mockReturnValueOnce(true).mockReturnValue(allowSave),
    encryptString: (text) => Buffer.from(text),
    decryptString: (data) => data.toString(),
  }, '', '', { appName: 'LumaCast', icon: '<svg/>' });
  const connection = service.connect();
  const auth = new URL(await opened);
  const url = new URL(auth.searchParams.get('redirect_uri')!);
  url.searchParams.set('code', 'code-example');
  url.searchParams.set('state', auth.searchParams.get('state')!);
  return { fetcher, service, connection, url };
}

async function readPage(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
  const html = await response.text();
  expect(html).toContain('data:image/svg+xml;base64,');
  expect(html).toContain('LumaCast');
  expect(html).toContain('Channels<span>›</span>Zoom');
  expect(html).not.toMatch(/YouTube|LumaStream|code-example|access-example|refresh-example|user-example|private/i);
  return html;
}

it('keeps the browser waiting until Zoom verifies the user and the app saves the account', async () => {
  const { connection, url, fetcher, service } = await setup();
  let resolveProfile!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => { resolveProfile = resolve; });
  fetcher.mockResolvedValueOnce(granted()).mockReturnValueOnce(delayed);
  const received = vi.fn();
  const page = fetch(url).then((response) => { received(); return response; });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(received).not.toHaveBeenCalled();
  expect(await service.getAccount()).toBeNull();
  resolveProfile(profile());
  const response = await page;
  expect(response.status).toBe(200);
  expect(await readPage(response)).toContain('<h1>Zoom connected</h1>');
  expect(await service.getAccount()).toEqual(await connection);
});

it.each(['denied', 'provider error', 'bad state', 'missing code', 'exchange', 'missing token', 'invalid expiry', 'profile', 'missing user', 'storage', 'abort'] as const)(
  'never confirms a Zoom connection on %s', async (mode) => {
    const { connection, url, fetcher, service } = await setup(mode !== 'storage');
    if (mode === 'denied') url.searchParams.set('error', 'access_denied');
    if (mode === 'provider error') url.searchParams.set('error', 'private-provider-error');
    if (mode === 'bad state') url.searchParams.set('state', 'invalid');
    if (mode === 'missing code') url.searchParams.delete('code');
    const rejected = () => Response.json({ message: 'private-provider-error' }, { status: 400 });
    fetcher.mockImplementationOnce(async () => {
      if (mode === 'exchange') return rejected();
      if (mode === 'missing token') return Response.json({});
      if (mode === 'invalid expiry') return Response.json({ access_token: 'access-example', refresh_token: 'refresh-example', expires_in: 'invalid' });
      return granted();
    }).mockImplementationOnce(async () => {
      if (mode === 'abort') { void service.disconnect(); return new Promise<Response>(() => {}); }
      if (mode === 'profile') return rejected();
      return mode === 'missing user' ? Response.json({}) : profile();
    });
    const [, response] = await Promise.all([expect(connection).rejects.toThrow(), fetch(url)]);
    expect(response.status).toBe(mode === 'denied' ? 200 : 400);
    const html = await readPage(response);
    expect(html).toContain(mode === 'denied' ? 'Sign-in cancelled' : 'Couldn’t connect Zoom');
    expect(html).not.toContain('Zoom connected');
    if (['denied', 'provider error', 'bad state', 'missing code'].includes(mode)) expect(fetcher).not.toHaveBeenCalled();
    expect(await service.getAccount()).toBeNull();
  },
);

it.each([
  ['meeting:write:meeting meeting:read:meeting meeting:update:meeting', true],
  ['meeting:write:meeting meeting:read:list_meetings', false],
])('knows whether Zoom lets the app edit meetings with %s', async (scope, canEditMeetings) => {
  const { connection, url, fetcher } = await setup();
  fetcher.mockResolvedValueOnce(Response.json({ access_token: 'access-example', refresh_token: 'refresh-example', expires_in: 3600, scope })).mockResolvedValueOnce(profile());
  await fetch(url);
  expect(await connection).toMatchObject({ canEditMeetings });
});
