import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: { isPackaged: false },
  fromWebContents: vi.fn(),
  fetch: vi.fn(),
  stat: vi.fn(),
  stream: vi.fn(),
}));

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: { fromWebContents: electron.fromWebContents },
  net: { fetch: electron.fetch },
}));
vi.mock('@lumacast/desktop', async () => import('../../../packages/desktop/src/navigation-policy'));
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  const defaultFs = (original as unknown as { default: typeof import('node:fs') }).default;
  return {
    ...original,
    default: { ...defaultFs, promises: { ...original.promises, stat: electron.stat }, createReadStream: electron.stream },
  };
});

import {
  assertTrustedIpcSender, createForbiddenResponse, createNotFoundResponse, describeUrlSchemeForLogging,
  fetchLocalFileResponse, getDevServerUrl, isApprovedExternalUrl, isTrustedWebContentsUrl,
  resolveTrustedCastMediaRequest,
} from '../../../apps/cast/main/security';
import { PROVIDER_COPY } from '../../../apps/cast/renderer/screens/settings/assistant/provider-copy';
import { managedMediaRegistry, managedMediaUrl } from '../../../apps/cast/main/media-capability';
import { createNdiGpuWebPreferences, createWorkbenchWebPreferences } from '../../../apps/cast/main/web-preferences';

beforeEach(() => {
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173/app');
  electron.app.isPackaged = false;
  electron.stat.mockReset();
  electron.stream.mockReset();
  electron.fetch.mockReset();
  electron.fromWebContents.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  managedMediaRegistry.revokeAll();
});

describe('renderer trust', () => {
  it('only enables an unpackaged loopback dev server without credentials', () => {
    expect(getDevServerUrl()).toBe('http://localhost:5173/app');
    expect(isTrustedWebContentsUrl('http://localhost:5173/other')).toBe(true);
    for (const url of ['http://localhost:5174/', 'http://user@localhost:5173/', 'https://example.com/', 'file:///tmp/renderer/index.html', 'invalid']) {
      expect(isTrustedWebContentsUrl(url)).toBe(false);
    }
    vi.stubEnv('ELECTRON_RENDERER_URL', 'https://example.com/');
    expect(getDevServerUrl()).toBeNull();
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173/');
    electron.app.isPackaged = true;
    expect(getDevServerUrl()).toBeNull();
    expect(isTrustedWebContentsUrl('http://localhost:5173/')).toBe(false);
  });

  it('allows only approved external origins and logs schemes without paths', () => {
    expect(isApprovedExternalUrl('https://github.com/team/project?x=1')).toBe(true);
    expect(isApprovedExternalUrl('https://ndi.video/')).toBe(true);
    for (const url of ['https://github.com.evil.test/', 'http://github.com/', 'https://user@github.com/', 'file:///private/key', 'invalid']) {
      expect(isApprovedExternalUrl(url)).toBe(false);
    }
    expect(describeUrlSchemeForLogging('file:///private/key')).toBe('file:');
    expect(describeUrlSchemeForLogging('invalid')).toBe('unparseable');
  });

  it('opens the page where each assistant provider gives out keys', () => {
    const pages = PROVIDER_COPY.flatMap((provider) => (provider.keyPage ? [provider.keyPage.url] : []));
    expect(pages.filter((url) => !isApprovedExternalUrl(url))).toEqual([]);
  });

  it('requires a live window, its actual contents, and its trusted main frame', () => {
    const mainFrame = { url: 'http://localhost:5173/app' };
    const sender = { mainFrame, getURL: () => mainFrame.url, isDestroyed: () => false };
    const window = { webContents: sender, isDestroyed: () => false };
    const event = { sender, senderFrame: mainFrame };
    electron.fromWebContents.mockReturnValue(window);
    expect(() => assertTrustedIpcSender(event as never)).not.toThrow();
    expect(() => assertTrustedIpcSender({ ...event, senderFrame: { ...mainFrame } } as never)).toThrow('main frame');
    mainFrame.url = 'https://untrusted.test/';
    expect(() => assertTrustedIpcSender(event as never)).toThrow('sender URL');
    sender.getURL = () => 'http://localhost:5173/';
    expect(() => assertTrustedIpcSender(event as never)).toThrow('frame URL');
    electron.fromWebContents.mockReturnValue({ ...window, webContents: {} });
    expect(() => assertTrustedIpcSender(event as never)).toThrow('application window');
    electron.fromWebContents.mockReturnValue({ ...window, isDestroyed: () => true });
    expect(() => assertTrustedIpcSender(event as never)).toThrow('application window');
    electron.fromWebContents.mockReturnValue(window);
    sender.isDestroyed = () => true;
    expect(() => assertTrustedIpcSender(event as never)).toThrow('application window');
    electron.fromWebContents.mockReturnValue(null);
    expect(() => assertTrustedIpcSender(event as never)).toThrow('application window');
  });

  it('keeps isolated renderer preferences while enabling the intended GPU behavior', () => {
    expect(createWorkbenchWebPreferences('/preload.js')).toMatchObject({
      preload: '/preload.js', sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, backgroundThrottling: false,
    });
    expect(createNdiGpuWebPreferences('/gpu.js')).toMatchObject({
      preload: '/gpu.js', sandbox: true, offscreen: { useSharedTexture: true },
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    });
  });
});

