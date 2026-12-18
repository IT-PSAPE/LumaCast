import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppSnapshot } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MediaLibraryService, type MediaLibraryAdoptionRepository, type MediaLibraryReclaimRepository,
} from '../../../apps/cast/main/media-library';
import { resolveManagedMediaSource, managedMediaRegistry } from '../../../apps/cast/main/media-capability';
import { setMediaLibraryDirectory } from '../../../apps/cast/main/media-source-path';

let directory: string;
let library: MediaLibraryService;
let file: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-library-files-'));
  file = path.join(directory, 'photo.PNG');
  fs.writeFileSync(file, 'image data');
  library = new MediaLibraryService(directory);
});
afterEach(() => {
  vi.restoreAllMocks();
  managedMediaRegistry.revokeAll();
  setMediaLibraryDirectory(null);
  fs.rmSync(directory, { recursive: true, force: true });
});

function snapshot(fields: object): AppSnapshot {
  return {
    mediaAssets: [], slides: [], slideElements: [], presentationThemes: [], lyricThemes: [],
    overlayThemes: [], overlays: [], stages: [], presentations: [], lyrics: [], playlists: [],
    playlistEntries: [], cues: [], automations: [], triggerBindings: [], ...fields,
  };
}
function hash(bytes: string) { return createHash('sha256').update(bytes).digest('hex'); }

