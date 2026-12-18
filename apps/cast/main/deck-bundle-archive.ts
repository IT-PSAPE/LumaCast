import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { validateBundleManifest } from '@lumacast/protocol';
import type { CodecContext } from '@lumacast/protocol';
import type { BundleManifest } from '@lumacast/protocol';

/**
 * A .cst bundle is a plain ZIP with stored (method 0) entries: `manifest.json` first, then media under `media/`.
 * There is no ZIP64 support, so every size and offset fits in 32 bits.
 */

const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const MANIFEST_ENTRY_NAME = 'manifest.json';
const MEDIA_ENTRY_PREFIX = 'media/';
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;
const MAX_UINT32 = 0xffffffff;
const MAX_ENTRY_COUNT = 0xffff;
const MAX_ENTRY_NAME_BYTES = 255;
const MAX_COMMENT_BYTES = 0xffff;
const MAX_DIRECTORY_BYTES = 32 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024 * 1024;

export const DECK_BUNDLE_SIZE_LIMIT_MESSAGE =
  'The file would be larger than 4 GB. Export fewer items, or turn off Include media files.';

export interface DeckBundleMediaFile {
  /** `media/<name>` inside the archive. */
  entry: string;
  /** Absolute path of the file on disk. */
  path: string;
}

interface ZipEntry {
  name: string;
  nameBytes: Buffer;
  crc: number;
  size: number;
  localOffset: number;
}

function invalidArchive(): Error {
  return new Error('Invalid bundle archive.');
}

function assertEntryName(name: string): void {
  if (name === MANIFEST_ENTRY_NAME) {
    return;
  }
  if (!name.startsWith(MEDIA_ENTRY_PREFIX)) {
    throw new Error('Invalid bundle entry.');
  }
  const leaf = name.slice(MEDIA_ENTRY_PREFIX.length);
  if (
    leaf === '' ||
    leaf === '.' ||
    leaf === '..' ||
    leaf.includes('/') ||
    leaf.includes('\\') ||
    leaf.includes('\0') ||
    Buffer.byteLength(name, 'utf8') > MAX_ENTRY_NAME_BYTES
  ) {
    throw new Error('Invalid bundle entry.');
  }
}

/** Throws the size-limit error when a ZIP of these entries (plus the end record) cannot be written without ZIP64. */
export function assertDeckBundleWithinSizeLimits(entries: ReadonlyArray<{ entry: string; size: number }>): void {
  if (entries.length > MAX_ENTRY_COUNT) {
    throw new Error(DECK_BUNDLE_SIZE_LIMIT_MESSAGE);
  }
  let total = END_RECORD_SIZE;
  for (const { entry, size } of entries) {
    if (size >= MAX_UINT32) {
      throw new Error(DECK_BUNDLE_SIZE_LIMIT_MESSAGE);
    }
    const nameLength = Buffer.byteLength(entry, 'utf8');
    total += LOCAL_HEADER_SIZE + CENTRAL_HEADER_SIZE + 2 * nameLength + size;
  }
  if (total > MAX_UINT32) {
    throw new Error(DECK_BUNDLE_SIZE_LIMIT_MESSAGE);
  }
}

async function checksumFile(filePath: string): Promise<{ crc: number; size: number }> {
  let crc = 0;
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    const bytes = chunk as Buffer;
    crc = crc32(bytes, crc);
    size += bytes.length;
  }
  return { crc, size };
}

function localHeader(entry: ZipEntry): Buffer {
  const header = Buffer.alloc(LOCAL_HEADER_SIZE);
  header.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.size, 18);
  header.writeUInt32LE(entry.size, 22);
  header.writeUInt16LE(entry.nameBytes.length, 26);
  return Buffer.concat([header, entry.nameBytes]);
}

function centralHeader(entry: ZipEntry): Buffer {
  const header = Buffer.alloc(CENTRAL_HEADER_SIZE);
  header.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.size, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  header.writeUInt32LE(entry.localOffset, 42);
  return Buffer.concat([header, entry.nameBytes]);
}

