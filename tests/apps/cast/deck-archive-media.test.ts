// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DECK_BUNDLE_SIZE_LIMIT_MESSAGE,
  assertDeckBundleWithinSizeLimits,
  extractDeckBundleMediaEntry,
  listDeckBundleMediaEntries,
  readDeckBundleArchive,
  writeDeckBundleArchive,
} from '../../../apps/cast/main/deck-bundle-archive';

/** Builds a stored ZIP by hand so tests can produce archives the writer would refuse. */
function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('deck bundle archive with media', () => {
  let project: ReturnType<typeof createTestRepository>;
  let manifest: ReturnType<typeof project.repository.exportBundle>;
  let dir: string;
  let archive: string;
  let mediaA: string;
  let mediaB: string;
  const bytesA = Buffer.from('first media file, line one\nline two\n');
  const bytesB = Buffer.alloc(200_000, 0xab);

  beforeAll(() => {
    project = createTestRepository({ seed: false });
    const { itemId } = project.repository.createItem({ type: 'presentation', title: 'Evening' });
    manifest = project.repository.exportBundle({ itemIds: [itemId] });
  });
  afterAll(() => { project.close(); project.cleanup(); });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'cast-archive-media-'));
    archive = path.join(dir, 'deck.cst');
    mediaA = path.join(dir, 'a.bin');
    mediaB = path.join(dir, 'b.bin');
    await writeFile(mediaA, bytesA);
    await writeFile(mediaB, bytesB);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('round-trips the manifest and extracts every media entry byte for byte', async () => {
    await writeDeckBundleArchive(archive, manifest, [
      { entry: 'media/a.bin', path: mediaA },
      { entry: 'media/b.bin', path: mediaB },
    ]);
    expect(await readDeckBundleArchive(archive)).toEqual(manifest);
    expect(await listDeckBundleMediaEntries(archive)).toEqual([
      { entry: 'media/a.bin', size: bytesA.length },
      { entry: 'media/b.bin', size: bytesB.length },
    ]);

    const outA = path.join(dir, 'out', 'nested', 'a.bin');
    const outB = path.join(dir, 'out', 'b.bin');
    await extractDeckBundleMediaEntry(archive, 'media/a.bin', outA);
    await extractDeckBundleMediaEntry(archive, 'media/b.bin', outB);
    expect(await readFile(outA)).toEqual(bytesA);
    expect(await readFile(outB)).toEqual(bytesB);
    expect(await readdir(path.join(dir, 'out'))).not.toContain('b.bin.partial');
  });

  it('extracts an empty media entry and rejects unknown entries', async () => {
    const empty = path.join(dir, 'empty.bin');
    await writeFile(empty, '');
    await writeDeckBundleArchive(archive, manifest, [{ entry: 'media/empty.bin', path: empty }]);
    const out = path.join(dir, 'empty.out');
    await extractDeckBundleMediaEntry(archive, 'media/empty.bin', out);
    expect((await readFile(out)).length).toBe(0);
    await expect(extractDeckBundleMediaEntry(archive, 'media/missing.bin', path.join(dir, 'x'))).rejects.toThrow('Invalid bundle entry');
    await expect(extractDeckBundleMediaEntry(archive, 'manifest.json', path.join(dir, 'x'))).rejects.toThrow('Invalid bundle entry');
  });

  it('writes a manifest-only archive when there is no media, and still reads old single-entry archives', async () => {
    await writeDeckBundleArchive(archive, manifest);
    expect(await listDeckBundleMediaEntries(archive)).toEqual([]);
    const legacy = path.join(dir, 'legacy.cst');
    await writeFile(legacy, buildZip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]));
    expect(await readDeckBundleArchive(legacy)).toEqual(manifest);
  });

  it('writes manifest.json first and leaves no partial file behind', async () => {
    await writeDeckBundleArchive(archive, manifest, [{ entry: 'media/a.bin', path: mediaA }]);
    const bytes = await readFile(archive);
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(bytes.subarray(30, 30 + 'manifest.json'.length).toString()).toBe('manifest.json');
    expect(await readdir(dir)).not.toContain('deck.cst.partial');
  });

  it('fails extraction on a checksum mismatch and leaves no output', async () => {
    await writeDeckBundleArchive(archive, manifest, [
      { entry: 'media/a.bin', path: mediaA },
      { entry: 'media/b.bin', path: mediaB },
    ]);
    const bytes = await readFile(archive);
    const at = bytes.indexOf(bytesA);
    expect(at).toBeGreaterThan(0);
    bytes[at + 3] ^= 0xff;
    await writeFile(archive, bytes);

    const out = path.join(dir, 'out', 'a.bin');
    await expect(extractDeckBundleMediaEntry(archive, 'media/a.bin', out)).rejects.toThrow('Invalid bundle archive');
    const left = await readdir(path.join(dir, 'out'));
    expect(left).toEqual([]);
    // The untouched entry is still extractable.
    await extractDeckBundleMediaEntry(archive, 'media/b.bin', path.join(dir, 'out', 'b.bin'));
  });

  it.each(['media/../x', 'media/a/b', 'media/a\\b', 'media/', 'media/..', 'other.txt', 'manifest.json', `media/${'x'.repeat(256)}`])(
    'rejects entry name %j on write',
    async (entry) => {
      await expect(writeDeckBundleArchive(archive, manifest, [{ entry, path: mediaA }])).rejects.toThrow('Invalid bundle entry');
      expect(await readdir(dir)).not.toContain('deck.cst');
      expect(await readdir(dir)).not.toContain('deck.cst.partial');
    },
  );

  it('rejects duplicate entry names on write', async () => {
    await expect(writeDeckBundleArchive(archive, manifest, [
      { entry: 'media/a.bin', path: mediaA },
      { entry: 'media/a.bin', path: mediaB },
    ])).rejects.toThrow('Invalid bundle entry');
  });

  it.each(['media/../x', 'media/a/b', 'other.txt', 'media/'])('rejects entry name %j on read', async (name) => {
    const manifestData = Buffer.from(JSON.stringify(manifest));
    await writeFile(archive, buildZip([
      { name: 'manifest.json', data: manifestData },
      { name, data: Buffer.from('x') },
    ]));
    await expect(readDeckBundleArchive(archive)).rejects.toThrow(/Invalid bundle (entry|archive)/);
    await expect(listDeckBundleMediaEntries(archive)).rejects.toThrow(/Invalid bundle (entry|archive)/);
  });

  it('rejects duplicate names and a missing leading manifest on read', async () => {
    const manifestData = Buffer.from(JSON.stringify(manifest));
    await writeFile(archive, buildZip([
      { name: 'manifest.json', data: manifestData },
      { name: 'media/a.bin', data: Buffer.from('1') },
      { name: 'media/a.bin', data: Buffer.from('2') },
    ]));
    await expect(readDeckBundleArchive(archive)).rejects.toThrow('Invalid bundle entry');

    await writeFile(archive, buildZip([
      { name: 'media/a.bin', data: Buffer.from('1') },
      { name: 'manifest.json', data: manifestData },
    ]));
    await expect(readDeckBundleArchive(archive)).rejects.toThrow('Invalid bundle entry');
  });

  it('reads a manifest followed by media written by another tool', async () => {
    await writeFile(archive, buildZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'media/x.bin', data: Buffer.from('payload') },
    ]));
    expect(await readDeckBundleArchive(archive)).toEqual(manifest);
    expect(await listDeckBundleMediaEntries(archive)).toEqual([{ entry: 'media/x.bin', size: 7 }]);
  });

  describe('4 GB limit', () => {
    const limit = DECK_BUNDLE_SIZE_LIMIT_MESSAGE;

    it('uses the agreed message', () => {
      expect(limit).toBe('The file would be larger than 4 GB. Export fewer items, or turn off Include media files.');
    });

    it('accepts archives that fit', () => {
      expect(() => assertDeckBundleWithinSizeLimits([
        { entry: 'manifest.json', size: 1000 },
        { entry: 'media/a.bin', size: 0xffffffff - 1000 - 500 },
      ])).not.toThrow();
    });

    it('rejects a single entry of 0xFFFFFFFF bytes or more', () => {
      expect(() => assertDeckBundleWithinSizeLimits([{ entry: 'media/a.bin', size: 0xffffffff }])).toThrow(limit);
    });

    it('rejects a total that would pass 0xFFFFFFFF bytes', () => {
      expect(() => assertDeckBundleWithinSizeLimits([
        { entry: 'media/a.bin', size: 0x80000000 },
        { entry: 'media/b.bin', size: 0x80000000 },
      ])).toThrow(limit);
    });

    it('rejects more than 65535 entries', () => {
      const many = Array.from({ length: 65536 }, (_, index) => ({ entry: `media/${index}`, size: 0 }));
      expect(() => assertDeckBundleWithinSizeLimits(many)).toThrow(limit);
    });

    it('writes nothing when the check fails', async () => {
      const missing = path.join(dir, 'missing.bin');
      await expect(writeDeckBundleArchive(archive, manifest, [{ entry: 'media/m.bin', path: missing }])).rejects.toThrow();
      expect(await readdir(dir)).not.toContain('deck.cst.partial');
    });
  });

  it('removes the partial file when the write fails after data was written', async () => {
    // A non-empty directory at the target makes the final rename fail.
    const blocked = path.join(dir, 'blocked.cst');
    await mkdir(blocked);
    await writeFile(path.join(blocked, 'keep.txt'), 'x');
    await expect(writeDeckBundleArchive(blocked, manifest, [{ entry: 'media/a.bin', path: mediaA }])).rejects.toThrow();
    expect(await readdir(dir)).not.toContain('blocked.cst.partial');
    expect(await readdir(blocked)).toEqual(['keep.txt']);
  });
});
