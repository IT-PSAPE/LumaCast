import { createHash, randomBytes } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppRelease } from '@lumacast/suite';
import type { OperationProgress } from '../../../apps/cloud/shared/desktop-api';
import type { PlatformAdapter } from '../../../apps/cloud/main/platform/adapter';
import { CatalogService } from '../../../apps/cloud/main/suite/catalog-service';
import { downloadArtifact, type DownloadArtifactOptions } from '../../../apps/cloud/main/suite/download';
import { sweepDownloads } from '../../../apps/cloud/main/suite/download-sweep';
import { OperationQueue } from '../../../apps/cloud/main/suite/operations';

const SIZE = 300_000;
const HALF = SIZE / 2;
const data = randomBytes(SIZE);
const expectedSha512 = createHash('sha512').update(data).digest('base64');
const url = 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v0.3.0/LumaCast-0.3.0-linux.AppImage';

type Reply = (request: http.IncomingMessage, response: http.ServerResponse, from: number) => void;
let server: http.Server;
let folder: string;
let destination: string;
let replies: Reply[];
/** The Range header of every request, in order. */
let ranges: Array<string | undefined>;

const localFetch: typeof fetch = (_url, init) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, init);

/** Sends everything from the asked-for byte, or up to `end` before the connection drops. */
const send = (end = SIZE): Reply => (_request, response, from) => {
  response.writeHead(from ? 206 : 200, { 'content-length': SIZE - from, ...(from ? { 'content-range': `bytes ${from}-${SIZE - 1}/${SIZE}` } : {}) });
  if (end === SIZE) response.end(data.subarray(from));
  else response.write(data.subarray(from, end), () => setTimeout(() => response.destroy(), 20));
};
const status = (code: number): Reply => (_request, response) => { response.writeHead(code).end('no'); };

const download = (options: Partial<DownloadArtifactOptions> = {}) =>
  downloadArtifact({ url, destination, expectedSha512, expectedSize: SIZE, fetch: localFetch, retryDelaysMs: [1, 1], ...options });
const name = 'LumaCast-0.3.0-linux.AppImage';
const castMetadata = async () => ({ version: '0.3.0', files: [{ url: name, sha512: expectedSha512, size: SIZE }], path: name, sha512: expectedSha512, releaseDate: null });
function castQueue(metadataFor: (...args: unknown[]) => ReturnType<typeof castMetadata> = castMetadata) {
  const queue = new OperationQueue({
    downloadsDir: folder, platform: 'linux', arch: 'x64', fetch: localFetch,
    discover: async () => null,
    settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [] }) },
    catalog: { releasesFor: () => [{ app: 'cast', version: '0.3.0', tag: 'cast-v0.3.0', publishedAt: null, notesUrl: '', notes: null, legacy: false, assets: [{ name, browser_download_url: url, size: SIZE }] }], metadataFor },
    adapter: { platform: 'linux', isRunning: async () => false } as unknown as PlatformAdapter,
  });
  return { queue };
}
const parts = async () => (await readdir(folder)).filter((file) => file.endsWith('.part'));

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'cloud-download-'));
  destination = path.join(folder, 'LumaCast.AppImage');
  replies = [];
  ranges = [];
  server = http.createServer((request, response) => {
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0);
    ranges.push(request.headers.range);
    (replies.shift() ?? send())(request, response, from);
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
  await rm(folder, { recursive: true, force: true });
});

it('continues where a lost connection stopped, and says that it is reconnecting', async () => {
  replies = [send(HALF), status(503)];
  const progress: OperationProgress[] = [];
  await download({ onProgress: (next) => progress.push(next) });
  expect(data.equals(await readFile(destination))).toBe(true);
  expect(ranges).toEqual([undefined, `bytes=${HALF}-`, `bytes=${HALF}-`]);
  expect(progress).toContainEqual(expect.objectContaining({ transferred: HALF, percent: 50, reconnecting: true }));
  expect(progress.at(-1)).toEqual({ transferred: SIZE, total: SIZE, percent: 100, bytesPerSecond: null });
  expect(await parts()).toEqual([]);
});

