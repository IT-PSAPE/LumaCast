// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import type { BundleManifest } from '@lumacast/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptBundleMediaFiles, bundleMediaSources, collectBundleMediaFiles, estimateBundleMediaBytes, withoutForeignPaths } from '../../../apps/cast/main/bundle-media';
import { listDeckBundleMediaEntries, writeDeckBundleArchive } from '../../../apps/cast/main/deck-bundle-archive';

let project: ReturnType<typeof createTestRepository>;
let base: BundleManifest;
beforeAll(async () => {
  project = createTestRepository({ seed: false });
  const { itemId } = await project.repository.createItem({ type: 'presentation', title: 'Evening' });
  base = await project.repository.exportBundle({ itemIds: [itemId] });
});
afterAll(() => { project.close(); project.cleanup(); });

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'cast-bundle-media-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function imageElement(id: string, src: string) {
  return {
    id, slideId: 'slide-1', type: 'image', x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, zIndex: 0, layer: 'media',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', payload: { src, mediaAssetId: null },
  };
}

/** The exported manifest with an image element per source, and optionally library rows. */
function manifestWith(elementSources: string[], assets: Array<{ id: string; type: 'image' | 'video' | 'audio'; src: string }> = []): BundleManifest {
  const manifest = structuredClone(base);
  const slide = manifest.items[0]!.slides[0] ?? { id: 'slide-1', width: 1920, height: 1080, notes: '', order: 0, background: null, elements: [] };
  // The bundle walker visits elements last to first; store them reversed so sources are seen in the order given.
  slide.elements = elementSources.map((src, index) => imageElement(`el-${index}`, src)).reverse() as never;
  manifest.items[0]!.slides = [slide];
  manifest.mediaAssets = assets.map((asset) => ({ ...asset, name: asset.id, width: null, height: null, duration: null }));
  return manifest;
}

async function file(name: string, contents: string | Buffer = name): Promise<string> {
  const target = path.join(dir, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents);
  return target;
}

describe('bundleMediaSources', () => {
  it('reads element sources with their kind, then library rows, without overriding the first kind', () => {
    const sources = bundleMediaSources(manifestWith(['/a.png'], [{ id: 'x', type: 'audio', src: '/song.mp3' }, { id: 'y', type: 'video', src: '/a.png' }]));
    expect([...sources]).toEqual([['/a.png', 'image'], ['/song.mp3', 'audio']]);
  });
});

describe('collectBundleMediaFiles', () => {
  it('gives two files with the same basename distinct media entries', async () => {
    const one = await file('one/photo.png', 'one');
    const two = await file('two/photo.png', 'two!');
    const { files, mediaFiles } = await collectBundleMediaFiles(manifestWith([one, two]));
    expect(files).toEqual([{ entry: 'media/photo.png', path: one }, { entry: 'media/photo-2.png', path: two }]);
    expect(mediaFiles).toEqual([
      { source: one, entry: 'media/photo.png', size: 3 },
      { source: two, entry: 'media/photo-2.png', size: 4 },
    ]);
  });

  it('treats entry names as case-insensitive when making them distinct', async () => {
    const one = await file('one/Photo.png');
    const two = await file('two/photo.png');
    const { files } = await collectBundleMediaFiles(manifestWith([one, two]));
    expect(new Set(files.map((entry) => entry.entry.toLowerCase())).size).toBe(2);
  });

  it('shares one entry between sources that resolve to the same file', async () => {
    const real = await file('clip.png', 'pixels');
    const asUrl = `file://${real}`;
    const { files, mediaFiles } = await collectBundleMediaFiles(manifestWith([real, asUrl]));
    expect(files).toEqual([{ entry: 'media/clip.png', path: real }]);
    expect(mediaFiles).toEqual([
      { source: real, entry: 'media/clip.png', size: 6 },
      { source: asUrl, entry: 'media/clip.png', size: 6 },
    ]);
  });

  it('skips missing, directory and non-local sources', async () => {
    const real = await file('real.png');
    await mkdir(path.join(dir, 'folder'));
    const manifest = manifestWith([
      path.join(dir, 'missing.png'), path.join(dir, 'folder'), 'http://example.com/a.png', 'https://example.com/b.png', 'blob:abc', 'relative/c.png', real,
    ]);
    const { files, mediaFiles } = await collectBundleMediaFiles(manifest);
    expect(files).toEqual([{ entry: 'media/real.png', path: real }]);
    expect(mediaFiles.map((media) => media.source)).toEqual([real]);
  });

  it('sanitizes unsafe names and extensions', async () => {
    const odd = await file('we ird$name.p-ng!');
    const { files } = await collectBundleMediaFiles(manifestWith([odd]));
    expect(files[0]!.entry).toMatch(/^media\/[A-Za-z0-9 ._-]+$/);
    expect(files[0]!.entry).not.toContain('!');
  });

  it('returns nothing when no source is a readable local file', async () => {
    await expect(collectBundleMediaFiles(manifestWith(['http://x/y.png']))).resolves.toEqual({ files: [], mediaFiles: [] });
  });
});