describe('managed media requests', () => {
  it('enforces method, referrer, capability and media family', () => {
    const filePath = path.resolve('virtual', 'clip.mp4');
    const id = managedMediaRegistry.grant(filePath, 'video')!;
    const request = { url: managedMediaUrl(id), method: 'GET', referrer: '', headers: {} };
    expect(resolveTrustedCastMediaRequest(request)).toEqual({ ok: true, filePath });
    expect(resolveTrustedCastMediaRequest({ ...request, method: 'POST' }))
      .toEqual({ ok: false, reason: 'method-not-allowed' });
    expect(resolveTrustedCastMediaRequest({ ...request, headers: { Referer: 'https://untrusted.test/' } }))
      .toEqual({ ok: false, reason: 'untrusted-referrer' });
    expect(resolveTrustedCastMediaRequest({ ...request, referrer: 'https://untrusted.test/' }))
      .toEqual({ ok: false, reason: 'untrusted-referrer' });
    expect(resolveTrustedCastMediaRequest({
      ...request, method: 'HEAD', headers: new Headers({ referer: 'http://localhost:5173/', 'sec-fetch-dest': 'audio' }),
    })).toEqual({ ok: true, filePath });
    expect(resolveTrustedCastMediaRequest({ ...request, headers: { 'Sec-Fetch-Dest': 'image' } }))
      .toEqual({ ok: false, reason: 'use-mismatch' });
    managedMediaRegistry.revoke(id);
    expect(resolveTrustedCastMediaRequest(request)).toEqual({ ok: false, reason: 'revoked-id' });
    expect(resolveTrustedCastMediaRequest({ ...request, url: 'cast-media://%2Fprivate%2Ffile' }))
      .toEqual({ ok: false, reason: 'malformed-id' });
  });

  it('returns uncached CORS errors without leaking paths', async () => {
    const forbidden = createForbiddenResponse();
    const missing = createNotFoundResponse('Missing');
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get('access-control-allow-origin')).toBe('*');
    expect(forbidden.headers.get('cache-control')).toBe('no-store');
    expect(await forbidden.text()).toBe('Forbidden');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('Missing');
  });
});

