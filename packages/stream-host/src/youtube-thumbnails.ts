import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { YOUTUBE_THUMBNAIL_BYTES, type YouTubeThumbnail, type YouTubeThumbnailResult } from '@lumacast/stream-model';

const DOWNLOAD_TIMEOUT_MS = 20_000;
/** The picked thumbnail, plus earlier ones a failed upload may still ask for. */
const MAX_HELD = 3;
/** The last stream's thumbnail, under one name so saved settings can point at it. */
const LAST_ID = 'last';

export interface HeldThumbnail { name: string; bytes: Buffer; mimeType: 'image/png' | 'image/jpeg' }

function imageType(bytes: Buffer): HeldThumbnail['mimeType'] | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  return null;
}

function nameFromUrl(url: URL): string {
  let name = url.pathname.split('/').at(-1) ?? '';
  try { name = decodeURIComponent(name); } catch { /* Keep the escaped name. */ }
  return name.slice(0, 200) || url.hostname;
}

/**
 * Holds the thumbnails picked for YouTube streams. The renderer only sees an id, a name and a small preview;
 * the file or download stays here until it is uploaded.
 */
export class YouTubeThumbnailStore {
  private readonly held = new Map<string, HeldThumbnail>();
  private readonly file: string;

  constructor(
    dataDirectory: string,
    /** A small data URL to draw, or '' when the bytes are not a readable image. */
    private readonly createPreview: (bytes: Buffer) => string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.file = path.join(dataDirectory, 'youtube-thumbnail');
  }

  async openFile(filePath: string): Promise<YouTubeThumbnailResult> {
    const name = path.basename(filePath);
    const handle = await open(filePath, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile()) return { problem: 'not-an-image', name };
      if (info.size > YOUTUBE_THUMBNAIL_BYTES) return { problem: 'too-large', name, bytes: info.size };
      return this.hold(name, await handle.readFile());
    } finally { await handle.close(); }
  }

  /** YouTube only takes bytes, so an address is downloaded here. */
  async download(address: string): Promise<YouTubeThumbnailResult> {
    let url: URL;
    try { url = new URL(address); } catch { return { problem: 'not-found' }; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { problem: 'not-found' };
    const name = nameFromUrl(url);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const response = await this.fetcher(url, { signal: controller.signal, credentials: 'omit' });
      if (!response.ok || !response.body) return { problem: 'not-found' };
      const declared = Number(response.headers.get('content-length'));
      if (declared > YOUTUBE_THUMBNAIL_BYTES) return { problem: 'too-large', name, bytes: declared };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > YOUTUBE_THUMBNAIL_BYTES) return { problem: 'too-large', name, bytes: size };
        chunks.push(chunk);
      }
      const result = this.hold(name, Buffer.concat(chunks));
      return 'problem' in result ? { problem: 'not-found' } : result;
    } catch {
      return { problem: 'not-found' };
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }

  async getLast(): Promise<YouTubeThumbnail | null> {
    const last = await this.get(LAST_ID);
    return last ? this.describe(LAST_ID, last) : null;
  }

  async get(id: string): Promise<HeldThumbnail | null> {
    const held = this.held.get(id);
    if (held || id !== LAST_ID) return held ?? null;
    try {
      const [bytes, name] = await Promise.all([readFile(this.file), readFile(`${this.file}.name`, 'utf8')]);
      const mimeType = imageType(bytes);
      return mimeType ? { name, bytes, mimeType } : null;
    } catch { return null; }
  }

  /** Keeps an uploaded thumbnail for the next stream. */
  async remember(thumbnail: HeldThumbnail): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}`;
    try {
      await writeFile(temporary, thumbnail.bytes, { mode: 0o600 });
      await rename(temporary, this.file);
      await writeFile(`${this.file}.name`, thumbnail.name, { mode: 0o600 });
    } finally { await rm(temporary, { force: true }); }
  }

  private hold(name: string, bytes: Buffer): YouTubeThumbnailResult {
    const mimeType = imageType(bytes);
    if (!mimeType) return { problem: 'not-an-image', name };
    const thumbnail = { name, bytes, mimeType };
    const id = randomUUID();
    const described = this.describe(id, thumbnail);
    if (!described) return { problem: 'not-an-image', name };
    this.held.set(id, thumbnail);
    for (const oldest of this.held.keys()) {
      if (this.held.size <= MAX_HELD) break;
      this.held.delete(oldest);
    }
    return described;
  }

  private describe(id: string, { name, bytes }: HeldThumbnail): YouTubeThumbnail | null {
    const previewUrl = this.createPreview(bytes);
    return previewUrl ? { id, name, bytes: bytes.byteLength, previewUrl } : null;
  }
}
