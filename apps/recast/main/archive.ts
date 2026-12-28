import { createReadStream, createWriteStream } from 'node:fs';
import { open as openFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGzip, deflateRaw } from 'node:zlib';
import { safeName } from '@lumacast/media-tools';
import { ZipFile } from 'yazl';
import type { Produced, WorkContext } from './export-queue';
import type { OpenFile } from './open-files';
import { Lane } from './work';

function count(onBytes: (bytes: number) => void): Transform {
  return new Transform({ transform(chunk: Buffer, _encoding, done) { onBytes(chunk.length); done(null, chunk); } });
}

function totalOf(files: readonly OpenFile[]): number {
  return files.reduce((sum, file) => sum + file.info.bytes, 0) || 1;
}

const sample = { size: 64 * 1024, count: 8 };
/** Smaller files are packed in no time, whatever is in them. */
const worthAsking = 1024 * 1024;
/** Part of its size that a sample has to lose for packing it to be worth the time. */
const worthwhile = 0.02;
const deflate = promisify(deflateRaw);

/** Whether a file is packed already, as most video, pictures and sound are. Going by a few places in it, whatever its name says. */
export async function isPacked(file: string, bytes: number, signal?: AbortSignal): Promise<boolean> {
  if (bytes < worthAsking) return false;
  const handle = await openFile(file, 'r');
  try {
    let loose = 0;
    for (let index = 0; index < sample.count; index++) {
      signal?.throwIfAborted();
      const at = Math.floor((bytes - sample.size) * index / (sample.count - 1));
      const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(sample.size), 0, sample.size, at);
      if ((await deflate(buffer.subarray(0, bytesRead))).length < bytesRead * (1 - worthwhile)) loose += 1;
      // One such place is the index a video keeps at one end.
      if (loose > 1) return false;
    }
    return true;
  } finally { await handle.close(); }
}

export async function writeGzip({ files, folder, signal, onProgress }: WorkContext): Promise<Produced[]> {
  const file = files[0]!;
  const destination = path.join(folder, 'output.gz');
  let read = 0;
  await pipeline(
    createReadStream(file.path), count((bytes) => onProgress((read += bytes) / totalOf(files))),
    createGzip({ level: 9 }), createWriteStream(destination, { flags: 'wx' }), { signal },
  );
  return [{ file: destination, stem: safeName(file.info.name), extension: 'gz' }];
}

export async function writeZip({ files, folder, signal, onProgress }: WorkContext): Promise<Produced[]> {
  const destination = path.join(folder, 'output.zip');
  const lane = new Lane(3);
  const details = await Promise.all(files.map((file) => lane.run(async () => {
    const { size, mode, mtime } = await stat(file.path);
    return { size, mode, mtime, compress: !await isPacked(file.path, size, signal) };
  })));
  const total = totalOf(files);
  const zip = new ZipFile();
  const names = new Set<string>();
  const output = zip.outputStream as Readable;
  let input: ReturnType<typeof createReadStream> | undefined;
  let read = 0;
  zip.on('error', (error: Error) => output.destroy(error));
  const writing = pipeline(output, createWriteStream(destination, { flags: 'wx' }), { signal });
  try {
    for (const [index, file] of files.entries()) {
      const { name: rawStem, ext } = path.parse(file.info.name);
      const stem = safeName(rawStem);
      const extension = ext.length > 1 ? `.${safeName(ext.slice(1))}` : '';
      let name = stem + extension;
      for (let suffix = 2; names.has(name.toLowerCase()); suffix++) name = `${stem} (${suffix})${extension}`;
      names.add(name.toLowerCase());
      const { size, mode, mtime, compress } = details[index]!;
      zip.addReadStreamLazy(name, { size, mode, mtime, compress }, (open) => {
        if (output.destroyed) return;
        input = createReadStream(file.path, { signal });
        const counted = count((bytes) => onProgress((read += bytes) / total));
        input.on('error', (error) => zip.emit('error', error));
        open(null, input.pipe(counted));
      });
    }
    zip.end();
    await writing;
  } catch (error) {
    output.destroy();
    await writing.catch(() => undefined);
    throw error;
  } finally {
    // The source must be let go of before its place is checked or the drive ejected.
    if (input) {
      input.destroy();
      await finished(input, { cleanup: true }).catch(() => undefined);
    }
  }
  const only = files.length === 1 ? path.parse(files[0]!.info.name).name : undefined;
  return [{ file: destination, stem: only === undefined ? 'Recast archive' : safeName(only), extension: 'zip' }];
}
