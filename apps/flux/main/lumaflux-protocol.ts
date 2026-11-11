import type { Recipe } from '@lumacast/photo-model';
import { assetCacheKey, type SourceFileStamp } from './asset-cache-key';
import type { PreviewStore } from './preview-store';

export const LUMAFLUX_SCHEME = 'lumaflux';

// Registered before `app.whenReady()` (privileges cannot be granted later).
// `standard` keeps the scheme same-origin-capable and covered by the renderer
// CSP; `corsEnabled` lets the viewer read pixels from a preview for the
// histogram through a `crossOrigin="anonymous"` image.
export const LUMAFLUX_SCHEME_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  stream: true,
  corsEnabled: true,
} as const;

export const THUMBNAIL_SIZE = 360;
const THUMBNAIL_CACHE_ENTRIES = 160;
const PREVIEW_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ProtocolPhoto {
  id: string;
  revision: number;
  path: string;
  recipe: Recipe;
}

export interface ProtocolDeps {
  photo(id: string): ProtocolPhoto;
  photoIds(): string[];
  stat(path: string): Promise<SourceFileStamp>;
  renderThumbnail(id: string, recipe: Recipe, maxDimension: number): Promise<Buffer>;
  /** Called when a render failed, so the library can re-check the original. */
  onRenderFailure?(id: string): void;
  previews: PreviewStore;
}

const notFound = () => new Response(null, { status: 404 });
const jpeg = (bytes: Buffer) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // Only this app's own pages can load the scheme; the header exists so a
      // credential-less CORS image read (histogram sampling) is not tainted.
      'Access-Control-Allow-Origin': '*',
    },
  });

/**
 * `lumaflux://asset/<photoId>` serves catalog thumbnails (keyed by recipe
 * revision and source-file stamp); `lumaflux://preview/<token>` serves a frame
 * the main process just rendered for the viewer. Photo ids and tokens are
 * looked up in main-process state; no request value is ever used as a path.
 */
export function createLumafluxProtocol(deps: ProtocolDeps) {
  const thumbs = new Map<string, Buffer>();
  const pending = new Map<string, Promise<Buffer>>();

  async function asset(id: string): Promise<Response> {
    const photo = deps.photo(id);
    // Also stamp the source file: another app may replace its contents without
    // changing this catalog record or its recipe revision.
    const key = assetCacheKey(photo, await deps.stat(photo.path));
    let bytes = thumbs.get(key);
    if (!bytes) {
      // One render per key even under concurrent <img> requests.
      const work = pending.get(key) ?? deps.renderThumbnail(id, photo.recipe, THUMBNAIL_SIZE);
      pending.set(key, work);
      try {
        const rendered = await work;
        // A photo can leave the library while its thumbnail renders; never
        // repopulate the derived cache for a removed record.
        deps.photo(id);
        thumbs.set(key, rendered);
        while (thumbs.size > THUMBNAIL_CACHE_ENTRIES) thumbs.delete(thumbs.keys().next().value!);
        bytes = rendered;
      } finally {
        pending.delete(key);
      }
    }
    return jpeg(bytes);
  }

  async function handle(request: Pick<Request, 'url' | 'method'>): Promise<Response> {
    if (request.method !== 'GET') return notFound();
    let id: string | undefined;
    try {
      const url = new URL(request.url);
      if (url.hostname === 'preview') {
        const token = decodeURIComponent(url.pathname.slice(1));
        const bytes = PREVIEW_TOKEN.test(token) ? deps.previews.get(token) : undefined;
        return bytes ? jpeg(bytes) : notFound();
      }
      if (url.hostname !== 'asset') return notFound();
      id = decodeURIComponent(url.pathname.slice(1));
      return await asset(id);
    } catch {
      if (id !== undefined) deps.onRenderFailure?.(id);
      return notFound();
    }
  }

  return {
    handle,
    /** Drops derived thumbnails of photos that left the library. */
    prune() {
      const live = new Set(deps.photoIds());
      for (const key of thumbs.keys()) if (!live.has(key.slice(0, key.indexOf(':')))) thumbs.delete(key);
      for (const key of pending.keys()) if (!live.has(key.slice(0, key.indexOf(':')))) pending.delete(key);
    },
  };
}

export function previewUrl(token: string): string {
  return `${LUMAFLUX_SCHEME}://preview/${token}`;
}
