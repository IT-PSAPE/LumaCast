import { electronHarness } from './fixtures/ipc-harness';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAutomationHandlers } from '../../../apps/cast/main/ipc/automation';
import { createContentHandlers } from '../../../apps/cast/main/ipc/content';
import { createMediaHandlers } from '../../../apps/cast/main/ipc/media';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { maskManagedMediaSource, revokeAllManagedMedia } from '../../../apps/cast/main/media-capability';

const metadata = vi.hoisted(() => ({ parseFile: vi.fn() }));
vi.mock('music-metadata', () => metadata);

let directory: string;
let picture: string;
let audio: string;
let invalid: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'cast-ipc-media-'));
  picture = path.join(directory, 'picture.png');
  audio = path.join(directory, 'track.mp3');
  invalid = path.join(directory, 'bad.png');
  await Promise.all([
    writeFile(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')),
    writeFile(audio, Buffer.from('ID3test audio')),
    writeFile(invalid, 'not an image'),
  ]);
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });
afterEach(() => {
  revokeAllManagedMedia();
  vi.resetAllMocks();
});

function makeContext() {
  const patch = { version: 1, upserts: { mediaAssets: [{ id: 'new-asset', type: 'image', src: picture }] }, deletes: {} };
  const repo = {
    createPlaylist: vi.fn(), setSeparatorColor: vi.fn(), movePlaylist: vi.fn(),
    addItemToPlaylist: vi.fn(), applyThemeToItem: vi.fn(), detachThemeFromItem: vi.fn(),
    createElementsBatch: vi.fn(), updateElementsBatch: vi.fn(), setPlaylistIcon: vi.fn(),
    createItem: vi.fn(), getItem: vi.fn(), listPlaylists: vi.fn(),
    createAutomation: vi.fn(), createCue: vi.fn(), setAutomationOrder: vi.fn(),
    createMediaAsset: vi.fn(async () => patch), deleteMediaAsset: vi.fn(async () => patch),
    getMediaAsset: vi.fn(async (id: string) => id === 'existing' ? { id, type: 'image', src: picture } : null),
    updateMediaAssetSrc: vi.fn(async () => patch), listMediaAssets: vi.fn(),
  };
  const mediaLibrary = {
    withRepository: vi.fn(async (_repo: unknown, run: (original: typeof repo) => unknown) => run(repo)),
    adopt: vi.fn(async (src: string) => `library:${src}`),
    reclaim: vi.fn(async () => 'reclaimed'),
  };
  const mediaDerivatives = {
    schedule: vi.fn(), invalidate: vi.fn(), ensure: vi.fn(), uploadFallback: vi.fn(),
  };
  return { repo, mediaLibrary, mediaDerivatives, ctx: { repo, mediaLibrary, mediaDerivatives } as unknown as IpcContext, patch };
}

