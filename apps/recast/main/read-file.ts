import { open } from 'node:fs/promises';

/** Reads a file of at most `limit` bytes. `undefined` when it is larger. */
export async function readBoundedFile(file: string, limit: number, signal?: AbortSignal): Promise<Buffer | undefined> {
  signal?.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size > limit) return undefined;
    // One byte more than expected shows a file that grew while it was read.
    const buffer = Buffer.allocUnsafe(size + 1);
    let filled = 0;
    while (filled < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > size) throw new Error('The file changed while it was being read.');
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}
