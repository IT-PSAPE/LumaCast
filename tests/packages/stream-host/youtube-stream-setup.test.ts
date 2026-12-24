import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultYouTubeStreamDraft, type YouTubeStreamDraft } from '@lumacast/stream-model';
import { YouTubeLiveService } from '../../../packages/stream-host/src/youtube-live';
import { YouTubeThumbnailStore } from '../../../packages/stream-host/src/youtube-thumbnails';

vi.mock('electron', () => ({ app: { isPackaged: false }, safeStorage: {} }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
const inAWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString();
const draft = (patch: Partial<YouTubeStreamDraft> = {}): YouTubeStreamDraft => ({
  ...createDefaultYouTubeStreamDraft(), title: 'Sunday Service', madeForKids: false, scheduledStartTime: inAWeek(), ...patch,
});

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'youtube-setup-')); });
afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

interface Call { method: string; path: string; body: unknown; type: string | undefined }

function setup(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const thumbnails = new YouTubeThumbnailStore(directory, () => 'data:image/jpeg;base64,AA==');
  const service = new YouTubeLiveService(directory, {} as never, 'client', vi.fn(), vi.fn(), undefined, {}, thumbnails);
  vi.spyOn(service as unknown as { apiRequest: (path: string, init?: RequestInit) => Promise<unknown> }, 'apiRequest').mockImplementation(async (requestPath, init = {}) => {
    const call = {
      method: init.method ?? 'GET', path: requestPath, type: new Headers(init.headers).get('content-type') ?? undefined,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    };
    calls.push(call);
    return answer(call);
  });
  return { service, thumbnails, calls };
}

const broadcast = (state = 'ready', extra: object = {}) => ({
  id: 'broadcast', snippet: { title: 'Old', scheduledStartTime: '2027-01-03T10:00:00Z' }, status: { lifeCycleStatus: state, privacyStatus: 'unlisted' },
  contentDetails: { latencyPreference: 'low', enableAutoStart: true, closedCaptionsType: 'closedCaptionsEmbedded', monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 500 }, ...extra },
});
const video = {
  id: 'broadcast', snippet: { title: 'Old', categoryId: '22', defaultLanguage: 'en', tags: ['kept'] },
  status: { privacyStatus: 'unlisted', license: 'creativeCommon', publicStatsViewable: false, embeddable: true, selfDeclaredMadeForKids: false },
};

describe('creating a YouTube stream', () => {
  it('sends what was chosen instead of fixed values', async () => {
    const { service, calls } = setup(() => broadcast());
    await service.createBroadcast(draft({ latency: 'ultraLow', rewind: false, embedding: false, autoStart: true, madeForKids: true, privacy: 'private' }));
    expect(calls[0]).toMatchObject({ method: 'POST', body: {
      status: { privacyStatus: 'private', selfDeclaredMadeForKids: true },
      contentDetails: { latencyPreference: 'ultraLow', enableDvr: false, enableEmbed: false, enableAutoStart: true, enableAutoStop: false },
    } });
  });

  it.each([
    [{ title: ' ' }, /title/], [{ madeForKids: null }, /kids/], [{ scheduledStartTime: '2020-01-01T00:00:00Z' }, /future/], [{ tags: ['a'.repeat(300), 'b'.repeat(300)] }, /tags/],
  ] as const)('asks YouTube nothing when the draft is wrong: %o', async (patch, message) => {
    const { service, calls } = setup(() => broadcast());
    await expect(service.createBroadcast(draft(patch as Partial<YouTubeStreamDraft>))).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it('keeps the video settings LumaCast does not show', async () => {
    const { service, calls } = setup((call) => call.method === 'GET' ? { items: [video] } : {});
    expect(await service.applyStreamParts('broadcast', draft({ tags: ['worship'], paidPromotion: true, alteredContent: true }), ['details'])).toEqual([]);
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: {
      snippet: { title: 'Sunday Service', categoryId: '22', defaultLanguage: 'en', tags: ['worship'] },
      status: { license: 'creativeCommon', publicStatsViewable: false, embeddable: true, containsSyntheticMedia: true },
      paidProductPlacementDetails: { hasPaidProductPlacement: true },
    } });
  });

  it('leaves the video alone when nothing about it differs', async () => {
    const { service, calls } = setup(() => ({ items: [video] }));
    await service.applyStreamParts('broadcast', draft({ tags: ['kept'], categoryId: '22' }), ['details']);
    expect(calls.map((call) => call.method)).toEqual(['GET']);
  });

  it('reports only the parts that failed and still sets the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { service, calls } = setup((call) => {
      if (call.path.includes('playlistItems')) return call.method === 'GET' ? { items: [] } : {};
      throw new Error('refused');
    });
    expect(await service.applyStreamParts('broadcast', draft({ playlistId: 'playlist', thumbnailId: 'gone' }), ['details', 'thumbnail', 'playlist'])).toEqual(['details', 'thumbnail']);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { snippet: { playlistId: 'playlist' } } });
  });

  it('uploads the picked file as it is and offers it for the next stream', async () => {
    const file = path.join(directory, 'sunday-service.png');
    await writeFile(file, PNG);
    const { service, thumbnails, calls } = setup(() => ({}));
    const picked = await thumbnails.openFile(file);
    if ('problem' in picked) throw new Error(picked.problem);
    expect(picked).toMatchObject({ name: 'sunday-service.png', bytes: PNG.byteLength });
    expect(await service.applyStreamParts('broadcast', draft({ thumbnailId: picked.id }), ['thumbnail'])).toEqual([]);
    expect(calls[0]).toMatchObject({ method: 'POST', type: 'image/png' });
    expect(Buffer.from(calls[0]!.body as Uint8Array).equals(PNG)).toBe(true);
    const later = new YouTubeThumbnailStore(directory, () => 'data:image/jpeg;base64,AA==');
    expect(await later.getLast()).toMatchObject({ name: 'sunday-service.png', bytes: PNG.byteLength });
  });
});

