import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { safeName } from '@lumacast/media-tools';
import { ZipFile } from 'yazl';
import type { Produced, WorkContext } from './export-queue';
import type { OpenFile } from './open-files';

function count(onBytes: (bytes: number) => void): Transform {
  return new Transform({ transform(chunk: Buffer, _encoding, done) { onBytes(chunk.length); done(null, chunk); } });
}

function totalOf(files: readonly OpenFile[]): number {
  return files.reduce((sum, file) => sum + file.info.bytes, 0) || 1;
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
  const details = await Promise.all(files.map((file) => stat(file.path)));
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
      const { size, mode, mtime } = details[index]!;
      zip.addReadStreamLazy(name, { size, mode, mtime }, (open) => {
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
