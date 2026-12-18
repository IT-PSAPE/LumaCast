import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDeckBundleArchive, writeDeckBundleArchive } from '../../../apps/cast/main/deck-bundle-archive';
import { isAvContainer, isAvContainerMime, mediaFileAccept, mediaFileExtension } from '../../../apps/cast/shared/media-file-kinds';

describe('deck import integrity', () => {
  let project: ReturnType<typeof createTestRepository>;
  let file: string;
  let valid: Buffer;
  let end: number;
  let central: number;
  let data: number;
  beforeAll(async () => {
    project = createTestRepository({ seed: false });
    file = path.join(project.paths.root, 'test.cst');
    const { itemId } = project.repository.createItem({ type: 'presentation', title: 'Evening' });
    await writeDeckBundleArchive(file, project.repository.exportBundle({ itemIds: [itemId] }));
    valid = await readFile(file);
    end = valid.length - 22;
    central = valid.readUInt32LE(end + 16);
    data = 30 + valid.readUInt16LE(26);
  });
  afterAll(() => { project.close(); project.cleanup(); });

  async function read(bytes: Buffer) {
    await writeFile(file, bytes);
    return readDeckBundleArchive(file);
  }

  it('rejects incomplete exports, including a truncated directory record', async () => {
    await expect(read(valid.subarray(0, central))).rejects.toThrow('Invalid bundle archive');
    await expect(read(valid.subarray(0, end + 5))).rejects.toThrow('Invalid bundle archive');
  });

  // Mutate a fresh copy of a genuine Cast export for each damaged ZIP field.
  const damage: [string, (bytes: Buffer) => void][] = [
    ['multiple entries', b => b.writeUInt16LE(2, end + 10)],
    ['unavailable volume', b => b.writeUInt16LE(1, end + 4)],
    ['directory on a separate volume', b => b.writeUInt16LE(1, end + 6)],
    ['manifest on a separate volume', b => b.writeUInt16LE(1, central + 34)],
    ['directory running past the footer', b => b.writeUInt32LE(end, end + 16)],
    ['directory too small for an entry', b => b.writeUInt32LE(16, end + 12)],
    ['directory size mismatch', b => b.writeUInt32LE(46, end + 12)],
    ['truncated archive comment', b => b.writeUInt16LE(65535, end + 20)],
    ['truncated entry comment', b => b.writeUInt16LE(65535, central + 32)],
    ['truncated directory extra field', b => b.writeUInt16LE(65535, central + 30)],
    ['missing directory signature', b => b.writeUInt32LE(0, central)],
    ['missing name', b => b.writeUInt16LE(0, central + 28)],
    ['name outside directory', b => b.writeUInt16LE(65535, central + 28)],
    ['header inside directory', b => b.writeUInt32LE(central, central + 42)],
    ['missing local signature', b => b.writeUInt32LE(0, 0)],
    ['local size mismatch', b => b.writeUInt32LE(0, 18)],
    ['directory size differs from local size', b => b.writeUInt32LE(0, central + 20)],
    ['uncompressed size mismatch', b => b.writeUInt32LE(0, central + 24)],
    ['truncated extra field', b => b.writeUInt16LE(65535, 28)],
    ['data overlaps directory', b => b.writeUInt16LE(1, 28)],
    ['different entry names', b => b.write('x', 30)],
    ['different checksums', b => b.writeUInt32LE((b.readUInt32LE(14) ^ 1) >>> 0, 14)],
    ['changed payload', b => { b[data] ^= 1; }],
  ];
  it.each(damage)('rejects %s', async (_description, corrupt) => {
    const archive = Buffer.from(valid);
    corrupt(archive);
    await expect(read(archive)).rejects.toThrow('Invalid bundle archive');
  });

  it.each(['local header', 'central directory'])('checks the compression method in the %s', async (header) => {
    const archive = Buffer.from(valid);
    archive.writeUInt16LE(8, header === 'local header' ? 8 : central + 10);
    await expect(read(archive)).rejects.toThrow('Unsupported bundle compression');
  });

  it('requires the manifest entry even when both names match', async () => {
    const archive = Buffer.from(valid);
    archive.write('settings.json', 30);
    archive.write('settings.json', central + 46);
    await expect(read(archive)).rejects.toThrow('Invalid bundle entry');
  });

  it('reports malformed JSON separately from checksum corruption', async () => {
    const archive = Buffer.from(valid);
    archive.write('!', data);
    const checksum = crc32(archive.subarray(data, central));
    archive.writeUInt32LE(checksum, 14);
    archive.writeUInt32LE(checksum, central + 16);
    await expect(read(archive)).rejects.toThrow('Invalid bundle manifest');
  });
});

it('allows mixed audio/video containers in either picker and keeps images separate', () => {
  expect(mediaFileExtension('no extension')).toBe('');
  expect(isAvContainer('recording.FINAL.Mp4')).toBe(true);
  expect(isAvContainerMime('VIDEO/QuickTime')).toBe(true);
  expect(isAvContainerMime('image/jpeg')).toBe(false);
  expect(mediaFileAccept('video').split(',')).toContain('.mp4');
  expect(mediaFileAccept('audio').split(',')).toContain('.mp4');
  expect(mediaFileAccept('image').split(',')).not.toContain('.mp4');
});