describe('editing a YouTube stream', () => {
  it('sends back what YouTube needs and changes the rest', async () => {
    const { service, calls } = setup((call) => call.method === 'GET' ? { items: [broadcast()] } : broadcast());
    const start = inAWeek();
    await service.updateBroadcast('broadcast', draft({ scheduledStartTime: start }));
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: {
      id: 'broadcast', snippet: { title: 'Sunday Service', scheduledStartTime: start },
      contentDetails: { latencyPreference: 'normal', enableAutoStart: false, closedCaptionsType: 'closedCaptionsEmbedded', monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 500 } },
    } });
  });

  it('leaves out what a started stream cannot change, even if it started after the dialog opened', async () => {
    const { service, calls } = setup((call) => call.method === 'GET' ? { items: [broadcast('live')] } : broadcast('live'));
    await service.updateBroadcast('broadcast', draft());
    const body = calls.at(-1)!.body as { snippet: object; contentDetails: object };
    expect(body.snippet).toMatchObject({ scheduledStartTime: '2027-01-03T10:00:00Z' });
    expect(body.contentDetails).not.toHaveProperty('latencyPreference');
    expect(body.contentDetails).not.toHaveProperty('enableAutoStart');
  });

  it('reads the stream as YouTube has it', async () => {
    const { service } = setup((call) => call.path.startsWith('liveBroadcasts') ? { items: [broadcast('live')] } : call.path.startsWith('videos') ? { items: [video] } : { items: [{ id: 'item' }] });
    expect(await service.getStream('broadcast', 'playlist')).toMatchObject({
      started: true, draft: { title: 'Old', categoryId: '22', tags: ['kept'], latency: 'low', autoStart: true, playlistId: 'playlist', madeForKids: false },
    });
  });

  it('moves the stream between playlists', async () => {
    const { service, calls } = setup((call) => call.method !== 'GET' ? {} : { items: call.path.includes('playlistId=old') ? [{ id: 'old-item' }] : [] });
    expect(await service.applyStreamParts('broadcast', draft({ playlistId: 'new' }), ['playlist'], 'old')).toEqual([]);
    expect(calls.filter((call) => call.method !== 'GET').map((call) => [call.method, call.path])).toEqual([['POST', 'playlistItems?part=snippet'], ['DELETE', 'playlistItems?id=old-item']]);
  });
});

describe('thumbnail addresses', () => {
  const store = (response: Response) => new YouTubeThumbnailStore(directory, () => 'data:,', vi.fn<typeof fetch>().mockResolvedValue(response));

  it('downloads a picture', async () => {
    expect(await store(new Response(PNG)).download('https://example.org/pictures/easter%20service.png')).toMatchObject({ name: 'easter service.png', bytes: PNG.byteLength });
  });

  it.each([
    ['a page', new Response('<html>'), 'https://example.org/', { problem: 'not-found' }],
    ['a missing file', new Response('', { status: 404 }), 'https://example.org/a.png', { problem: 'not-found' }],
    ['another protocol', new Response(PNG), 'file:///etc/hosts', { problem: 'not-found' }],
    ['something too large', new Response(PNG, { headers: { 'content-length': String(64 * 1024 * 1024) } }), 'https://example.org/a.png', { problem: 'too-large', name: 'a.png' }],
  ])('refuses %s', async (_, response, url, problem) => {
    expect(await store(response).download(url)).toMatchObject(problem);
  });
});