describe('content-addressed media library', () => {
  it('copies and reuses bytes, repairs truncated copies and recognizes owned paths', async () => {
    const name = `${hash('image data')}.png`;
    const reference = `cast-media://library/${name}`;
    await expect(library.adopt(pathToFileURL(file).href)).resolves.toBe(reference);
    const target = path.join(library.libraryDirectory, name);
    expect(fs.readFileSync(target, 'utf8')).toBe('image data');
    const copy = vi.spyOn(fs.promises, 'copyFile');
    await expect(library.adopt(file)).resolves.toBe(reference);
    await expect(library.adopt(target)).resolves.toBe(reference);
    await expect(library.adopt(reference)).resolves.toBe(reference);
    expect(copy).not.toHaveBeenCalled();
    fs.writeFileSync(target, 'short');
    await expect(library.adopt(file)).resolves.toBe(reference);
    expect(copy).toHaveBeenCalledOnce();
    expect(fs.readFileSync(target, 'utf8')).toBe('image data');
    expect(fs.readdirSync(library.libraryDirectory)).toEqual([name]);

    const odd = path.join(directory, 'other.unusually-long-extension');
    fs.writeFileSync(odd, 'different');
    await expect(library.adopt(odd)).resolves.toBe(`cast-media://library/${hash('different')}`);
    for (const src of ['', 'relative.png', 'blob:abc', 'https://example.test/image']) {
      await expect(library.adopt(src)).resolves.toBe(src);
    }
    await expect(library.adopt(path.join(directory, 'missing.png'))).rejects.toThrow('could not be read');
    await expect(library.adopt(directory)).rejects.toThrow('could not be read');
  });

  it('cleans up an interrupted copy and permits a later retry', async () => {
    const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (_source, temporary) => {
      await fs.promises.writeFile(temporary, 'partial');
      throw new Error('disk full');
    });
    await expect(library.adopt(file)).rejects.toThrow('disk full');
    expect(fs.readdirSync(library.libraryDirectory)).toEqual([]);
    copy.mockRestore();
    await expect(library.adopt(file)).resolves.toMatch(/^cast-media:\/\/library\/[0-9a-f]{64}\.png$/);
  });

  it('reports unreadable, failed, changed and adopted assets and supports cancellation', async () => {
    const missing = path.join(directory, 'gone.png');
    const assets = [
      { id: 'missing', src: missing, type: 'image' },
      { id: 'failed', src: file, type: 'image' },
      { id: 'changed', src: file, type: 'image' },
      { id: 'adopted', src: file, type: 'image' },
      { id: 'remote', src: 'https://example.test/a', type: 'image' },
    ];
    const repo = {
      getSnapshot: async () => snapshot({ mediaAssets: assets }),
      updateMediaAssetSrc: vi.fn(async (id: string, src: string) => {
        if (id === 'failed') throw new Error('database failure');
        return { upserts: { mediaAssets: id === 'changed' ? [] : [{ id, src }] } };
      }),
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const progress = vi.fn();
    await expect(library.adoptExistingAssets(repo as unknown as MediaLibraryAdoptionRepository, { onProgress: progress }))
      .resolves.toEqual({ adopted: 1, unreadable: 1, failed: 1, cancelled: false });
    expect(log).toHaveBeenCalledOnce();
    expect(repo.updateMediaAssetSrc).toHaveBeenCalledTimes(3);
    expect(repo.updateMediaAssetSrc).toHaveBeenCalledWith('adopted', expect.stringMatching(/^cast-media:\/\/library\//),
      { preserveMetadata: true, expectedSrc: file });
    const event = progress.mock.calls[0]![0] as { previousSrc: string; copied: number; total: number };
    expect(event).toMatchObject({ copied: 1, total: 4 });
    expect(resolveManagedMediaSource(event.previousSrc)).toBe(file);
    expect(progress.mock.calls.at(-1)![0]).toEqual({ copied: 1, total: 4, statusText: null });

    const cancelled = vi.fn(() => true);
    await expect(library.adoptExistingAssets(repo as unknown as MediaLibraryAdoptionRepository, { isCancelled: cancelled }))
      .resolves.toEqual({ adopted: 0, unreadable: 0, failed: 0, cancelled: true });
    expect(repo.updateMediaAssetSrc).toHaveBeenCalledTimes(3);
    const emptyProgress = vi.fn();
    await expect(library.adoptExistingAssets({ getSnapshot: async () => snapshot({}) } as MediaLibraryAdoptionRepository, { onProgress: emptyProgress }))
      .resolves.toEqual({ adopted: 0, unreadable: 0, failed: 0, cancelled: false });
    expect(emptyProgress).not.toHaveBeenCalled();
  });

  it('retains references in backgrounds, nested groups and every composition while sweeping only owned files', async () => {
    const names = Array.from({ length: 8 }, (_, index) => `${String(index + 1).repeat(64)}.png`);
    fs.mkdirSync(library.libraryDirectory, { recursive: true });
    names.forEach((name) => fs.writeFileSync(path.join(library.libraryDirectory, name), '1234'));
    const ref = (index: number) => `cast-media://library/${names[index]}`;
    const element = (index: number, type = 'image') => ({ type, payload: { src: ref(index) } });
    const group = { type: 'group', payload: { children: [element(1, 'video')] } };
    const content = {
      mediaAssets: [{ src: ref(0) }],
      slides: [{ background: { type: 'image', src: ref(2) } }, { background: { type: 'color' } }],
      slideElements: [group, { type: 'group', payload: { children: null } }],
      presentationThemes: [{ background: { type: 'video', src: ref(3) }, elements: [] }],
      lyricThemes: [{ elements: [element(4)] }],
      overlayThemes: [{ elements: [element(5)] }],
      overlays: [{ elements: [element(6)] }],
      stages: [{ elements: [{ type: 'image', payload: { src: path.join(library.libraryDirectory, names[6]!) } }] }],
    };
    const oldPart = path.join(library.libraryDirectory, 'abandoned.part');
    const freshPart = path.join(library.libraryDirectory, 'active.part');
    const foreign = path.join(library.libraryDirectory, 'notes.txt');
    fs.writeFileSync(oldPart, 'old');
    fs.writeFileSync(freshPart, 'new');
    fs.writeFileSync(foreign, 'notes');
    fs.mkdirSync(path.join(library.libraryDirectory, 'folder.part'));
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(oldPart, old, old);
    const repo = { getSnapshot: async () => snapshot(content) } as MediaLibraryReclaimRepository;
    await expect(library.reclaim(repo)).resolves.toEqual({ removedFiles: 2, freedBytes: 7, keptFiles: 7 });
    expect(fs.existsSync(path.join(library.libraryDirectory, names[7]!))).toBe(false);
    expect(fs.existsSync(oldPart)).toBe(false);
    expect(fs.existsSync(freshPart)).toBe(true);
    expect(fs.existsSync(foreign)).toBe(true);
  });

  it('keeps scanning after a file removal fails and handles a missing library directory', async () => {
    const repo = { getSnapshot: async () => snapshot({}) } as MediaLibraryReclaimRepository;
    await expect(library.reclaim(repo)).resolves.toEqual({ removedFiles: 0, freedBytes: 0, keptFiles: 0 });
    fs.mkdirSync(library.libraryDirectory, { recursive: true });
    const names = [`${'a'.repeat(64)}.png`, `${'b'.repeat(64)}.png`];
    names.forEach((name) => fs.writeFileSync(path.join(library.libraryDirectory, name), 'data'));
    const remove = fs.promises.rm.bind(fs.promises);
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
      if (String(target).endsWith(names[0]!)) throw new Error('locked');
      return remove(target, options);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(library.reclaim(repo)).resolves.toEqual({ removedFiles: 1, freedBytes: 4, keptFiles: 0 });
    expect(log).toHaveBeenCalledOnce();
    expect(fs.existsSync(path.join(library.libraryDirectory, names[0]!))).toBe(true);
  });
});
