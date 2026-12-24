import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { OpenFiles } from './open-files';
import { playerTypes } from './playable';

/**
 * Serves an open file to the player in the window, whole or in parts. `origin` is the window's own: the
 * player may only change the volume of sound it is allowed to read, so every answer has to name it.
 */
export async function mediaResponse(request: Request, files: Pick<OpenFiles, 'get'>, origin: string): Promise<Response> {
  const response = await answer(request, files);
  response.headers.set('Access-Control-Allow-Origin', origin);
  return response;
}

async function answer(request: Request, files: Pick<OpenFiles, 'get'>): Promise<Response> {
  const url = new URL(request.url);
  const file = url.hostname === 'preview' ? files.get(url.pathname.slice(1)) : undefined;
  if (!file || (file.info.kind !== 'sound' && file.info.kind !== 'video') || !Object.hasOwn(playerTypes, file.info.extension)) {
    return new Response(null, { status: 404 });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
  try {
    const { size } = await stat(file.path);
    const headers = new Headers({ 'Content-Type': playerTypes[file.info.extension]!, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' });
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
    const stream = request.method === 'HEAD' || size === 0 ? null : Readable.toWeb(createReadStream(file.path, { start, end }));
    return new Response(stream as BodyInit | null, { status: range ? 206 : 200, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}