describe('local media responses', () => {
  const stats = { size: 10, mtimeMs: 1000, mtime: new Date(1000) } as fs.Stats;
  const request = (headers: Record<string, string>, method = 'GET') => ({
    url: 'cast-media://id', referrer: '', method, headers,
  });
  beforeEach(() => {
    electron.stat.mockResolvedValue(stats);
    electron.stream.mockImplementation((_path: string, { start, end }: { start: number; end: number }) =>
      Readable.from([Buffer.from('0123456789').subarray(start, end + 1)]));
    electron.fetch.mockResolvedValue(new Response('0123456789'));
  });

  it('serves complete files and HEAD with cache metadata', async () => {
    const filePath = path.resolve('virtual', 'clip.MP4');
    const response = await fetchLocalFileResponse(filePath);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('etag')).toBe('W/"10-1000"');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.text()).toBe('0123456789');
    expect(electron.fetch).toHaveBeenCalledWith(pathToFileURL(filePath).href, { method: 'GET' });
    const head = await fetchLocalFileResponse('/virtual/file.unknown', request({ range: 'bytes=0-2' }, 'HEAD'));
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('10');
    expect(head.headers.get('content-type')).toBe('application/octet-stream');
    expect(await head.text()).toBe('');
    expect(electron.stream).not.toHaveBeenCalled();
  });

  it.each([
    ['webm', 'video/webm'], ['mov', 'video/quicktime'], ['m4v', 'video/x-m4v'],
    ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['aac', 'audio/aac'], ['ogg', 'audio/ogg'],
    ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'],
  ])('declares the content type of %s files', async (extension, contentType) => {
    const response = await fetchLocalFileResponse(path.resolve('virtual', 'file.' + extension), request({}, 'HEAD'));
    expect(response.headers.get('content-type')).toBe(contentType);
  });

  it.each([
    ['bytes=2-4', 'bytes 2-4/10', '234'],
    ['bytes=8-', 'bytes 8-9/10', '89'],
    ['bytes=-3', 'bytes 7-9/10', '789'],
    ['bytes=-99', 'bytes 0-9/10', '0123456789'],
    ['bytes=8-99', 'bytes 8-9/10', '89'],
  ])('serves a single range %s', async (range, contentRange, body) => {
    const response = await fetchLocalFileResponse('/virtual/audio.wav', request({ Range: range }));
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(await response.text()).toBe(body);
  });

  it.each(['bytes=-0', 'bytes=10-', 'bytes=5-2', 'bytes=0-1,3-4', 'nonsense', 'bytes=-'])(
    'rejects an invalid range %s', async (range) => {
      const response = await fetchLocalFileResponse('/virtual/audio.wav', request({ range }));
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe('bytes */10');
    },
  );

  it('rejects suffix ranges for empty files', async () => {
    electron.stat.mockResolvedValue({ ...stats, size: 0 });
    const response = await fetchLocalFileResponse(path.resolve('virtual', 'empty.wav'), request({ range: 'bytes=-1' }));
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */0');
    expect(electron.stream).not.toHaveBeenCalled();
  });

  it('honors validators and falls back to a full response for stale ranges', async () => {
    const cached = await fetchLocalFileResponse('/virtual/photo.png', request({ 'If-None-Match': '"other", W/"10-1000"' }));
    expect(cached.status).toBe(304);
    const star = await fetchLocalFileResponse('/virtual/photo.png', request({ 'if-none-match': '*' }));
    expect(star.status).toBe(304);
    for (const validator of ['W/"10-1000"', 'invalid', new Date(0).toUTCString()]) {
      const response = await fetchLocalFileResponse('/virtual/photo.png', request({ range: 'bytes=0-1', 'if-range': validator }));
      expect(response.status).toBe(200);
    }
    const partial = await fetchLocalFileResponse('/virtual/photo.png', request({
      range: 'bytes=0-1', 'if-range': new Date(2000).toUTCString(),
    }));
    expect(partial.status).toBe(206);
    expect(await partial.text()).toBe('01');
  });

  it('coalesces simultaneous stats and retries after a failure', async () => {
    await Promise.all([
      fetchLocalFileResponse('/virtual/clip.mp3', request({}, 'HEAD')),
      fetchLocalFileResponse('/virtual/clip.mp3', request({}, 'HEAD')),
    ]);
    expect(electron.stat).toHaveBeenCalledTimes(1);
    electron.stat.mockRejectedValueOnce(new Error('missing'));
    await expect(fetchLocalFileResponse('/virtual/missing')).rejects.toThrow('missing');
    await expect(fetchLocalFileResponse('/virtual/missing', request({}, 'HEAD'))).resolves.toMatchObject({ status: 200 });
  });
});