it('gives up after a few tries, and a later run continues from what it kept', async () => {
  replies = [send(HALF), status(500), status(500)];
  await expect(download()).rejects.toThrow('GitHub is having trouble right now (500).');
  expect(ranges).toHaveLength(3);
  expect(await parts()).toHaveLength(1);
  await download();
  expect(ranges.at(-1)).toBe(`bytes=${HALF}-`);
  expect(data.equals(await readFile(destination))).toBe(true);
});

it('does not go on forever with a server that sends a lot but can never continue', async () => {
  const big = randomBytes(12 * 1024 * 1024);
  const drop: Reply = (_request, response) => { response.writeHead(200, { 'content-length': big.length }); response.write(big.subarray(0, 8 * 1024 * 1024), () => setTimeout(() => response.destroy(), 20)); };
  replies = Array.from({ length: 40 }, (_, index) => (index % 2 ? status(416) : drop));
  await expect(download({ expectedSize: big.length })).rejects.toThrow('GitHub');
  expect(ranges.length).toBeLessThan(8);
});

it('does not repeat a request that cannot succeed', async () => {
  replies = [status(404)];
  await expect(download()).rejects.toThrow('The download failed: 404');
  expect(ranges).toHaveLength(1);
  expect(await readdir(folder)).toEqual([]);
});

it('tries again when the connection stands still', async () => {
  replies = [(_request, response) => { response.writeHead(200, { 'content-length': SIZE }); response.write(data.subarray(0, HALF)); }];
  await download({ idleMs: 150 });
  expect(ranges).toEqual([undefined, `bytes=${HALF}-`]);
  expect(data.equals(await readFile(destination))).toBe(true);
});

it('starts over when the server cannot continue, or continues somewhere else', async () => {
  const whole: Reply = (_request, response) => { response.writeHead(200).end(data); };
  const elsewhere: Reply = (_request, response) => { response.writeHead(206, { 'content-range': `bytes 0-${SIZE - 1}/${SIZE}` }).end(data); };
  for (const reply of [whole, elsewhere, status(416)]) {
    await rm(destination, { force: true });
    replies = [send(HALF), reply];
    await download();
    expect(data.equals(await readFile(destination))).toBe(true);
  }
});

it('never accepts damaged bytes: a damaged head start is replaced, a damaged download refused and deleted', async () => {
  replies = [send(HALF), status(500), status(500)];
  await expect(download()).rejects.toThrow();
  const [part] = await parts();
  await writeFile(path.join(folder, part!), randomBytes(HALF));
  await download();
  expect(data.equals(await readFile(destination))).toBe(true);

  await rm(destination);
  replies = [(_request, response) => { response.end(randomBytes(SIZE)); }];
  await expect(download()).rejects.toThrow('does not match its published checksum');
  expect(await readdir(folder)).toEqual([]);
});

it('stops reading a file that is larger than its release says', async () => {
  let sent = 0;
  replies = [(_request, response) => {
    const timer = setInterval(() => { sent += data.length; response.write(data); }, 1);
    response.on('close', () => clearInterval(timer));
  }];
  await expect(download()).rejects.toThrow('larger than its release says');
  expect(sent).toBeLessThan(SIZE * 100);
  expect(await readdir(folder)).toEqual([]);
});

it('says how much space is missing before it downloads anything', async () => {
  await expect(download({ freeBytes: async () => 1024 })).rejects.toMatchObject({ code: 'disk-full', message: 'The download needs 293.0 KB, but this disk has only 1.0 KB free.' });
  expect(ranges).toEqual([]);
});

it.skipIf(process.platform === 'win32')('replaces a link at the name of the partial download instead of writing through it', async () => {
  replies = [send(HALF), status(500), status(500)];
  await expect(download()).rejects.toThrow();
  const part = path.join(folder, (await parts())[0]!);
  const victim = path.join(folder, 'victim');
  for (const connect of [symlink, link]) {
    await writeFile(victim, 'keep me');
    await rm(part, { force: true });
    await rm(destination, { force: true });
    await connect(victim, part);
    await download();
    expect(await readFile(victim, 'utf8')).toBe('keep me');
    expect(data.equals(await readFile(destination))).toBe(true);
  }
});

it('keeps an interrupted download through a restart, for a week', async () => {
  replies = [send(HALF), status(500), status(500)];
  await expect(download()).rejects.toThrow();
  const part = path.join(folder, (await parts())[0]!);
  await writeFile(path.join(folder, '.lumacloud-old.part'), '');
  expect((await sweepDownloads(folder)).removed).toEqual([path.join(folder, '.lumacloud-old.part')]);
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  await utimes(part, old, old);
  expect((await sweepDownloads(folder)).removed).toEqual([part]);
});