export async function writeDeckBundleArchive(
  filePath: string,
  manifest: BundleManifest,
  mediaFiles: readonly DeckBundleMediaFile[] = [],
): Promise<void> {
  validateBundleManifest(manifest, archiveContext('writeDeckBundleArchive'));
  const manifestData = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');

  const seen = new Set<string>([MANIFEST_ENTRY_NAME]);
  for (const { entry } of mediaFiles) {
    assertEntryName(entry);
    if (seen.has(entry)) {
      throw new Error('Invalid bundle entry.');
    }
    seen.add(entry);
  }

  // Cheap early check from file sizes, before reading any media bytes.
  const sizes = await Promise.all(mediaFiles.map(async (file) => (await stat(file.path)).size));
  assertDeckBundleWithinSizeLimits([
    { entry: MANIFEST_ENTRY_NAME, size: manifestData.length },
    ...mediaFiles.map((file, index) => ({ entry: file.entry, size: sizes[index] })),
  ]);

  // First pass: checksums, so local headers are self-describing.
  const entries: ZipEntry[] = [
    { name: MANIFEST_ENTRY_NAME, nameBytes: Buffer.from(MANIFEST_ENTRY_NAME, 'utf8'), crc: crc32(manifestData), size: manifestData.length, localOffset: 0 },
  ];
  for (const file of mediaFiles) {
    const { crc, size } = await checksumFile(file.path);
    entries.push({ name: file.entry, nameBytes: Buffer.from(file.entry, 'utf8'), crc, size, localOffset: 0 });
  }
  assertDeckBundleWithinSizeLimits(entries.map((entry) => ({ entry: entry.name, size: entry.size })));

  let offset = 0;
  for (const entry of entries) {
    entry.localOffset = offset;
    offset += LOCAL_HEADER_SIZE + entry.nameBytes.length + entry.size;
  }
  const centralDirectoryOffset = offset;

  async function* archiveChunks(): AsyncGenerator<Buffer> {
    yield localHeader(entries[0]);
    yield manifestData;
    for (const [index, file] of mediaFiles.entries()) {
      const entry = entries[index + 1];
      yield localHeader(entry);
      let crc = 0;
      let size = 0;
      for await (const chunk of createReadStream(file.path)) {
        const bytes = chunk as Buffer;
        crc = crc32(bytes, crc);
        size += bytes.length;
        yield bytes;
      }
      if (size !== entry.size || crc !== entry.crc) {
        throw new Error(`Media file changed during export: ${file.entry}`);
      }
    }
    const central = Buffer.concat(entries.map(centralHeader));
    yield central;
    const end = Buffer.alloc(END_RECORD_SIZE);
    end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(centralDirectoryOffset, 16);
    yield end;
  }

  const partialPath = `${filePath}.partial`;
  try {
    await pipeline(Readable.from(archiveChunks(), { objectMode: false }), createWriteStream(partialPath));
    await rename(partialPath, filePath);
  } catch (error) {
    await rm(partialPath, { force: true });
    throw error;
  }
}

async function readExactly(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) {
      throw invalidArchive();
    }
    filled += bytesRead;
  }
  return buffer;
}

interface ArchiveDirectory {
  entries: ZipEntry[];
  centralDirectoryOffset: number;
}

