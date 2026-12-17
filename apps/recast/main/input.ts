import type { OpenDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import type { FileInfo, Intake, Preview } from '../shared/api';
import { categories, categoryFor, type Category } from '../shared/formats';
import { rasterPage, withPdf } from './documents';
import { availableTools, inspectMedia, mediaThumbnail, type Engines } from './media';

export const mediaScheme = 'recast-media';
export const fileLimit = 200;
export interface Source { path: string; info: FileInfo }

export function sourcePickerOptions(category?: unknown): OpenDialogOptions {
  if (category !== undefined && (typeof category !== 'string' || !Object.hasOwn(categories, category))) {
    throw new Error('Choose a valid file type.');
  }
  const type = categories[(category ?? 'archive') as Category];
  const allFiles = { name: 'All files', extensions: ['*'] };
  return {
    title: type.inputs.length ? `Add ${category === 'pdf' ? type.label : type.label.toLowerCase()}` : 'Add files',
    properties: ['openFile', 'multiSelections'],
    filters: type.inputs.length ? [{ name: type.label, extensions: [...type.inputs] }, allFiles] : [allFiles],
  };
}

const previewTypes: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
};
const imageOptions = { limitInputPixels: 100_000_000, failOn: 'error' } as const;

export function openImage(source: string) {
  return sharp(source, imageOptions);
}

export async function inspectSource(source: Source, engines: Engines): Promise<FileInfo> {
  const { info } = source;
  if (info.category === 'image') {
    const metadata = await openImage(source.path).metadata();
    const { width, height } = metadata.autoOrient;
    const note = (metadata.pages ?? 1) > 1 ? 'Exports use the first frame or page.'
      : info.extension === 'svg' ? 'SVG exports are raster images.' : undefined;
    return { ...info, width, height, previewable: true, note };
  }
  if (info.category === 'pdf') {
    const pages = await withPdf(source.path, (document) => document.getPageCount());
    return { ...info, pages, previewable: pages > 0 };
  }
  if ((info.category === 'audio' || info.category === 'video') && availableTools(engines).media && engines.ffprobe) {
    const { width, height, duration, hasAudio, hasVideo } = await inspectMedia(engines.ffprobe, source.path);
    if (!hasAudio && !hasVideo) throw new Error('No audio or video stream was found.');
    if (info.category === 'audio' && !hasAudio) throw new Error('No audio stream was found.');
    return {
      ...info, width, height, duration, hasAudio, category: hasVideo && info.category === 'video' ? 'video' : 'audio',
      previewable: hasVideo || Object.hasOwn(previewTypes, info.extension),
    };
  }
  return info;
}

export async function addSources(existing: Map<string, Source>, candidates: string[], engines: Engines): Promise<Intake> {
  const files: FileInfo[] = [];
  const errors: string[] = [];
  const allPaths = new Set([...existing.values()].map((source) => source.path));
  const admitted: Source[] = [];
  for (const candidate of candidates) {
    if (existing.size >= fileLimit) {
      errors.push(`The queue can hold up to ${fileLimit} files.`);
      break;
    }
    try {
      const canonical = await realpath(candidate);
      if (allPaths.has(canonical)) continue;
      const metadata = await stat(canonical);
      if (!metadata.isFile()) throw new Error('Choose individual files to add to the queue.');
      const name = path.basename(candidate);
      const extension = path.extname(name).slice(1).toLowerCase();
      const info = {
        id: randomUUID(), name, bytes: metadata.size, extension, category: categoryFor(extension), previewable: false,
      };
      const source = { path: canonical, info };
      allPaths.add(canonical);
      admitted.push(source);
      existing.set(info.id, source);
    } catch (error) {
      errors.push(`${path.basename(candidate)}: ${error instanceof Error ? error.message : 'Could not open the file.'}`);
    }
  }
  // Bound native decoding work without delaying all metadata on one slow file.
  const remaining = admitted.values();
  await Promise.all(Array.from({ length: Math.min(4, admitted.length) }, async () => {
    for (;;) {
      const entry = remaining.next();
      if (entry.done) return;
      const source = entry.value;
      try {
        source.info = await inspectSource(source, engines);
      } catch (error) {
        source.info = { ...source.info, issue: error instanceof Error ? error.message : 'Could not read the file.' };
      }
    }
  }));
  files.push(...admitted.map((source) => source.info));
  return { files, errors };
}

export async function getPreview(source: Source, engines: Engines, pageNumber = 1): Promise<Preview> {
  const { info } = source;
  if (!info.previewable) return {};
  const result: Preview = {};
  if ((info.category === 'video' || info.category === 'audio') && Object.hasOwn(previewTypes, info.extension)) {
    result.mediaUrl = `${mediaScheme}://preview/${info.id}`;
  }
  let image: Buffer | undefined;
  if (info.category === 'image') {
    image = await openImage(source.path).autoOrient().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } else if (info.category === 'pdf') {
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > (info.pages ?? 0)) return {};
    image = await withPdf(source.path, async (document) => {
      if (pageNumber > document.getPageCount()) return undefined;
      const page = document.getPage(pageNumber - 1);
      try { return await rasterPage(page, 520, 'jpeg'); } finally { page.close(); }
    });
  } else if (info.category === 'video' && engines.ffmpeg) {
    image = await mediaThumbnail(engines.ffmpeg, source.path).catch(() => undefined);
  }
  if (image) result.thumbnail = `data:image/${info.category === 'image' ? 'png' : 'jpeg'};base64,${image.toString('base64')}`;
  return result;
}

export async function mediaResponse(request: Request, sources: Map<string, Source>): Promise<Response> {
  const url = new URL(request.url);
  const source = url.hostname === 'preview' ? sources.get(url.pathname.slice(1)) : undefined;
  if (!source || !['audio', 'video'].includes(source.info.category) || !Object.hasOwn(previewTypes, source.info.extension)) {
    return new Response(null, { status: 404 });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
  try {
    const { size } = await stat(source.path);
    const headers = new Headers({ 'Content-Type': previewTypes[source.info.extension], 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' });
    const range = request.headers.get('range');
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match && (match[1] || match[2])) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        if (match[1] && match[2]) end = Math.min(size - 1, Number(match[2]));
      }
      if (!match || !(match[1] || match[2]) || !Number.isSafeInteger(start) || start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('Content-Length', String(end - start + 1));
    const stream = request.method === 'HEAD' || size === 0 ? null : Readable.toWeb(createReadStream(source.path, { start, end }));
    return new Response(stream as BodyInit | null, { status: range ? 206 : 200, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}
