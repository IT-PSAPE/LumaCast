import { randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { ZipFile } from 'yazl';
import { type Crop, type ExportRequest, type Settings } from '../shared/api';
import { outputFormats, toolFor } from '../shared/formats';
import { convertData, readBoundedFile } from './data';
import { extractText, rasterPage, rewritePdf, withPdf } from './documents';
import { fileLimit, openImage, type Source } from './input';
import { availableTools, exportMedia, type Engines } from './media';

const copyFallback = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV']);

function integer(value: number, minimum: number, maximum: number): boolean {
  return Number.isInteger(value) && value >= minimum && value <= maximum;
}

function safeName(input: string): string {
  let name = input.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  return [...name].slice(0, 56).join('') || 'file';
}

function pagesFor(settings: Settings, pages: number) {
  const first = settings.firstPage ?? 1;
  const last = settings.lastPage ?? pages;
  if (!integer(first, 1, pages) || !integer(last, first, pages)) {
    throw new Error(`Enter a page range between 1 and ${pages}.`);
  }
  return { first, last };
}

export function validateRequest(value: unknown, registered: Map<string, Source>, engines: Engines) {
  const request = value as ExportRequest | undefined;
  if (!request || !['convert', 'compress', 'edit', 'archive'].includes(request.mode)
      || !Array.isArray(request.ids) || request.ids.length < 1 || request.ids.length > fileLimit
      || new Set(request.ids).size !== request.ids.length || !request.settings || typeof request.settings !== 'object') {
    throw new Error('Select files and output settings to continue.');
  }
  const { ids, mode, settings } = request;
  if (!integer(settings.quality, 1, 100)) throw new Error('Quality must be between 1 and 100.');
  if (mode !== 'archive' && ids.length > 1) throw new Error('Choose settings for one file at a time.');
  if (mode === 'archive' && settings.format === 'gz' && ids.length > 1) throw new Error('GZIP takes one file. Choose ZIP to combine files.');
  const sources = ids.map((id) => {
    const source = registered.get(id);
    if (!source) throw new Error('Add the source file to the queue again.');
    const { category, width, height, duration, pages, issue, hasAudio } = source.info;
    if (!outputFormats(category, mode).includes(settings.format)) throw new Error('Choose an output format supported by this file.');
    if (mode === 'archive') return source;
    if (issue) throw new Error(issue);
    const needed = toolFor(category, mode);
    if (needed && !availableTools(engines)[needed]) throw new Error(needed === 'media'
      ? 'Install FFmpeg and FFprobe, then restart Recast.' : 'Install Ghostscript, then restart Recast.');
    if (category === 'video' && hasAudio === false && outputFormats('audio', 'convert').includes(settings.format)) {
      throw new Error('This video has no audio track.');
    }
    if (category === 'pdf' && (mode === 'edit' || settings.format === 'png')) pagesFor(settings, pages ?? 0);
    if (mode !== 'edit') return source;
    if (category === 'image') {
      const crop = settings.crop;
      if (crop !== undefined && (!crop || !width || !height ||
        !integer(crop.x, 0, width - 1) || !integer(crop.y, 0, height - 1) ||
        !integer(crop.width, 1, width - crop.x) || !integer(crop.height, 1, height - crop.y))) {
        throw new Error('The crop must fit inside the original image.');
      }
      if (settings.resizeWidth !== undefined && !integer(settings.resizeWidth, 1, 16_384)) {
        throw new Error('Enter an output width between 1 and 16,384 pixels.');
      }
      if (settings.rotation !== undefined && ![90, 180, 270].includes(settings.rotation)) {
        throw new Error('Choose a rotation of 90, 180, or 270 degrees.');
      }
    } else if (category === 'audio' || category === 'video') {
      if ((settings.start !== undefined && !Number.isFinite(settings.start)) ||
        (settings.end !== undefined && !Number.isFinite(settings.end))) throw new Error('Enter valid trim times.');
      const start = settings.start ?? 0;
      const end = settings.end ?? duration;
      if (!Number.isFinite(start) || start < 0 || (duration !== undefined && start >= duration)
        || (end !== undefined && (!Number.isFinite(end) || end <= start || (duration !== undefined && end > duration + 0.01)))) {
        throw new Error('Set an end time after the start and within the source duration.');
      }
    }
    return source;
  });
  return { sources, mode, settings };
}

async function makeZip(sources: Source[], destination: string, signal?: AbortSignal) {
  const metadata = await Promise.all(sources.map((source) => stat(source.path)));
  signal?.throwIfAborted();
  if (metadata.some((entry) => !entry.isFile())) throw new Error('A source is no longer a file. Add it again and retry.');
  const zip = new ZipFile();
  const names = new Set<string>();
  const output = zip.outputStream as Readable;
  let activeInput: ReturnType<typeof createReadStream> | undefined;
  zip.on('error', (error: Error) => output.destroy(error));
  const writing = pipeline(output, createWriteStream(destination, { flags: 'wx' }), { signal });
  try {
    for (const [index, source] of sources.entries()) {
      const parsed = path.parse(source.info.name);
      const stem = safeName(parsed.name);
      const extension = parsed.ext ? `.${safeName(parsed.ext.slice(1))}` : '';
      let name = stem + extension;
      for (let suffix = 2; names.has(name.toLowerCase()); suffix++) name = `${stem} (${suffix})${extension}`;
      names.add(name.toLowerCase());
      const { size, mode, mtime } = metadata[index];
      zip.addReadStreamLazy(name, { size, mode, mtime }, (open) => {
        if (output.destroyed) return;
        activeInput = createReadStream(source.path, { signal });
        activeInput.on('error', (error) => zip.emit('error', error));
        open(null, activeInput);
      });
    }
    zip.end();
    await writing;
  } catch (error) {
    output.destroy();
    await writing.catch(() => undefined);
    throw error;
  } finally {
    if (activeInput) {
      activeInput.destroy();
      await finished(activeInput, { cleanup: true }).catch(() => undefined);
    }
  }
}

// Sharp applies an explicit rotation before resize and extraction when it is
// set first. Translate the upright source selection into that rotated space.
function rotateCrop(crop: Crop, width: number, height: number, rotation?: Settings['rotation']): Crop {
  const { x, y, width: cropWidth, height: cropHeight } = crop;
  if (rotation === 90) return { x: height - y - cropHeight, y: x, width: cropHeight, height: cropWidth };
  if (rotation === 180) return { ...crop, x: width - x - cropWidth, y: height - y - cropHeight };
  if (rotation === 270) return { x: y, y: width - x - cropWidth, width: cropHeight, height: cropWidth };
  return crop;
}

async function writeImage(source: Source, destination: string, settings: Settings) {
  const { format, quality, crop, resizeWidth, rotation } = settings;
  let output = openImage(source.path).autoOrient();
  if (rotation) output = output.rotate(rotation);
  if (crop && source.info.width && source.info.height) {
    const region = rotateCrop(crop, source.info.width, source.info.height, rotation);
    output = output.extract({ left: region.x, top: region.y, width: region.width, height: region.height });
  }
  if (resizeWidth) {
    const width = crop?.width ?? source.info.width ?? resizeWidth;
    const height = crop?.height ?? source.info.height ?? resizeWidth;
    const aspect = rotation === 90 || rotation === 270 ? width / height : height / width;
    if (resizeWidth * aspect > 16_384 || resizeWidth ** 2 * aspect > 100_000_000) {
      throw new Error('Choose a smaller output width for this image.');
    }
    output = output.resize({ width: resizeWidth });
  }
  if (format === 'jpg') output = output.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
  if (format === 'webp') output = output.webp({ quality });
  if (format === 'avif') output = output.avif({ quality, effort: 4 });
  if (format === 'png') output = output.png({ compressionLevel: 9, palette: quality < 100, quality });
  if (format === 'tiff') output = output.tiff({ compression: 'lzw' });
  await output.toFile(destination);
}

async function publishFile(temporary: string, directory: string, stem: string, extension: string, signal?: AbortSignal) {
  for (let suffix = 1; suffix <= 1000; suffix++) {
    signal?.throwIfAborted();
    const name = `${stem}${suffix === 1 ? '' : ` (${suffix})`}.${extension}`;
    const destination = path.join(directory, name);
    try {
      try {
        await link(temporary, destination);
      } catch (error) {
        if (!copyFallback.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
        signal?.throwIfAborted();
        await copyFile(temporary, destination, constants.COPYFILE_EXCL);
      }
      return { name, path: destination };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Too many exports have the same name. Choose another output folder.');
}

export async function exportJob(request: unknown, registered: Map<string, Source>, directory: string, engines: Engines, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { mode, settings, sources } = validateRequest(request, registered, engines);
  const [source] = sources;
  const { format, quality } = settings;
  const { category, extension, name } = source.info;
  const stem = safeName(path.parse(name).name);
  const ext = format;
  const tag = mode === 'compress' ? '-compressed' : mode === 'edit' ? '-edited' : '';
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, '.recast-'));
  const destination = path.join(staging, `output.${ext}`);
  const prepared = [{ file: destination, stem: stem + tag }];
  const published: { id: string; name: string; path: string; bytes: number }[] = [];
  try {
    signal?.throwIfAborted();
    if (mode === 'archive') {
      if (format === 'zip') {
        if (sources.length > 1) prepared[0].stem = 'Recast archive';
        await makeZip(sources, destination, signal);
      } else {
        prepared[0].stem = safeName(name);
        await pipeline(createReadStream(source.path), createGzip({ level: 9 }), createWriteStream(destination, { flags: 'wx' }), { signal });
      }
    } else if (category === 'image') {
      const imageSettings = mode === 'edit' ? settings : { format, quality };
      await writeImage(source, destination, imageSettings);
    } else if ((category === 'video' || category === 'audio') && engines.ffmpeg) {
      const mediaSettings = mode === 'edit' ? settings : { format, quality };
      await exportMedia(engines.ffmpeg, source.path, destination, mediaSettings, signal);
    } else if (category === 'data') {
      const bytes = await readBoundedFile(source.path, 16 * 1024 * 1024, 'Data conversion supports files up to 16 MB.', signal);
      signal?.throwIfAborted();
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('Save the data file with UTF-8 encoding and try again.'); }
      await writeFile(destination, convertData(text, extension, format), { signal });
    } else if (category === 'pdf' && format === 'pdf' && engines.ghostscript) {
      const options = mode === 'edit' ? pagesFor(settings, source.info.pages ?? 0) : { quality };
      await rewritePdf(engines.ghostscript, source.path, staging, options, signal);
    } else if (category === 'pdf') {
      await withPdf(source.path, async (document) => {
        signal?.throwIfAborted();
        if (format === 'txt') return extractText(document, destination, signal);
        const { first, last } = pagesFor(settings, document.getPageCount());
        if (last - first >= 100) throw new Error('Choose a range of up to 100 pages.');
        prepared.length = 0;
        for (let number = first; number <= last; number++) {
          signal?.throwIfAborted();
          const page = document.getPage(number - 1);
          const file = path.join(staging, `page-${number}.png`);
          try { await writeFile(file, await rasterPage(page, 1800, 'png'), { signal }); } finally { page.close(); }
          prepared.push({ file, stem: `${stem}-page-${number}` });
        }
      }, signal);
    } else {
      throw new Error('This operation is unavailable for the selected file.');
    }
    for (const entry of prepared) {
      signal?.throwIfAborted();
      const { size } = await stat(entry.file);
      if (size === 0) throw new Error('The operation produced an empty file.');
      const output = await publishFile(entry.file, directory, entry.stem, ext, signal);
      published.push({ ...output, bytes: size, id: randomUUID() });
      signal?.throwIfAborted();
    }
    return published;
  } catch (error) {
    await Promise.all(published.map((file) => rm(file.path, { force: true })));
    signal?.throwIfAborted();
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
