import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { EPOCH, elementInput, join, liveState, machine, pngBytes, sha256 } from './session-project-harness';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/virtual/cast-test' },
  BrowserWindow: {},
  nativeImage: {},
  net: { fetch: async (url: string) => new Response(await fs.promises.readFile(fileURLToPath(url))) },
}));

const BYTES = Buffer.from('0123456789');
const NAME = `${sha256(BYTES)}.mp4`;
const request = (headers: Record<string, string> = {}, method = 'GET') => ({ method, referrer: '', url: 'cast-media://x', headers });

/** What another machine answers with. */
function remoteFile(_name: string, { method, range }: { method: string; range: string | null }): Promise<Response> {
  const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Number(match[2]) : BYTES.length - 1;
  if (start >= BYTES.length) return Promise.resolve(new Response(null, { status: 416, headers: { 'content-range': `bytes */${BYTES.length}` } }));
  const part = BYTES.subarray(start, end + 1);
  return Promise.resolve(new Response(method === 'HEAD' ? null : part, {
    status: match ? 206 : 200,
    headers: {
      'content-length': String(part.length), 'x-secret': 'internal',
      ...(match ? { 'content-range': `bytes ${start}-${end}/${BYTES.length}` } : {}),
    },
  }));
}

describe('playing a file that is not here yet', () => {
  it('answers like the local file would, range by range, before and after it arrives', async () => {
    const client = await machine('client');
    const filePath = path.join(client.root, 'media', NAME);
    const remote = vi.fn(remoteFile);
    const read = async (headers?: Record<string, string>, method?: string) => {
      const response = await client.security.fetchMediaResponse(filePath, request(headers, method), remote);
      return {
        status: response.status, body: await response.text(),
        headers: Object.fromEntries(['content-type', 'content-length', 'content-range', 'etag', 'last-modified', 'accept-ranges', 'access-control-allow-origin', 'x-secret']
          .map((name) => [name, response.headers.get(name)])),
      };
    };
    const etag = `"${sha256(BYTES)}"`;
    const asks: Array<[Record<string, string>?, string?]> = [
      [], [{ range: 'bytes=2-5' }], [{ range: 'bytes=4-' }], [{ range: 'bytes=2-5', 'if-range': etag }],
      [{ range: 'bytes=2-5', 'if-range': '"other"' }], [{ 'if-none-match': etag }], [{}, 'HEAD'],
    ];
    const before: Array<Awaited<ReturnType<typeof read>>> = [];
    for (const ask of asks) before.push(await read(...ask));
    expect(before.map((answer) => [answer.status, answer.body])).toEqual([
      [200, '0123456789'], [206, '2345'], [206, '456789'], [206, '2345'], [200, '0123456789'], [304, ''], [200, ''],
    ]);
    expect(before[1]!.headers).toMatchObject({ etag, 'content-type': 'video/mp4', 'content-range': 'bytes 2-5/10', 'last-modified': null, 'x-secret': null });

    await client.project.receiveMedia(NAME, Readable.from([BYTES]), 100);
    remote.mockClear();
    const after: typeof before = [];
    for (const ask of asks) after.push(await read(...ask));
    // Chromium fills in the length of a whole local file itself.
    const comparable = (answers: typeof before) => answers.map(({ headers, ...answer }) => ({
      ...answer, headers: answer.status === 200 && answer.body ? { ...headers, 'content-length': null } : headers,
    }));
    expect(comparable(after)).toEqual(comparable(before));
    expect(remote).not.toHaveBeenCalled();
  });

  it('is missing when nobody has it, and only ever asks for library files', async () => {
    const client = await machine('client');
    const nobody = vi.fn(async () => null);
    await expect(client.security.fetchMediaResponse(path.join(client.root, 'media', NAME), request(), nobody)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(nobody).toHaveBeenCalledOnce();
    const failing = async () => new Response('no', { status: 500 });
    await expect(client.security.fetchMediaResponse(path.join(client.root, 'media', NAME), request(), failing)).rejects.toMatchObject({ code: 'ENOENT' });
    for (const other of [path.join(client.root, 'gone.mp4'), path.join(client.root, 'media', 'gone.mp4')]) {
      await expect(client.security.fetchMediaResponse(other, request(), nobody)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(nobody).toHaveBeenCalledOnce();
  });
});

describe('receiving a file', () => {
  it('shows it only when it is whole and what its name says', async () => {
    const client = await machine('client');
    const folder = path.join(client.root, 'media');
    const broken = () => Readable.from((function* () { yield BYTES.subarray(0, 4); throw new Error('connection lost'); })());
    await expect(client.project.receiveMedia(NAME, Readable.from([Buffer.from('something else')]), 100)).rejects.toThrow('did not arrive intact');
    await expect(client.project.receiveMedia(NAME, broken(), 100)).rejects.toThrow('connection lost');
    await expect(client.project.receiveMedia(NAME, Readable.from([BYTES]), 5)).rejects.toThrow('too large');
    for (const name of ['../escape.mp4', 'plain.mp4', NAME.toUpperCase()]) {
      await expect(client.project.receiveMedia(name, Readable.from([BYTES]), 100)).rejects.toThrow('not a media library file');
      await expect(client.project.libraryFile(name)).resolves.toBeNull();
    }
    expect(fs.readdirSync(folder)).toEqual([]);

    await Promise.all([1, 2].map(() => client.project.receiveMedia(NAME, Readable.from([BYTES]), 100)));
    expect(fs.readdirSync(folder)).toEqual([NAME]);
    await expect(client.project.libraryFile(NAME)).resolves.toBe(path.join(folder, NAME));
  });

  it('builds the thumbnails that were waiting for it', async () => {
    const client = await machine('client');
    const asset = (await client.library.createMediaAsset({ name: 'v', type: 'video', src: `cast-media://library/${NAME}` })).upserts.mediaAssets![0]!;
    await client.project.receiveMedia(NAME, Readable.from([BYTES]), 100);
    await vi.waitFor(() => expect(client.derivatives.scheduleBatch).toHaveBeenCalledWith([asset.id]));
  });
});

it('asks for what is on screen first, then what is armed, then the rest', async () => {
  const host = await machine('host');
  const source = (label: string) => `cast-media://library/${sha256(label)}.png`;
  const add = async (label: string) => (await host.library.createMediaAsset({ name: label, type: 'image', src: source(label) })).upserts.mediaAssets![0]!.id;
  await add('unused');
  const armed = await add('armed');
  const playing = await add('playing');
  const shown = await add('shown');
  const here = host.libraryFile(pngBytes('here'));
  await host.library.createMediaAsset({ name: 'here', type: 'image', src: here.src });
  const deck = await host.library.createItem({ type: 'presentation', title: 'Deck' });
  const slideId = deck.patch.upserts.slides![0]!.id;
  await host.library.createElement({ ...elementInput('e', slideId), type: 'image', payload: { src: source('element'), fit: 'contain' } } as never);
  await host.project.beginHosting('session', EPOCH);

  const { audio, video } = liveState();
  const missing = await host.project.missingMedia(liveState({
    mediaAssetId: shown, slide: { itemRef: { type: 'presentation', id: deck.itemId }, slideId, playlistEntryId: null },
    audio: { ...audio, assetId: armed }, video: { ...video, assetId: playing, playing: true },
  }));
  const file = (label: string) => `${sha256(label)}.png`;
  expect(new Set(missing.slice(0, 2))).toEqual(new Set([file('element'), file('shown')]));
  expect(missing.slice(2)).toEqual([file('playing'), file('armed'), file('unused')]);
  expect(await host.project.missingMedia(null)).toHaveLength(5);
});

it('looks for missing files without reading the project again until one it names is not here', async () => {
  const [host, client] = [await machine('host'), await machine('client')];
  const { CastRepository } = await import('@lumacast/persistence-sqlite');
  const here = host.libraryFile(pngBytes('here'));
  client.libraryFile(pngBytes('here'));
  await host.library.createMediaAsset({ name: 'here', type: 'image', src: here.src });
  const session = await join(host, client);
  const reads = vi.spyOn(CastRepository.prototype, 'getSnapshot');
  await expect(client.project.missingMedia(liveState())).resolves.toEqual([]);
  await host.repo.createPlaylist('Sunday');
  await session.settle();
  await expect(client.project.missingMedia(liveState())).resolves.toEqual([]);
  expect(reads).not.toHaveBeenCalled();

  const added = host.libraryFile(pngBytes('added'));
  const asset = (await host.repo.createMediaAsset({ name: 'added', type: 'image', src: added.src })).upserts.mediaAssets![0]!;
  await session.settle();
  await expect(client.project.missingMedia(null)).resolves.toEqual([added.fileName]);
  // Nobody has it, and then nobody needs it.
  await host.repo.deleteMediaAsset(asset.id);
  await session.settle();
  await expect(client.project.missingMedia(null)).resolves.toEqual([]);

  await client.project.promote(EPOCH + 1);
  client.libraryFile(pngBytes('added'));
  reads.mockClear();
  await expect(client.project.missingMedia(null)).resolves.toEqual([]);
  expect(reads).not.toHaveBeenCalled();
});
