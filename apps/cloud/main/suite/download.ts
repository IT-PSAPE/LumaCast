// Streams one installer artifact to disk, hashing as it goes so the whole file
// is never buffered in memory. Bytes go to a sibling `.part` file, and only a
// size- and checksum-verified download is renamed into place, so a half-written
// or corrupted download can never masquerade as a real install artifact.
//
// The installers are up to 1 GB, so what has arrived is not thrown away: a lost
// connection is picked up where it stopped, and the `.part` file outlives a
// failure or a restart of LumaCloud. It is only ever a head start. The checksum
// covers every byte, including those already on disk.
import { createHash, type Hash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, stat, statfs, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { OperationProgress } from '../../shared/desktop-api';
import { assertSuiteRepositoryUrl, fetchAllowlisted } from './github-allowlist';
import { DiskFullError, NetworkError, asNetworkError, createWatchdog, httpFailure, isTransient, wait } from './network';

export class ChecksumMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super('The download does not match its published checksum, so it was deleted.', {
      cause: new Error(`expected ${expected}, got ${actual}`),
    });
    this.name = 'ChecksumMismatchError';
  }
}

export interface DownloadArtifactOptions {
  url: string;
  destination: string;
  /** base64-encoded SHA-512, as electron-builder's `latest*.yml` records it. */
  expectedSha512: string;
  expectedSize: number;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  onProgress?: (progress: OperationProgress) => void;
  /** The waits between tries that get nowhere; injectable for tests. */
  retryDelaysMs?: readonly number[];
  /** How long a connection may stand still. */
  idleMs?: number;
  /** Free bytes on the volume of a directory, or null when unknown. */
  freeBytes?: (directory: string) => Promise<number | null>;
}

// ~10 callbacks/second: frequent enough for a smooth progress bar, rare
// enough that a fast local fetch (as in tests) doesn't flood the caller.
const PROGRESS_INTERVAL_MS = 100;
// bytesPerSecond is the sum of bytes transferred in the trailing window,
// divided by the window's actual elapsed time — a true sliding window rather
// than a reset-every-tick average, so a burst followed by a lull still
// reports a sane rate.
const SPEED_WINDOW_MS = 1000;

const RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 20_000];
const IDLE_MS = 30_000;
/**
 * Getting this much further than ever before starts the count of tries again,
 * so they stay bounded by the file's size even when a server makes it start over.
 */
const REAL_PROGRESS_BYTES = 4 * 1024 * 1024;

const PART_NAME = /^\.lumacloud-[0-9a-f]{32}\.part$/;

/** Whether `name` is a partial download a later run can continue. */
export function isResumablePart(name: string): boolean {
  return PART_NAME.test(name);
}

/** Named after the content, so a head start is only ever used for the same bytes. */
function partPathFor(destination: string, expectedSha512: string): string {
  const id = Buffer.from(expectedSha512, 'base64').toString('hex').slice(0, 32).padEnd(32, '0');
  return path.join(path.dirname(destination), `.lumacloud-${id}.part`);
}

/** Deletes what unfinished downloads left in `directory`, except the file named `keep`. */
export async function discardPartialDownloads(directory: string, keep?: string): Promise<void> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    if (name.endsWith('.part') && name !== keep) await rm(path.join(directory, name), { recursive: true, force: true });
  }
}

/**
 * macOS counts space it would free on demand as taken, and some network volumes
 * report none at all. Unknown is better than refusing a download that fits.
 */
async function freeBytesOf(directory: string): Promise<number | null> {
  if (process.platform === 'darwin') return null;
  try {
    const stats = await statfs(directory);
    return stats.bavail * stats.bsize || null;
  } catch {
    return null;
  }
}