async function readDirectory(handle: FileHandle): Promise<ArchiveDirectory> {
  const fileSize = (await handle.stat()).size;
  const tailLength = Math.min(fileSize, END_RECORD_SIZE + MAX_COMMENT_BYTES);
  if (tailLength < END_RECORD_SIZE) {
    throw invalidArchive();
  }
  const tail = await readExactly(handle, fileSize - tailLength, tailLength);

  // The last signature whose comment length reaches exactly the end of the file; Cast writes no comment.
  const signature = Buffer.alloc(4);
  signature.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  let tailOffset = tail.lastIndexOf(signature);
  while (tailOffset >= 0 && !(tailOffset + END_RECORD_SIZE <= tail.length && tailOffset + END_RECORD_SIZE + tail.readUInt16LE(tailOffset + 20) === tail.length)) {
    tailOffset = tailOffset === 0 ? -1 : tail.lastIndexOf(signature, tailOffset - 1);
  }
  if (tailOffset < 0) {
    throw invalidArchive();
  }
  const endOffset = fileSize - tailLength + tailOffset;

  // Cast exports a self-contained archive, never a multi-volume ZIP.
  const diskNumber = tail.readUInt16LE(tailOffset + 4);
  const directoryDisk = tail.readUInt16LE(tailOffset + 6);
  const entryCountOnDisk = tail.readUInt16LE(tailOffset + 8);
  const totalEntryCount = tail.readUInt16LE(tailOffset + 10);
  if (diskNumber !== 0 || directoryDisk !== 0 || entryCountOnDisk !== totalEntryCount || totalEntryCount === 0) {
    throw invalidArchive();
  }

  const centralDirectorySize = tail.readUInt32LE(tailOffset + 12);
  const centralDirectoryOffset = tail.readUInt32LE(tailOffset + 16);
  if (
    centralDirectorySize < CENTRAL_HEADER_SIZE ||
    centralDirectorySize > MAX_DIRECTORY_BYTES ||
    centralDirectoryOffset > endOffset - CENTRAL_HEADER_SIZE ||
    centralDirectoryOffset + centralDirectorySize !== endOffset
  ) {
    throw invalidArchive();
  }

  const directory = await readExactly(handle, centralDirectoryOffset, centralDirectorySize);
  const entries: ZipEntry[] = [];
  let position = 0;
  for (let index = 0; index < totalEntryCount; index += 1) {
    if (position + CENTRAL_HEADER_SIZE > directory.length || directory.readUInt32LE(position) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw invalidArchive();
    }
    const nameLength = directory.readUInt16LE(position + 28);
    const extraLength = directory.readUInt16LE(position + 30);
    const commentLength = directory.readUInt16LE(position + 32);
    const recordLength = CENTRAL_HEADER_SIZE + nameLength + extraLength + commentLength;
    if (nameLength === 0 || position + recordLength > directory.length) {
      throw invalidArchive();
    }
    const localOffset = directory.readUInt32LE(position + 42);
    if (directory.readUInt16LE(position + 34) !== 0 || localOffset + LOCAL_HEADER_SIZE > centralDirectoryOffset) {
      throw invalidArchive();
    }
    const crc = directory.readUInt32LE(position + 16);
    const compressedSize = directory.readUInt32LE(position + 20);
    const uncompressedSize = directory.readUInt32LE(position + 24);
    if (compressedSize !== uncompressedSize) {
      throw invalidArchive();
    }
    if (directory.readUInt16LE(position + 10) !== 0) {
      throw new Error('Unsupported bundle compression.');
    }
    const nameBytes = Buffer.from(directory.subarray(position + CENTRAL_HEADER_SIZE, position + CENTRAL_HEADER_SIZE + nameLength));
    entries.push({ name: nameBytes.toString('utf8'), nameBytes, crc, size: compressedSize, localOffset });
    position += recordLength;
  }
  if (position !== directory.length) {
    throw invalidArchive();
  }

  return { entries, centralDirectoryOffset };
}

/** Checks the local header against the central record and returns where the entry's data starts. */
async function verifyLocalHeader(handle: FileHandle, entry: ZipEntry, centralDirectoryOffset: number): Promise<number> {
  const header = await readExactly(handle, entry.localOffset, LOCAL_HEADER_SIZE);
  if (header.readUInt32LE(0) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw invalidArchive();
  }
  const localCrc = header.readUInt32LE(14);
  const localCompressedSize = header.readUInt32LE(18);
  const localUncompressedSize = header.readUInt32LE(22);
  if (localCompressedSize !== localUncompressedSize || localCompressedSize !== entry.size) {
    throw invalidArchive();
  }
  if (header.readUInt16LE(8) !== 0) {
    throw new Error('Unsupported bundle compression.');
  }
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  const dataOffset = entry.localOffset + LOCAL_HEADER_SIZE + nameLength + extraLength;
  if (dataOffset > centralDirectoryOffset || dataOffset + entry.size > centralDirectoryOffset) {
    throw invalidArchive();
  }
  const localName = await readExactly(handle, entry.localOffset + LOCAL_HEADER_SIZE, nameLength);
  if (!localName.equals(entry.nameBytes) || localCrc !== entry.crc) {
    throw invalidArchive();
  }
  return dataOffset;
}