describe('content and automation IPC', () => {
  it('forwards validated item references, optional positions and scoped theme operations', () => {
    const { ctx, repo } = makeContext();
    const handlers = createContentHandlers(ctx);
    const event = {} as never;
    handlers.createPlaylist(event, 'Sunday');
    handlers.setSeparatorColor(event, 'separator', null);
    handlers.movePlaylist(event, 'playlist', 'up');
    handlers.addItemToPlaylist(event, 'playlist', { type: 'lyric', id: 'song' });
    handlers.addItemToPlaylist(event, 'playlist', { type: 'presentation', id: 'talk' }, 0);
    handlers.applyThemeToItem(event, 'theme', { type: 'lyric', id: 'song' });
    handlers.detachThemeFromItem(event, { type: 'presentation', id: 'talk' });
    handlers.listPlaylists(event);
    expect(repo.createPlaylist).toHaveBeenCalledWith('Sunday');
    expect(repo.setSeparatorColor).toHaveBeenCalledWith('separator', null);
    expect(repo.movePlaylist).toHaveBeenCalledWith('playlist', 'up');
    expect(repo.addItemToPlaylist.mock.calls).toEqual([
      ['playlist', { type: 'lyric', id: 'song' }, undefined],
      ['playlist', { type: 'presentation', id: 'talk' }, 0],
    ]);
    expect(repo.applyThemeToItem).toHaveBeenCalledWith('theme', { type: 'lyric', id: 'song' });
    expect(repo.detachThemeFromItem).toHaveBeenCalledWith({ type: 'presentation', id: 'talk' });
    expect(repo.listPlaylists).toHaveBeenCalledOnce();
    expect(() => handlers.movePlaylist(event, 'playlist', 'sideways' as never)).toThrow();
    expect(() => handlers.addItemToPlaylist(event, 'playlist', { type: 'overlay', id: 'x' } as never)).toThrow(/itemRef.type/);
    expect(() => handlers.addItemToPlaylist(event, 'playlist', { type: 'lyric', id: 'x' }, NaN)).toThrow(/position/);
    expect(repo.addItemToPlaylist).toHaveBeenCalledTimes(2);
  });

  it('validates every element in a batch and enforces playlist icon limits', () => {
    const { ctx, repo } = makeContext();
    const handlers = createContentHandlers(ctx);
    const event = {} as never;
    const element = { slideId: 'slide', type: 'text', x: 0, y: 1, width: 100, height: 50,
      payload: { text: 'Hello', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' } } as const;
    handlers.createElementsBatch(event, [element]);
    handlers.updateElementsBatch(event, [{ id: 'one', x: 0 }, { id: 'two', opacity: 0.5 }]);
    expect(repo.createElementsBatch).toHaveBeenCalledWith([element]);
    expect(repo.updateElementsBatch).toHaveBeenCalledWith([{ id: 'one', x: 0 }, { id: 'two', opacity: 0.5 }]);
    expect(() => handlers.createElementsBatch(event, null as never)).toThrow(/inputs/);
    expect(() => handlers.createElementsBatch(event, [element, { ...element, payload: {} } as never])).toThrow(/inputs\[1\]/);
    expect(() => handlers.updateElementsBatch(event, {} as never)).toThrow(/inputs/);
    expect(() => handlers.updateElementsBatch(event, [{ id: 'one', payload: [] } as never])).toThrow(/payload/);
    handlers.setPlaylistIcon(event, 'p', null);
    handlers.setPlaylistIcon(event, 'p', '★');
    expect(repo.setPlaylistIcon.mock.calls).toEqual([['p', null], ['p', '★']]);
    expect(() => handlers.setPlaylistIcon(event, 'p', '')).toThrow();
    expect(repo.createElementsBatch).toHaveBeenCalledOnce();
  });

  it('decodes nested automation steps and cue payloads before persistence', () => {
    const { ctx, repo } = makeContext();
    const handlers = createAutomationHandlers(ctx);
    const event = {} as never;
    const automation = { name: 'Intro', steps: [{ kind: 'wait', durationMs: 1000 }, { kind: 'cue', cueId: 'cue' }] } as const;
    handlers.createAutomation(event, automation as never);
    handlers.createCue(event, { kind: 'overlay.activate', payload: { overlayId: 'overlay' } });
    handlers.setAutomationOrder(event, 'intro', 2);
    expect(repo.createAutomation).toHaveBeenCalledWith(automation);
    expect(repo.createCue).toHaveBeenCalledWith({ kind: 'overlay.activate', payload: { overlayId: 'overlay' } });
    expect(repo.setAutomationOrder).toHaveBeenCalledWith('intro', 2);
    expect(() => handlers.createAutomation(event, { name: 'Invalid', steps: [{ kind: 'wait', durationMs: -1 }] } as never)).toThrow();
    expect(() => handlers.createCue(event, { kind: 'overlay.activate', payload: { unknown: true } } as never)).toThrow();
    expect(() => handlers.setAutomationOrder(event, 'intro', Infinity)).toThrow();
    expect(repo.createAutomation).toHaveBeenCalledOnce();
  });
});

describe('media IPC', () => {
  it('validates and adopts files before creating or replacing assets, then refreshes derivatives', async () => {
    const { ctx, repo, mediaLibrary, mediaDerivatives, patch } = makeContext();
    const handlers = createMediaHandlers(ctx);
    const event = {} as never;
    await expect(handlers.createMediaAsset(event, { name: 'Picture', type: 'image', src: picture })).resolves.toBe(patch);
    expect(repo.createMediaAsset).toHaveBeenCalledWith({ name: 'Picture', type: 'image', src: `library:${picture}` });
    expect(mediaDerivatives.schedule).toHaveBeenCalledWith('new-asset');
    await expect(handlers.createMediaAsset(event, { name: 'Wrong', type: 'video', src: picture })).rejects.toThrow(/Expected video/);
    await expect(handlers.createMediaAsset(event, { name: 'Wrong', type: 'image', src: invalid })).rejects.toThrow(/Unsupported media/);
    await expect(handlers.createMediaAsset(event, { name: 'Wrong', type: 'image', src: path.join(directory, 'missing.png') })).rejects.toThrow(/Could not read/);
    await expect(handlers.createMediaAsset(event, { name: 'Wrong', type: 'image', src: 'https://example.test/img.png' })).rejects.toThrow(/local media/);
    await expect(handlers.updateMediaAssetSrc(event, 'missing', picture)).rejects.toThrow(/not found/);
    await expect(handlers.updateMediaAssetSrc(event, 'existing', audio)).rejects.toThrow(/Expected image/);
    await expect(handlers.updateMediaAssetSrc(event, 'existing', picture)).resolves.toBe(patch);
    expect(repo.updateMediaAssetSrc).toHaveBeenCalledWith('existing', `library:${picture}`);
    expect(mediaDerivatives.invalidate).toHaveBeenCalledWith('existing');
    expect(mediaDerivatives.schedule).toHaveBeenCalledWith('existing');
    await expect(handlers.deleteMediaAsset(event, 'existing')).resolves.toBe(patch);
    expect(mediaDerivatives.invalidate).toHaveBeenCalledTimes(2);
    expect(mediaLibrary.adopt).toHaveBeenCalledTimes(2);
    expect(repo.createMediaAsset).toHaveBeenCalledOnce();
  });

  it('validates derivative uploads and forwards managed library operations', async () => {
    const { ctx, mediaDerivatives, mediaLibrary, repo } = makeContext();
    const handlers = createMediaHandlers(ctx);
    const event = {} as never;
    const bytes = new Uint8Array([1, 2]);
    handlers.ensureMediaDerivative(event, 'asset');
    handlers.uploadMediaDerivativeFallback(event, 'asset', 'token', 'fingerprint', bytes);
    expect(mediaDerivatives.ensure).toHaveBeenCalledWith('asset');
    expect(mediaDerivatives.uploadFallback).toHaveBeenCalledWith('asset', 'token', 'fingerprint', bytes);
    expect(() => handlers.uploadMediaDerivativeFallback(event, 'asset', 'token', 'fingerprint', [] as never)).toThrow(/bytes/);
    expect(() => handlers.ensureMediaDerivative(event, null as never)).toThrow();
    await expect(handlers.reclaimMediaLibrary(event)).resolves.toBe('reclaimed');
    expect(mediaLibrary.reclaim).toHaveBeenCalledWith(ctx.repo);
    handlers.listMediaAssets(event, { type: 'image', limit: 2 });
    expect(repo.listMediaAssets).toHaveBeenCalledWith({ type: 'image', limit: 2 });
    expect(() => handlers.listMediaAssets(event, { limit: -1 })).toThrow();
  });

  it('returns bounded cover art only for an audio capability and tolerates unreadable metadata', async () => {
    const { ctx } = makeContext();
    const handlers = createMediaHandlers(ctx);
    const event = {} as never;
    const audioId = maskManagedMediaSource(audio, 'audio');
    const imageId = maskManagedMediaSource(picture, 'image');
    const encoded = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const image = { isEmpty: vi.fn(() => false), resize: vi.fn(() => ({ toPNG: () => encoded })) };
    electronHarness.electron.nativeImage.createFromBuffer.mockReturnValue(image as never);
    metadata.parseFile.mockResolvedValue({ common: { picture: [{ data: encoded }] } });
    await expect(handlers.getAudioCoverArt(event, imageId)).resolves.toBeNull();
    expect(metadata.parseFile).not.toHaveBeenCalled();
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBe(`data:image/png;base64,${encoded.toString('base64')}`);
    expect(metadata.parseFile).toHaveBeenCalledWith(audio);
    expect(image.resize).toHaveBeenCalledWith({ width: 1, height: 1, quality: 'good' });
    metadata.parseFile.mockResolvedValueOnce({ common: {} });
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBeNull();
    metadata.parseFile.mockRejectedValueOnce(new Error('unreadable'));
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBeNull();
    metadata.parseFile.mockResolvedValueOnce({ common: { picture: [{ data: Buffer.from('bad') }] } });
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBeNull();
    image.isEmpty.mockReturnValueOnce(true);
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBeNull();
    image.resize.mockReturnValueOnce({ toPNG: () => Buffer.alloc(512 * 1024 + 1) });
    await expect(handlers.getAudioCoverArt(event, audioId)).resolves.toBeNull();
  });
});
