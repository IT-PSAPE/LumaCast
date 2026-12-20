import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { YouTubeLiveService } from '../../../packages/stream-host/src/youtube-live';
import { providerErrorMessage } from '../../../packages/stream-studio/src/shared/provider-error';

vi.mock('electron', () => ({ safeStorage: {} }));

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'youtube-sign-in-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text),
  decryptString: (data: Buffer) => data.toString(),
};
const granted = () => Response.json({ access_token: 'access-example', refresh_token: 'refresh-example', expires_in: 60 });
const channel = () => Response.json({ items: [{ id: 'id', snippet: { title: 'Example' } }] });

async function setup(options: { clientSecret?: string; allowSave?: boolean } = {}) {
  const fetcher = vi.fn<typeof fetch>();
  let onOpen!: (url: string) => void;
  const opened = new Promise<string>((resolve) => { onOpen = resolve; });
  const open = async (url: string) => onOpen(url);
  const service = new YouTubeLiveService(directory, {} as never, 'example-id', open, fetcher, {
    ...storage, isEncryptionAvailable: vi.fn().mockReturnValueOnce(true).mockReturnValue(options.allowSave ?? true),
  }, { appName: 'LumaCast', clientSecret: options.clientSecret });
  const connection = service.connect();
  const auth = new URL(await opened);
  const url = new URL(auth.searchParams.get('redirect_uri')!);
  url.searchParams.set('code', 'code-example');
  url.searchParams.set('state', auth.searchParams.get('state')!);
  return { fetcher, service, connection, url, auth };
}

it('waits for the channel and secure storage before confirming in the browser, then authenticates refresh', async () => {
  const { connection, url, fetcher, auth, service } = await setup({ clientSecret: 'credential-example' });
  let resolveChannel!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => { resolveChannel = resolve; });
  fetcher.mockResolvedValueOnce(granted()).mockReturnValueOnce(delayed);
  const received = vi.fn();
  const page = fetch(url).then(async (res) => {
    received();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    return res.text();
  });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(received).not.toHaveBeenCalled();
  expect(auth.href).not.toContain('credential-example');
  const exchange = fetcher.mock.calls[0]![1]!.body as URLSearchParams;
  expect(exchange.get('client_secret')).toBe('credential-example');
  expect(exchange.get('redirect_uri')).toBe(auth.searchParams.get('redirect_uri'));
  expect(createHash('sha256').update(exchange.get('code_verifier')!).digest('base64url')).toBe(auth.searchParams.get('code_challenge'));
  resolveChannel(channel());
  const html = await page;
  expect(html).toContain('<h1>YouTube connected</h1>');
  expect(html).toContain('LumaCast');
  expect(html).not.toMatch(/code-example|credential-example|access-example|refresh-example/);
  expect(await service.getAccount()).toEqual(await connection);
  fetcher.mockResolvedValueOnce(Response.json({ access_token: 'new-access' })).mockResolvedValueOnce(Response.json({ items: [] }));
  await expect(service.listBroadcasts()).resolves.toEqual([]);
  const refresh = fetcher.mock.calls[2]![1]!.body as URLSearchParams;
  expect(refresh.get('refresh_token')).toBe('refresh-example');
  expect(refresh.get('client_secret')).toBe('credential-example');
});

it.each([
  ['invalid_request', 'client_secret is missing.', 'missing client secret', 'client configuration'],
  ['invalid_grant', 'private auth code', 'invalid_grant', 'rejected the sign-in code'],
  ['private error', 'private content', 'unexpected response', 'could not complete sign-in'],
])('reports %s in the app without leaking credentials or claiming success', async (error, description, reason, display) => {
  const { connection, url, fetcher, service } = await setup();
  fetcher.mockResolvedValueOnce(Response.json({ error, error_description: description }, { status: 400 }));
  const [failure, response] = await Promise.all([connection.catch((e: Error) => e), fetch(url)]);
  expect(failure).toEqual(new Error(`Google token exchange failed (400, ${reason}).`));
  expect(providerErrorMessage('YouTube', failure, '')).toContain(display);
  expect((fetcher.mock.calls[0]![1]!.body as URLSearchParams).has('client_secret')).toBe(false);
  expect(response.status).toBe(400);
  const html = await response.text();
  expect(html).toContain('Couldn’t connect YouTube');
  expect(html).not.toMatch(/YouTube connected|private|code-example|client_secret/);
  expect(await service.getAccount()).toBeNull();
});

it.each(['denied', 'bad state', 'missing channel', 'storage', 'abort'] as const)('reports %s without a successful browser result', async (mode) => {
  const { connection, url, fetcher, service } = await setup({ allowSave: mode !== 'storage' });
  if (mode === 'denied') url.searchParams.set('error', 'access_denied');
  if (mode === 'bad state') url.searchParams.set('state', 'invalid');
  fetcher.mockResolvedValueOnce(granted()).mockImplementationOnce(async () => {
    if (mode === 'abort') { void service.disconnect(); return new Promise<Response>(() => {}); }
    return mode === 'missing channel' ? Response.json({ items: [] }) : channel();
  });
  const [, response] = await Promise.all([expect(connection).rejects.toThrow(), fetch(url)]);
  expect(await response.text()).toContain(mode === 'denied' ? 'Sign-in cancelled' : 'Couldn’t connect YouTube');
  if (mode === 'denied' || mode === 'bad state') expect(fetcher).not.toHaveBeenCalled();
  expect(await service.getAccount()).toBeNull();
});