async function isVerified(filePath: string, size: number, sha512: string): Promise<boolean> {
  try {
    if ((await stat(filePath)).size !== size) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('base64') === sha512;
}

/**
 * Opens the partial download for reading and writing. Its name is predictable,
 * so a link another program put there is replaced, never followed.
 */
async function openPart(partPath: string): Promise<FileHandle> {
  const existing = await lstat(partPath).catch(() => null);
  if (existing && (!existing.isFile() || existing.nlink > 1)) await rm(partPath, { recursive: true, force: true });
  // Windows has no O_NOFOLLOW; there the check above has to do.
  return open(partPath, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
}

/** The verified prefix of a download: the open file, how much of it counts, and the hash so far. */
class Part {
  private hash: Hash = createHash('sha512');
  length = 0;

  constructor(private readonly file: FileHandle) {}

  /** Takes over the bytes an earlier run left, unless there are too many to be a prefix. */
  async adopt(maxBytes: number, signal?: AbortSignal): Promise<void> {
    const { size } = await this.file.stat();
    if (size > maxBytes) return this.reset();
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (this.length < size) {
      signal?.throwIfAborted();
      const { bytesRead } = await this.file.read(buffer, 0, buffer.length, this.length);
      if (bytesRead === 0) break;
      this.hash.update(buffer.subarray(0, bytesRead));
      this.length += bytesRead;
    }
  }

  async append(chunk: Uint8Array): Promise<void> {
    let written = 0;
    while (written < chunk.byteLength) {
      const { bytesWritten } = await this.file.write(chunk, written, chunk.byteLength - written, this.length + written);
      written += bytesWritten;
    }
    // Counted only once all of it is on disk: a failed write is overwritten by the next try.
    this.hash.update(chunk);
    this.length += chunk.byteLength;
  }

  async reset(): Promise<void> {
    await this.file.truncate(0);
    this.hash = createHash('sha512');
    this.length = 0;
  }

  digest(): string {
    return this.hash.copy().digest('base64');
  }
}

/** Whether `response` continues at byte `offset` of a file of `size` bytes. */
function continuesAt(response: Response, offset: number, size: number): boolean {
  if (response.status !== 206) return false;
  const range = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(response.headers.get('content-range') ?? '');
  return range !== null && Number(range[1]) === offset && (range[2] === '*' || Number(range[2]) === size);
}

function createProgress(total: number, onProgress: DownloadArtifactOptions['onProgress']) {
  let samples: Array<{ time: number; bytes: number }> = [];
  let lastEmit = 0;
  const emit = (transferred: number, extra: Partial<OperationProgress> = {}): void => {
    onProgress?.({
      transferred,
      total: total || null,
      percent: total ? Math.min(100, (transferred / total) * 100) : null,
      bytesPerSecond: null,
      ...extra,
    });
  };
  return {
    emit,
    received(bytes: number, transferred: number): void {
      const now = Date.now();
      samples.push({ time: now, bytes });
      if (now - lastEmit < PROGRESS_INTERVAL_MS) return;
      lastEmit = now;
      samples = samples.filter((sample) => now - sample.time <= SPEED_WINDOW_MS);
      const elapsed = now - samples[0]!.time;
      const windowBytes = samples.reduce((sum, sample) => sum + sample.bytes, 0);
      emit(transferred, { bytesPerSecond: elapsed > 0 ? (windowBytes / elapsed) * 1000 : null });
    },
    paused(transferred: number): void {
      samples = [];
      lastEmit = 0;
      emit(transferred, { reconnecting: true });
    },
  };
}

export async function downloadArtifact(options: DownloadArtifactOptions): Promise<void> {
  const { url, destination, expectedSha512, expectedSize, signal } = options;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const freeBytes = options.freeBytes ?? freeBytesOf;
  assertSuiteRepositoryUrl(url);
  signal?.throwIfAborted();

  const progress = createProgress(expectedSize, options.onProgress);
  // Reuse a prior, verified download outright — no request, no .part file.
  const reusable = await isVerified(destination, expectedSize, expectedSha512);
  signal?.throwIfAborted();
  if (reusable) {
    progress.emit(expectedSize);
    return;
  }

  const directory = path.dirname(destination);
  const partPath = partPathFor(destination, expectedSha512);
  await mkdir(directory, { recursive: true });
  // One download runs at a time, so any other partial one is of a version nobody is waiting for.
  await discardPartialDownloads(directory, path.basename(partPath));

  const file = await openPart(partPath);
  const part = new Part(file);
  let keep = true;

  const receive = async (): Promise<void> => {
    const watchdog = createWatchdog(options.idleMs ?? IDLE_MS, signal);
    try {
      const response = await fetchAllowlisted(fetchFn, url, {
        signal: watchdog.signal,
        headers: part.length > 0 ? { Range: `bytes=${part.length}-` } : {},
      });
      watchdog.beat();
      try {
        if (part.length > 0 && !continuesAt(response, part.length, expectedSize)) {
          // The server cannot continue there. It may have sent the whole file instead.
          if (response.status === 206 || response.status === 416) {
            await part.reset();
            throw new NetworkError('GitHub could not continue the download.');
          }
          if (response.ok) await part.reset();
        }
        const failure = httpFailure(response, 'The download');
        if (failure) throw failure;
        if (!response.body) throw new NetworkError('GitHub sent an empty download.');

        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          watchdog.beat();
          if (part.length + chunk.byteLength > expectedSize) {
            keep = false;
            throw new Error('The download is larger than its release says, so it was deleted.');
          }
          await part.append(chunk);
          progress.received(chunk.byteLength, part.length);
        }
      } finally {
        // Already closed after a complete read; frees the connection after any other.
        await response.body?.cancel().catch(() => {});
      }
      if (part.length < expectedSize) throw new NetworkError('The connection closed before the download was complete.');
    } catch (error) {
      signal?.throwIfAborted();
      throw watchdog.signal.aborted ? watchdog.signal.reason : asNetworkError(error);
    } finally {
      watchdog.stop();
    }
  };

  const receiveAll = async (): Promise<void> => {
    let failures = 0;
    let furthest = part.length;
    while (part.length < expectedSize) {
      try {
        await receive();
      } catch (error) {
        if (!isTransient(error)) throw error;
        if (part.length === expectedSize) return;
        if (part.length - furthest >= REAL_PROGRESS_BYTES) {
          furthest = part.length;
          failures = 0;
        }
        if (failures >= delays.length) throw error;
        progress.paused(part.length);
        await wait(delays[failures]!, signal);
        failures += 1;
      }
    }
  };

  try {
    await part.adopt(expectedSize, signal);
    const headStart = part.length;
    const needed = expectedSize - part.length;
    const free = await freeBytes(directory);
    if (free !== null && free < needed) throw new DiskFullError(needed, free);

    await receiveAll();
    if (part.digest() !== expectedSha512 && headStart > 0) {
      // The earlier bytes may have been damaged since; they are not worth a failure.
      await part.reset();
      await receiveAll();
    }
    const digest = part.digest();
    if (digest !== expectedSha512) {
      keep = false;
      throw new ChecksumMismatchError(expectedSha512, digest);
    }
    signal?.throwIfAborted();
    await file.close();
    await rename(partPath, destination);
    progress.emit(expectedSize);
  } catch (error) {
    await file.close().catch(() => {});
    const full = (error as NodeJS.ErrnoException).code === 'ENOSPC';
    if (!keep || full || part.length === 0) await unlink(partPath).catch(() => {});
    if (full) throw new DiskFullError(expectedSize, await freeBytes(directory));
    throw error;
  }
}