describe('estimateBundleMediaBytes', () => {
  it('sums readable files and ignores missing, directory and non-local sources', async () => {
    const a = await file('a.bin', Buffer.alloc(10));
    const b = await file('b.bin', Buffer.alloc(32));
    await mkdir(path.join(dir, 'folder'));
    await expect(estimateBundleMediaBytes([a, b, path.join(dir, 'missing.bin'), path.join(dir, 'folder'), 'http://x/y', 'blob:z'])).resolves.toBe(42);
    await expect(estimateBundleMediaBytes([])).resolves.toBe(0);
  });
});

describe('adoptBundleMediaFiles', () => {
  async function bundleWithMedia() {
    const one = await file('one/pic.png', 'first');
    const two = await file('two/pic.png', 'second');
    const song = await file('song.mp3', 'tune');
    const manifest = manifestWith([one, two], [{ id: 'song', type: 'audio', src: song }]);
    const { files, mediaFiles } = await collectBundleMediaFiles(manifest);
    manifest.mediaFiles = mediaFiles;
    const archive = path.join(dir, 'deck.cst');
    await writeDeckBundleArchive(archive, manifest, files);
    return { archive, manifest, one, two, song };
  }

  function elementSources(manifest: BundleManifest): string[] {
    return manifest.items[0]!.slides[0]!.elements.map((element) => (element.payload as { src: string }).src).reverse();
  }

  /** Records what it was given and the extracted bytes, so tests can see the temp files. */
  function recordingAdopt() {
    const seen: Array<{ path: string; kind: string; bytes: string }> = [];
    const adopt = vi.fn(async (filePath: string, kind: string) => {
      seen.push({ path: filePath, kind, bytes: (await readFile(filePath)).toString() });
      return `cast-media://library/${'0'.repeat(63)}${seen.length}.bin`;
    });
    return { adopt, seen };
  }

  it('returns the manifest untouched when it carries no media files', async () => {
    const manifest = manifestWith(['/x.png']);
    const adopt = vi.fn();
    await expect(adoptBundleMediaFiles(path.join(dir, 'none.cst'), manifest, adopt)).resolves.toBe(manifest);
    expect(adopt).not.toHaveBeenCalled();
  });

  it('adopts each file with its kind and rewrites element and library-row sources', async () => {
    const { archive, manifest, one, two, song } = await bundleWithMedia();
    const { adopt, seen } = recordingAdopt();
    const next = await adoptBundleMediaFiles(archive, manifest, adopt);
    expect(seen.map(({ kind, bytes }) => ({ kind, bytes }))).toEqual([
      { kind: 'image', bytes: 'first' }, { kind: 'image', bytes: 'second' }, { kind: 'audio', bytes: 'tune' },
    ]);
    expect(seen.map((entry) => path.extname(entry.path))).toEqual(['.png', '.png', '.mp3']);
    expect(elementSources(next)).toEqual([expect.stringMatching(/0001\.bin$/), expect.stringMatching(/0002\.bin$/)]);
    expect(next.mediaAssets![0]!.src).toMatch(/0003\.bin$/);
    expect(next.mediaFiles).toEqual([]);
    // The input is not modified.
    expect(elementSources(manifest)).toEqual([one, two]);
    expect(manifest.mediaAssets![0]!.src).toBe(song);
    expect(manifest.mediaFiles).toHaveLength(3);
  });

  it('adopts a shared entry once and points every source at the same copy', async () => {
    const real = await file('clip.png', 'pixels');
    const asUrl = `file://${real}`;
    const manifest = manifestWith([real, asUrl]);
    const { files, mediaFiles } = await collectBundleMediaFiles(manifest);
    manifest.mediaFiles = mediaFiles;
    const archive = path.join(dir, 'shared.cst');
    await writeDeckBundleArchive(archive, manifest, files);
    const { adopt } = recordingAdopt();
    const next = await adoptBundleMediaFiles(archive, manifest, adopt);
    expect(adopt).toHaveBeenCalledTimes(1);
    const sources = elementSources(next);
    expect(sources[0]).toBe(sources[1]);
    expect(sources[0]).toMatch(/^cast-media:\/\/library\//);
  });

  it('removes the temp extraction directory afterwards, also when adopting fails', async () => {
    const { archive, manifest } = await bundleWithMedia();
    const directories = new Set<string>();
    await adoptBundleMediaFiles(archive, manifest, async (filePath) => { directories.add(path.dirname(filePath)); return 'adopted'; });
    await adoptBundleMediaFiles(archive, manifest, async (filePath) => { directories.add(path.dirname(filePath)); throw new Error('nope'); });
    expect(directories.size).toBe(2);
    for (const directory of directories) {
      expect(path.basename(directory)).toMatch(/^lumacast-import-/);
      await expect(readdir(directory)).rejects.toThrow(/ENOENT/);
    }
  });

  it('leaves a source unchanged when adopting its file throws', async () => {
    const { archive, manifest, one, two, song } = await bundleWithMedia();
    const adopt = vi.fn(async (_filePath: string, kind: string) => {
      if (kind === 'audio') throw new Error('not audio');
      return `adopted-${adopt.mock.calls.length}`;
    });
    const next = await adoptBundleMediaFiles(archive, manifest, adopt);
    expect(elementSources(next)).toEqual(['adopted-1', 'adopted-2']);
    expect(next.mediaAssets![0]!.src).toBe(song);
    expect(elementSources(manifest)).toEqual([one, two]);
    expect(next.mediaFiles).toEqual([]);
  });

  it('treats a null adoption, a missing archive entry and an unknown source as not adopted', async () => {
    const { archive, manifest, one, two } = await bundleWithMedia();
    const nullAdopt = await adoptBundleMediaFiles(archive, manifest, async () => null);
    expect(elementSources(nullAdopt)).toEqual([one, two]);
    const edited = structuredClone(manifest);
    edited.mediaFiles = [
      { source: one, entry: 'media/does-not-exist.png', size: 1 },
      { source: '/not-used-anywhere.png', entry: 'media/pic.png', size: 1 },
    ];
    const adopt = vi.fn(async () => 'adopted');
    const next = await adoptBundleMediaFiles(archive, edited, adopt);
    expect(adopt).not.toHaveBeenCalled();
    expect(elementSources(next)).toEqual([one, two]);
    expect(next.mediaFiles).toEqual([]);
  });
});

describe('export through the archive', () => {
  it('writes the collected files under media/ and lists them', async () => {
    const one = await file('one/pic.png', 'first');
    const two = await file('two/pic.png', 'second');
    const manifest = manifestWith([one, two]);
    const { files, mediaFiles } = await collectBundleMediaFiles(manifest);
    manifest.mediaFiles = mediaFiles;
    const archive = path.join(dir, 'out.cst');
    await writeDeckBundleArchive(archive, manifest, files);
    expect(await listDeckBundleMediaEntries(archive)).toEqual([
      { entry: 'media/pic.png', size: 5 }, { entry: 'media/pic-2.png', size: 6 },
    ]);
  });
});

describe('withoutForeignPaths', () => {
  const library = `cast-media://library/${'a'.repeat(64)}.png`;

  it('leaves files of the bundle, the library and this project, and what is not a file', () => {
    const manifest = manifestWith(['/in/bundle.png', library, '/known.png', 'https://example.com/a.png']);
    manifest.mediaFiles = [{ source: '/in/bundle.png', entry: 'media/bundle.png', size: 1 }];
    expect(withoutForeignPaths(manifest, (source) => source === '/known.png')).toBe(manifest);
  });

  it.each([
    ['an absolute path', '/Users/ana/.ssh/id_ed25519', 'id_ed25519'],
    ['an encoded path', 'cast-media://%2FUsers%2Fana%2Fkey.pem', 'key.pem'],
    ['a twice encoded path', 'cast-media://%252FUsers%252Fana%252Fkey.pem', undefined],
    ['a Windows share', String.raw`\\evil.test\s\x.png`, 'x.png'],
    ['an encoded Windows share', 'cast-media://%5C%5Cevil.test%5Cs%5Cx.png', 'x.png'],
    ['a file URL on another machine', 'file://evil.test/s/x.png', 'x.png'],
    ['an unusual spelling', 'FILE:///etc/passwd', 'passwd'],
    ['a space in front', ' //evil.test/s/x.png', 'x.png'],
    ['a tab inside', 'fi\tle://evil.test/s/x.png', 'x.png'],
    ['a line break in front', '\n\\\\evil.test\\s\\x.png', 'x.png'],
  ])('replaces %s by a file that is missing', (_what, source, name) => {
    const manifest = manifestWith([source], [{ id: 'row', type: 'image', src: source }]);
    const bare = manifestWith([source]);
    for (const input of [manifest, bare]) {
      const result = withoutForeignPaths(input, () => false);
      const [replacement] = [...bundleMediaSources(result).keys()];
      expect(replacement).toMatch(/^cast-media:\/\/library\/[0-9a-f]{64}(\.[a-z0-9]+)?$/);
      expect([...bundleMediaSources(result).keys()]).toHaveLength(1);
      expect(JSON.stringify([result.items, result.mediaAssets?.map(({ src }) => src)])).not.toContain(JSON.stringify(source).slice(1, -1));
      expect(result.mediaAssets).toHaveLength(1);
      // The same path always gives the same one, so a choice made in the dialog still finds it.
      expect([...bundleMediaSources(withoutForeignPaths(input, () => false)).keys()]).toEqual([replacement]);
    }
    if (name) expect(withoutForeignPaths(bare, () => false).mediaAssets?.[0]?.name).toBe(name);
  });

  it('is asked about when importing, although the file is there', async () => {
    const secret = await file('secret.png');
    const target = createTestRepository({ seed: false });
    try {
      const safe = withoutForeignPaths(manifestWith([secret]), () => false);
      expect(target.repository.inspectImportBundle(safe).connections).toEqual([
        expect.objectContaining({ kind: 'media', name: 'secret.png', mediaType: 'image' }),
      ]);
      const { snapshot, pending } = target.repository.finalizeImportBundle(safe, { decisions: [], connections: [] });
      expect(pending).toHaveLength(1);
      expect(JSON.stringify(snapshot)).not.toContain(secret);
    } finally {
      target.close();
      target.cleanup();
    }
  });
});