it('forgets what an earlier try left when the next one is cancelled before it downloads', async () => {
  await mkdir(path.join(folder, 'cast'));
  await writeFile(path.join(folder, 'cast', `.lumacloud-${'0'.repeat(32)}.part`), 'earlier');
  const metadataFor = vi.fn((_release: unknown, _platform: unknown, signal: unknown) => new Promise<never>((_resolve, reject) => {
    (signal as AbortSignal).addEventListener('abort', () => reject((signal as AbortSignal).reason as Error));
  }));
  const { queue } = castQueue(metadataFor as Parameters<typeof castQueue>[0]);
  const { id } = await queue.enqueueInstall({ app: 'cast' });
  await vi.waitFor(() => expect(metadataFor).toHaveBeenCalled());
  await queue.cancel(id);
  expect(queue.operations()[0]!.status).toBe('cancelled');
  expect(await readdir(path.join(folder, 'cast'))).toEqual([]);
});

it.each([[undefined, 0], [{ keepDownload: true }, 1]])('cancelling with %o leaves %i partial downloads', async (options, left) => {
  replies = [(_request, response) => { response.writeHead(200, { 'content-length': SIZE }); response.write(data.subarray(0, HALF)); }];
  const { queue } = castQueue();
  const { id } = await queue.enqueueInstall({ app: 'cast' });
  await vi.waitFor(() => expect(queue.operations()[0]!.progress.transferred).toBeGreaterThan(0));
  await queue.cancel(id, options);
  expect(queue.operations()[0]).toMatchObject({ status: 'cancelled', error: null });
  expect((await readdir(path.join(folder, 'cast'))).length).toBe(left);
});

const catalog = (options: { fetch?: typeof fetch; cachePath?: string } = {}) =>
  new CatalogService({ cachePath: path.join(folder, 'catalog.json'), userAgent: 'test', fetch: localFetch, retryDelaysMs: [1, 1], ...options });
const list: Reply = (_request, response) => { response.end('[]'); };

it('asks for the catalog again after a passing failure, and once for calls at the same time', async () => {
  replies = [status(502), (_request, response) => { response.destroy(); }, list];
  const service = catalog();
  await Promise.all([service.refresh(), service.refresh()]);
  expect(service).toMatchObject({ status: 'ready', error: null });
  expect(ranges).toHaveLength(3);
});

it('explains a catalog that could not be loaded', async () => {
  const offline = catalog({ fetch: async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), { code: 'ENOTFOUND' }) }); } });
  await offline.refresh();
  expect(offline).toMatchObject({ status: 'error', error: 'LumaCloud could not reach GitHub. Check the internet connection.' });
  const inspected = vi.fn(async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('self-signed'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }); });
  const untrusted = catalog({ fetch: inspected });
  await untrusted.refresh();
  expect(untrusted.error).toContain("could not verify GitHub's identity");
  expect(inspected).toHaveBeenCalledOnce();
  replies = [(_request, response) => { response.writeHead(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 600) }).end(); }];
  const limited = catalog();
  await limited.refresh();
  expect(limited.error).toMatch(/^GitHub is limiting requests from this network\. Try again after .+\.$/);
  expect(ranges).toHaveLength(1);
});

it('keeps a catalog it could load but not save', async () => {
  await writeFile(path.join(folder, 'file'), '');
  replies = [list];
  const service = catalog({ cachePath: path.join(folder, 'file', 'catalog.json') });
  await service.refresh();
  expect(service).toMatchObject({ status: 'ready', error: null });
  expect(service.releasesFor('cast')).toEqual([]);
});

it('stops waiting for release metadata when the install is cancelled', async () => {
  replies = [() => {}];
  const release = { tag: 'cast-v0.3.0', assets: [{ name: 'latest-linux.yml', browser_download_url: url, size: 1 }] } as unknown as AppRelease;
  const controller = new AbortController();
  const metadata = catalog().metadataFor(release, 'linux', controller.signal);
  setTimeout(() => controller.abort(), 20);
  await expect(metadata).rejects.toMatchObject({ name: 'AbortError' });
});