async function openDirectory<T>(filePath: string, use: (handle: FileHandle, directory: ArchiveDirectory) => Promise<T>): Promise<T> {
  const handle = await open(filePath, 'r');
  try {
    return await use(handle, await readDirectory(handle));
  } finally {
    await handle.close();
  }
}

export async function readDeckBundleArchive(filePath: string): Promise<BundleManifest> {
  const data = await openDirectory(filePath, async (handle, { entries, centralDirectoryOffset }) => {
    const dataOffsets: number[] = [];
    for (const entry of entries) {
      dataOffsets.push(await verifyLocalHeader(handle, entry, centralDirectoryOffset));
    }
    const names = new Set<string>();
    for (const entry of entries) {
      assertEntryName(entry.name);
      if (names.has(entry.name)) {
        throw new Error('Invalid bundle entry.');
      }
      names.add(entry.name);
    }
    if (entries[0].name !== MANIFEST_ENTRY_NAME) {
      throw new Error('Invalid bundle entry.');
    }
    if (entries[0].size > MAX_MANIFEST_BYTES) {
      throw invalidArchive();
    }
    const manifestBytes = await readExactly(handle, dataOffsets[0], entries[0].size);
    if (crc32(manifestBytes) !== entries[0].crc) {
      throw invalidArchive();
    }
    return manifestBytes;
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch (error) {
    throw new Error(`Invalid bundle manifest: ${(error as Error).message}`, { cause: error });
  }
  return validateBundleManifest(parsed, archiveContext('readDeckBundleArchive'));
}

export async function listDeckBundleMediaEntries(filePath: string): Promise<Array<{ entry: string; size: number }>> {
  return openDirectory(filePath, async (_handle, { entries }) => {
    const names = new Set<string>();
    for (const entry of entries) {
      assertEntryName(entry.name);
      if (names.has(entry.name)) {
        throw new Error('Invalid bundle entry.');
      }
      names.add(entry.name);
    }
    return entries
      .filter((entry) => entry.name.startsWith(MEDIA_ENTRY_PREFIX))
      .map((entry) => ({ entry: entry.name, size: entry.size }));
  });
}

export async function extractDeckBundleMediaEntry(filePath: string, entry: string, destinationPath: string): Promise<void> {
  const { zipEntry, dataOffset } = await openDirectory(filePath, async (handle, { entries, centralDirectoryOffset }) => {
    const match = entries.find((candidate) => candidate.name === entry);
    if (!match || !entry.startsWith(MEDIA_ENTRY_PREFIX)) {
      throw new Error('Invalid bundle entry.');
    }
    assertEntryName(entry);
    return { zipEntry: match, dataOffset: await verifyLocalHeader(handle, match, centralDirectoryOffset) };
  });

  await mkdir(path.dirname(destinationPath), { recursive: true });
  const partialPath = `${destinationPath}.partial`;
  try {
    let crc = 0;
    let size = 0;
    const source = zipEntry.size === 0
      ? Readable.from([], { objectMode: false })
      : createReadStream(filePath, { start: dataOffset, end: dataOffset + zipEntry.size - 1 });
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          yield chunk;
        }
      },
      createWriteStream(partialPath),
    );
    if (size !== zipEntry.size || crc !== zipEntry.crc) {
      throw invalidArchive();
    }
    await rename(partialPath, destinationPath);
  } catch (error) {
    await rm(partialPath, { force: true });
    throw error;
  }
}

function archiveContext(operation: string): CodecContext {
  return { boundary: 'bundle-archive', operation, path: 'manifest' };
}
