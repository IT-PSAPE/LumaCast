import { createReadStream } from 'node:fs';
import { link, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

/** Drives without hard links, or a temporary file on another drive. */
const copyInstead = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK']);
const longestName = 200;

/** A file name without its extension that every system accepts. Names stay within 200 bytes, room for " (2)" and an extension. */
export function safeName(input: string): string {
  let name = input.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+/, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  let bytes = 0;
  let kept = '';
  for (const character of name) {
    bytes += Buffer.byteLength(character);
    if (bytes > longestName) break;
    kept += character;
  }
  return kept.replace(/[ .]+$/, '') || 'file';
}

async function copyWithoutReplacing(source: string, destination: string, signal?: AbortSignal): Promise<void> {
  // Opening comes first and alone: only a file made here may be removed when the copy fails.
  const output = await open(destination, 'wx');
  try {
    await pipeline(createReadStream(source), output.createWriteStream(), { signal });
  } catch (error) {
    await output.close().catch(() => undefined);
    await rm(destination, { force: true });
    throw error;
  }
}

/**
 * Gives a finished temporary file its name in the chosen folder. An existing file is never replaced:
 * the name gets " (2)" and so on. The temporary file is left for the caller to remove.
 */
export async function publishWithoutReplacing(
  temporary: string, folder: string, stem: string, extension: string, signal?: AbortSignal,
): Promise<{ name: string; path: string }> {
  for (let copy = 1; copy <= 1000; copy++) {
    signal?.throwIfAborted();
    const name = `${stem}${copy === 1 ? '' : ` (${copy})`}.${extension}`;
    const destination = path.join(folder, name);
    try {
      await link(temporary, destination).catch((error: NodeJS.ErrnoException) => {
        if (!copyInstead.has(error.code ?? '')) throw error;
        return copyWithoutReplacing(temporary, destination, signal);
      });
      return { name, path: destination };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Too many files in this folder have the same name.');
}
