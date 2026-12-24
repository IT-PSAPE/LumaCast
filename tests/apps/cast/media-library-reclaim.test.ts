import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppSnapshot } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MediaLibraryService,
  type MediaLibraryAdoptionRepository,
  type MediaLibraryReclaimRepository,
} from '../../../apps/cast/main/media-library';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function snapshotWithSource(src: string): AppSnapshot {
  return {
    mediaAssets: [{ id: 'asset', src }],
    slides: [], slideElements: [], presentationThemes: [], lyricThemes: [],
    overlayThemes: [], overlays: [], stages: [],
  } as unknown as AppSnapshot;
}

let directory: string;
let source: string;
let library: MediaLibraryService;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'cast-reclaim-'));
  source = path.join(directory, 'source.png');
  await writeFile(source, 'media bytes');
  library = new MediaLibraryService(directory);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('media library reclamation', () => {
  it('waits for a startup adoption to commit before taking the reference snapshot', async () => {
    const committing = deferred();
    const finishCommit = deferred();
    let currentSource = source;
    const original = {
      getMediaAssets: vi.fn(async () => snapshotWithSource(currentSource).mediaAssets),
      getSnapshot: vi.fn(async () => snapshotWithSource(currentSource)),
      updateMediaAssetSrc: vi.fn(async (_id: string, src: string) => {
        committing.resolve();
        await finishCommit.promise;
        currentSource = src;
        return { upserts: { mediaAssets: [{ id: 'asset', src }] } };
      }),
    };
    const repo = library.coordinateRepository(original);
    const adoption = library.adoptExistingAssets(repo as unknown as MediaLibraryAdoptionRepository);
    await committing.promise;
    const reclaim = library.reclaim(repo as unknown as MediaLibraryReclaimRepository);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const snapshotsBeforeCommit = original.getSnapshot.mock.calls.length;
    finishCommit.resolve();
    const [adopted, reclaimed] = await Promise.all([adoption, reclaim]);
    expect(snapshotsBeforeCommit).toBe(0);
    expect(adopted.adopted).toBe(1);
    expect(reclaimed).toMatchObject({ removedFiles: 0, keptFiles: 1 });
    const fileName = `${createHash('sha256').update('media bytes').digest('hex')}.png`;
    await expect(readFile(path.join(library.libraryDirectory, fileName), 'utf8')).resolves.toBe('media bytes');
    expect(currentSource).toBe(`cast-media://library/${fileName}`);
  });

  it('finishes the scan before a relink copies and commits, even when an orphan already exists', async () => {
    const reference = await library.adopt(source);
    const scanStarted = deferred();
    const finishScan = deferred();
    let currentSource = source;
    const original = {
      getSnapshot: vi.fn(async () => {
        const snapshot = snapshotWithSource(currentSource);
        scanStarted.resolve();
        await finishScan.promise;
        return snapshot;
      }),
      updateMediaAssetSrc: vi.fn(async (_id: string, src: string) => { currentSource = src; }),
    };
    const repo = library.coordinateRepository(original);
    const reclaim = library.reclaim(repo as unknown as MediaLibraryReclaimRepository);
    await scanStarted.promise;
    const entered = vi.fn();
    const relink = library.withRepository(repo, async (unlocked) => {
      entered();
      const src = await library.adopt(source);
      await unlocked.updateMediaAssetSrc('asset', src);
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const enteredDuringScan = entered.mock.calls.length;
    finishScan.resolve();
    const [reclaimed] = await Promise.all([reclaim, relink]);
    expect(enteredDuringScan).toBe(0);
    expect(reclaimed.removedFiles).toBe(1);
    expect(currentSource).toBe(reference);
    const fileName = reference.slice('cast-media://library/'.length);
    await expect(readFile(path.join(library.libraryDirectory, fileName), 'utf8')).resolves.toBe('media bytes');
  });

  it('gates ordinary repository writes and releases the gate after failures', async () => {
    const scanStarted = deferred();
    const finishScan = deferred();
    const original = {
      getSnapshot: vi.fn(async () => { scanStarted.resolve(); await finishScan.promise; throw new Error('scan failed'); }),
      applyPatch: vi.fn(async () => 'patched'),
    };
    // PersistenceServiceProxy installs nonconfigurable own methods.
    Object.defineProperty(original, 'applyPatch', { value: original.applyPatch, configurable: false, writable: false });
    const repo = library.coordinateRepository(original);
    const reclaim = library.reclaim(repo as unknown as MediaLibraryReclaimRepository);
    const failed = expect(reclaim).rejects.toThrow('scan failed');
    await scanStarted.promise;
    const write = repo.applyPatch();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const writesDuringScan = original.applyPatch.mock.calls.length;
    finishScan.resolve();
    await failed;
    await expect(write).resolves.toBe('patched');
    expect(writesDuringScan).toBe(0);
  });

  it('keeps a library file referenced by a legacy absolute path or file URL', async () => {
    const reference = await library.adopt(source);
    const fileName = reference.slice('cast-media://library/'.length);
    const target = path.join(library.libraryDirectory, fileName);
    for (const source of [target, pathToFileURL(target).href]) {
      const repo = { getSnapshot: async () => snapshotWithSource(source) };
      await expect(library.reclaim(repo as unknown as MediaLibraryReclaimRepository))
        .resolves.toMatchObject({ removedFiles: 0, keptFiles: 1 });
    }
    await expect(readFile(target, 'utf8')).resolves.toBe('media bytes');
  });
});
